import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { Box, Figure, FigureShow, ModelInfo, Page, PageStatus, Settings } from './types.ts';
import {
  OllamaError,
  PROVIDERS,
  asProvider,
  classifySetupState,
  listModels,
  pickModel,
  unloadModel,
  type ModelErrorCode,
} from './lib/model.ts';
import { getDesktopConfig, isDesktop, setGenaiApiKeyDesktop, type DesktopConfig } from './lib/desktop.ts';
import { SetupGuide } from './components/SetupGuide.tsx';
import {
  collectReviewItems,
  dismissAllPageIssues,
  dismissPageIssue,
  removeFigureFromPage,
  type PageIssue,
  type ReviewItem,
} from './lib/editing.ts';
import { ACCEPT, cropFigure, loadFile, rotatePageBlob } from './lib/images.ts';
import { rotateBox90 } from './lib/raster.ts';
import { convertPage, describeFigure, redrawFigure, rereadRegion } from './lib/pipeline.ts';
import { buildDocument, fileSlug, looksLikeFileName, saveHtml, saveTextFile, type ExportLook } from './lib/exportHtml.ts';
import { buildLatexDocument, buildLmsHtmlSnippet, buildMarkdownDocument, type ExportFormat } from './lib/exportFormats.ts';
import {
  PROJECT_EXT,
  afterFailedConversion,
  archiveCurrentSession,
  clearRecentSessions,
  clearSession,
  listRecentSessions,
  loadRecentSession,
  loadSession,
  markImageDirty,
  markWritten,
  notifyTabSave,
  projectFileName,
  projectFromJson,
  projectToJson,
  removeRecentSession,
  resetWritten,
  saveSession,
  watchTabSaves,
  type RecentSummary,
  type Session,
} from './lib/storage.ts';
import { prerenderOfflineHtml } from './lib/mathjax.ts';
import { findByText, loadLibrary, startupPrompt, storeLibrary, type PromptLibrary } from './lib/promptLibrary.ts';
import { BUILTIN_PROMPTS, asBuiltinId, transcribePrompt } from './lib/prompts.ts';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { PageView } from './components/PageView.tsx';
import { PageList } from './components/PageList.tsx';
import { Dialog } from './components/Dialog.tsx';
import { ExportPanel } from './components/ExportPanel.tsx';
import { ReviewBar } from './components/ReviewBar.tsx';
import { A11yScoreBar, A11yScoreDialogContent } from './components/A11yScoreCard.tsx';
import { auditAccessibility, formatA11yReportMarkdown, type A11yFinding } from './lib/a11yAudit.ts';
import { applyAllDeterministicFixes, applyDeterministicFix, applyModelFixProposal, proposeModelFix, type ModelFixProposal } from './lib/a11yFix.ts';

/* ---------------- settings ---------------- */

const SETTINGS_KEY = 'ink2web-lite:settings';
const LOOK_KEY = 'ink2web-lite:export-look';
const FORMAT_KEY = 'ink2web-lite:export-format';
const LINK_KEY = 'ink2web-lite:link-source';
const OFFLINE_KEY = 'ink2web-lite:offline-math';
const SIDEBAR_KEY = 'ink2web-lite:sidebar-hidden';
const DEFAULTS: Settings = {
  provider: 'ollama',
  lastModels: {},
  baseUrl: '/ollama',
  model: '',
  detail: 1344,
  enhance: true,
  locateFigures: true,
  numCtx: 8192,
  promptSet: 'everyday',
  describeFigures: true,
  autoRedraw: true,
  splitDensePages: true,
  unloadAfterConvert: true,
};

function loadSettings(): Settings {
  try {
    const s = { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<Settings>) };
    return {
      ...s,
      provider: asProvider(s.provider),
      lastModels: s.lastModels && typeof s.lastModels === 'object' ? s.lastModels : {},
      promptSet: asBuiltinId(s.promptSet),
      describeFigures: s.describeFigures !== false,
      autoRedraw: s.autoRedraw !== false,
      splitDensePages: s.splitDensePages !== false,
      unloadAfterConvert: s.unloadAfterConvert !== false,
    };
  } catch {
    return DEFAULTS;
  }
}

/* ---------------- pages state ---------------- */

type Action =
  | { type: 'add'; pages: Page[] }
  | { type: 'update'; id: string; patch: Partial<Page> }
  | { type: 'setStatus'; from: PageStatus[]; to: PageStatus }
  | { type: 'remove'; id: string }
  | { type: 'move'; id: string; dir: -1 | 1 }
  | { type: 'clear' };

function reducer(pages: Page[], a: Action): Page[] {
  switch (a.type) {
    case 'add':
      return [...pages, ...a.pages];
    case 'update':
      return pages.map((p) => (p.id === a.id ? { ...p, ...a.patch } : p));
    case 'setStatus':
      return pages.map((p) => (a.from.includes(p.status) ? { ...p, status: a.to, error: undefined } : p));
    case 'remove':
      return pages.filter((p) => p.id !== a.id);
    case 'move': {
      const i = pages.findIndex((p) => p.id === a.id);
      const j = i + a.dir;
      if (i < 0 || j < 0 || j >= pages.length) return pages;
      const next = [...pages];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    }
    case 'clear':
      return [];
  }
}

/** Pages that "Convert all" picks up: never converted, failed, or stopped. */
const CONVERTIBLE: PageStatus[] = ['idle', 'error', 'cancelled'];

const uid = () => Math.random().toString(36).slice(2, 10);

const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const dateOf = (ms: number) =>
  new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Waits this long after the last change before autosaving. */
const AUTOSAVE_DELAY = 800;

export default function App() {
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [modelError, setModelError] = useState('');
  const [modelErrorCode, setModelErrorCode] = useState<ModelErrorCode | undefined>(undefined);
  const [loadingModels, setLoadingModels] = useState(false);
  const desktop = useMemo(() => isDesktop(), []);
  const [desktopConfig, setDesktopConfig] = useState<DesktopConfig | null>(null);
  const [pullingModel, setPullingModel] = useState(false);

  const [pages, dispatch] = useReducer(reducer, []);
  const [running, setRunning] = useState(false);
  /** Re-reads in flight. The model runs one job at a time (memory on 8 GB machines). */
  const [rereading, setRereading] = useState(0);
  const [live, setLive] = useState<{ id: string; text: string } | null>(null);
  const [status, setStatus] = useState('');
  const [loadingFiles, setLoadingFiles] = useState('');
  const [dragging, setDragging] = useState(false);
  /** The page shown in the workspace (2.1: one page at a time). */
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [a11yOpen, setA11yOpen] = useState(false);
  const [mathErrorsByPage, setMathErrorsByPage] = useState<Record<string, number>>({});
  /** Open a figure's panel or text block editor when its page shows (from checklist or Review bar). */
  const [focusFigure, setFocusFigure] = useState<{ pageId: string; id: number; n: number } | null>(null);
  const [focusBlockReq, setFocusBlockReq] = useState<{ pageId: string; id: number; n: number } | null>(null);
  const [reviewIdx, setReviewIdx] = useState(0);
  const [sidebarHidden, setSidebarHidden] = useState(() => localStorage.getItem(SIDEBAR_KEY) === 'true');
  useEffect(() => localStorage.setItem(SIDEBAR_KEY, String(sidebarHidden)), [sidebarHidden]);

  const [title, setTitle] = useState('');
  /** True while the title is the file name (until the user types their own). */
  const [titleAuto, setTitleAuto] = useState(true);
  const [pageMarkers, setPageMarkers] = useState(true);
  const [lang, setLang] = useState('en');
  /** Export look (3.2) & format, remembered in this browser. */
  const [exportLook, setExportLook] = useState<ExportLook>(() => (localStorage.getItem(LOOK_KEY) === 'classic' ? 'classic' : 'cards'));
  useEffect(() => localStorage.setItem(LOOK_KEY, exportLook), [exportLook]);
  const [exportFormat, setExportFormat] = useState<ExportFormat>(() => {
    const raw = localStorage.getItem(FORMAT_KEY);
    return raw === 'lms' || raw === 'tex' || raw === 'md' ? raw : 'html';
  });
  useEffect(() => localStorage.setItem(FORMAT_KEY, exportFormat), [exportFormat]);
  const [linkSource, setLinkSource] = useState(() => localStorage.getItem(LINK_KEY) !== 'false');
  useEffect(() => localStorage.setItem(LINK_KEY, String(linkSource)), [linkSource]);
  const [offlineMath, setOfflineMath] = useState(() => localStorage.getItem(OFFLINE_KEY) === 'true');
  useEffect(() => localStorage.setItem(OFFLINE_KEY, String(offlineMath)), [offlineMath]);
  const [exporting, setExporting] = useState(false);
  /** Saved transcription prompts (Advanced settings, 2.1.1), kept in this browser. */
  const [promptLib, setPromptLib] = useState<PromptLibrary>(loadLibrary);
  /**
   * Replacement for the transcription prompt (null = built-in). Starts as the saved
   * prompt marked "use whenever the app opens", if any. Not saved with the work.
   */
  const [customPrompt, setCustomPrompt] = useState<string | null>(() => startupPrompt(promptLib));
  const updatePromptLib = useCallback((lib: PromptLibrary) => {
    setPromptLib(lib);
    return storeLibrary(lib);
  }, []);
  const promptInUse = findByText(promptLib, customPrompt);
  const customPromptRef = useRef(customPrompt);
  customPromptRef.current = customPrompt;

  /** A session saved earlier in this browser, waiting for "Restore" or "Start fresh". */
  const [offer, setOffer] = useState<Session | null>(null);
  const [recent, setRecent] = useState<RecentSummary[]>([]);
  const [tabConflict, setTabConflict] = useState<number | null>(null);
  /** Autosave runs only once any saved session has been restored or set aside. */
  const [autosaveOn, setAutosaveOn] = useState(false);
  /** "Saved in this browser at 10:42", or why saving isn't possible. */
  const [saveNote, setSaveNote] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);

  const pagesRef = useRef(pages);
  pagesRef.current = pages;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const modelsRef = useRef(models);
  modelsRef.current = models;
  const abortRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const topRef = useRef<HTMLElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)), [settings]);

  // The sidebar and the original page stick just below the top bar, whose height changes when it wraps.
  useEffect(() => {
    const el = topRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const patchSettings = useCallback(
    (p: Partial<Settings>) =>
      setSettings((s) => {
        const n = { ...s, ...p };
        // Remember each provider's model, so switching back restores it (3.0).
        if (p.model) n.lastModels = { ...n.lastModels, [n.provider]: p.model };
        return n;
      }),
    [],
  );

  /* ---------- saved work: restore offer + autosave ---------- */

  useEffect(() => {
    let mounted = true;
    loadSession()
      .then((s) => {
        if (!mounted) return;
        if (s) setOffer(s);
        else setAutosaveOn(true);
      })
      .catch(() => {
        if (!mounted) return;
        setSaveFailed(true);
        setSaveNote('This browser can’t save work automatically. Use Save (top bar) to keep a project file.');
      });
    listRecentSessions()
      .then((list) => {
        if (mounted) setRecent(list);
      })
      .catch(() => undefined);
    const stopWatch = watchTabSaves((savedAt) => {
      if (!mounted) return;
      if (pagesRef.current.length > 0) {
        setAutosaveOn(false);
        setTabConflict(savedAt);
      } else {
        loadSession()
          .then((s) => mounted && s && setOffer(s))
          .catch(() => undefined);
      }
    });
    return () => {
      mounted = false;
      stopWatch();
    };
  }, []);

  /** Replaces the current pages with a saved session or an opened project. */
  const applySession = useCallback((s: Session) => {
    abortRef.current?.abort();
    pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url));
    dispatch({ type: 'clear' });
    dispatch({ type: 'add', pages: s.pages.map((p) => ({ ...p, url: URL.createObjectURL(p.image) })) });
    setCurrentId(s.pages[0]?.id ?? null);
    setTitle(s.title);
    setTitleAuto(s.titleAuto);
    setPageMarkers(s.pageMarkers);
    setLang(s.lang || 'en');
    setMathErrorsByPage({});
    setTabConflict(null);
  }, []);

  const restore = () => {
    if (!offer) return;
    applySession(offer);
    markWritten(offer.pages.map((p) => p.id)); // their images are already stored
    setStatus(`Restored ${offer.pages.length} page${offer.pages.length > 1 ? 's' : ''}.`);
    setOffer(null);
    setAutosaveOn(true);
  };

  const restoreRecent = async (id: string) => {
    try {
      const s = await loadRecentSession(id);
      if (!s) return;
      await archiveCurrentSession().catch(() => undefined);
      applySession(s);
      markWritten(s.pages.map((p) => p.id));
      setOffer(null);
      setAutosaveOn(true);
      setRecent(await listRecentSessions().catch(() => []));
      setStatus(`Restored “${s.title || 'Untitled'}” (${s.pages.length} page${s.pages.length > 1 ? 's' : ''}).`);
    } catch (e) {
      setStatus(`Couldn’t restore recent session: ${(e as Error).message}`);
    }
  };

  const removeRecent = async (r: RecentSummary) => {
    try {
      await removeRecentSession(r.id);
      setRecent(await listRecentSessions().catch(() => []));
      setStatus(`Removed “${r.title || 'Untitled'}” from recent sessions.`);
    } catch (e) {
      setStatus(`Couldn’t remove recent session: ${(e as Error).message}`);
    }
  };

  const clearRecent = async () => {
    if (!window.confirm('Clear all recent sessions saved in this browser? Your active session is not affected.')) return;
    try {
      await clearRecentSessions();
      setRecent([]);
      setStatus('Cleared recent sessions.');
    } catch (e) {
      setStatus(`Couldn’t clear recent sessions: ${(e as Error).message}`);
    }
  };

  const startFresh = async () => {
    if (!window.confirm('Start fresh? The current session moves to Recent and autosave resets.')) return;
    setOffer(null);
    try {
      await archiveCurrentSession();
      await clearSession();
      setRecent(await listRecentSessions().catch(() => []));
    } catch {
      /* nothing saved, or storage unavailable */
    }
    setAutosaveOn(true);
  };

  const reloadFromOtherTab = async () => {
    const s = await loadSession().catch(() => null);
    if (!s) return;
    applySession(s);
    markWritten(s.pages.map((p) => p.id));
    setAutosaveOn(true);
    setStatus(`Reloaded work saved at ${timeOf(s.savedAt)}.`);
  };

  useEffect(() => {
    if (!autosaveOn) return;
    const t = setTimeout(async () => {
      try {
        if (!pages.length) {
          await clearSession();
          setSaveNote('');
        } else {
          const at = await saveSession({ title, titleAuto, pageMarkers, lang }, pages);
          notifyTabSave(at);
          setSaveNote(`Saved in this browser at ${timeOf(at)}.`);
        }
        setSaveFailed(false);
      } catch (e) {
        setSaveFailed(true);
        setSaveNote(`Couldn’t save in this browser (${(e as Error).message}). Use Save (top bar) to keep a project file.`);
      }
    }, AUTOSAVE_DELAY);
    return () => clearTimeout(t);
  }, [autosaveOn, pages, title, titleAuto, pageMarkers, lang]);

  /* ---------- project files ---------- */

  const saveProject = async () => {
    try {
      const json = await projectToJson({ title, titleAuto, pageMarkers, lang }, pagesRef.current);
      const saved = await saveTextFile(json, projectFileName(title), 'application/json');
      if (saved) setStatus(`Saved project “${projectFileName(title)}”.`);
    } catch (e) {
      setStatus(`Couldn’t save the project: ${(e as Error).message}`);
    }
  };

  const openProject = useCallback(
    async (file: File) => {
      if (runningRef.current) {
        setStatus('Stop the conversion before opening a project.');
        return;
      }
      try {
        const s = projectFromJson(await file.text());
        if (pagesRef.current.length && !window.confirm('Replace the current pages with this project?')) return;
        if (pagesRef.current.length) await archiveCurrentSession().catch(() => undefined);
        applySession(s);
        resetWritten(); // its images are not in this browser's storage yet
        setOffer(null);
        setAutosaveOn(true);
        setRecent(await listRecentSessions().catch(() => []));
        setStatus(`Opened ${file.name} (${s.pages.length} page${s.pages.length > 1 ? 's' : ''}).`);
      } catch (e) {
        setStatus(`${file.name}: ${(e as Error).message}`);
      }
    },
    [applySession],
  );

  /* ---------- models ---------- */

  /** Only the latest model list counts (switching provider while one loads). */
  const modelsRequest = useRef(0);
  const lastFocusCheckRef = useRef(0);

  useEffect(() => {
    if (!desktop) return;
    getDesktopConfig()
      .then((cfg) => setDesktopConfig(cfg))
      .catch(() => undefined);
  }, [desktop]);

  const refreshModels = useCallback(async () => {
    const n = ++modelsRequest.current;
    const s = settingsRef.current;
    setLoadingModels(true);
    setModelError('');
    setModelErrorCode(undefined);
    try {
      const list = await listModels(s);
      if (n !== modelsRequest.current) return;
      setModels(list);
      if (!list.length) {
        setModelError(
          s.provider === 'genai'
            ? 'GenAI Studio returned no models for this API key.'
            : 'Ollama is running but has no models. Pull a vision model first.',
        );
        if (s.provider === 'genai') setModelErrorCode('auth');
      }
      const current = settingsRef.current.model;
      if (!list.some((m) => m.name === current)) patchSettings({ model: pickModel(list) });
    } catch (e) {
      if (n !== modelsRequest.current) return;
      setModels([]);
      setModelError((e as Error).message);
      setModelErrorCode(e instanceof OllamaError ? e.code : undefined);
    } finally {
      if (n === modelsRequest.current) setLoadingModels(false);
    }
  }, [patchSettings]);

  const saveGenaiKey = useCallback(
    async (key: string) => {
      const hasKey = await setGenaiApiKeyDesktop(key);
      setDesktopConfig((prev) =>
        prev
          ? { ...prev, hasGenaiKey: hasKey }
          : { hasGenaiKey: hasKey, genaiUrl: 'https://genai.rcac.purdue.edu', ollamaHost: 'http://127.0.0.1:11434', configPath: '' },
      );
      await refreshModels();
    },
    [refreshModels],
  );

  useEffect(() => {
    const t = setTimeout(refreshModels, 300);
    return () => clearTimeout(t);
  }, [settings.baseUrl, settings.provider, refreshModels]);

  /* ---------- files ---------- */

  const addFiles = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        // A saved project dropped or chosen with the notes opens as a project.
        if (/\.json$/i.test(file.name)) {
          await openProject(file);
          continue;
        }
        try {
          setLoadingFiles(`Reading ${file.name}…`);
          const loaded = await loadFile(file, (n, total) => setLoadingFiles(`Reading ${file.name}: page ${n} of ${total}`));
          const added: Page[] = loaded.map((l) => ({
            ...l,
            id: uid(),
            url: URL.createObjectURL(l.image),
            // Nothing converts until the user asks (one page or all of them).
            status: 'idle',
            source: '',
            figures: [],
          }));
          dispatch({ type: 'add', pages: added });
          // Show the first new page if nothing is showing yet.
          if (added.length) setCurrentId((c) => (c && pagesRef.current.some((p) => p.id === c) ? c : added[0].id));
          setTitle((t) => t || file.name.replace(/\.[^.]+$/, ''));
        } catch (e) {
          setStatus((e as Error).message);
        }
      }
      setLoadingFiles('');
    },
    [openProject],
  );

  // Paste screenshots / images directly.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        void addFiles(files.map((f, i) => new File([f], f.name || `pasted-${Date.now()}-${i}.png`, { type: f.type })));
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [addFiles]);

  /* ---------- conversion queue ----------
   * Only pages with status "queued" are converted, one at a time, in page order.
   * Pages get queued by their own Convert button or by "Convert all".
   */

  const processQueue = useCallback(async () => {
    if (runningRef.current) return;
    if (!pagesRef.current.some((p) => p.status === 'queued')) return;
    const s = settingsRef.current;
    if (!s.model) {
      dispatch({ type: 'setStatus', from: ['queued'], to: 'idle' });
      setStatus('Choose a model first.');
      return;
    }
    runningRef.current = true;
    setRunning(true);
    const thinking = modelsRef.current.find((m) => m.name === s.model)?.thinking ?? false;
    try {
      for (;;) {
        // pagesRef is current here: the previous page's status changed during the await below.
        const all = pagesRef.current;
        const next = all.find((p) => p.status === 'queued');
        if (!next) break;
        const n = all.indexOf(next) + 1;
        const waiting = all.filter((p) => p.status === 'queued').length - 1;
        setStatus(`Converting page ${n} of ${all.length}${waiting ? ` (${waiting} more waiting)` : ''}…`);

        const ac = new AbortController();
        abortRef.current = ac;
        dispatch({ type: 'update', id: next.id, patch: { status: 'transcribing', error: undefined } });
        setLive({ id: next.id, text: '' });
        try {
          const started = performance.now();
          const result = await convertPage(next, s, thinking, ac.signal, (p) => {
            if (p.phase === 'locating') dispatch({ type: 'update', id: next.id, patch: { status: 'locating' } });
            else setLive({ id: next.id, text: p.text ?? '' });
          }, customPromptRef.current ?? transcribePrompt(s.promptSet));
          dispatch({ type: 'update', id: next.id, patch: { ...result, status: 'done', dismissedIssues: undefined } });
          setStatus(`Page ${n} done in ${((performance.now() - started) / 1000).toFixed(0)} s.`);
        } catch (e) {
          // "Convert again" that fails or is stopped keeps the previous result and edits.
          const aborted = (e as Error).name === 'AbortError';
          const patch = afterFailedConversion(next, aborted ? null : (e as Error).message);
          dispatch({ type: 'update', id: next.id, patch });
          if (aborted) {
            setStatus(patch.status === 'done' ? `Stopped. Page ${n} keeps its previous version.` : 'Stopped.');
            break;
          }
        }
      }
    } finally {
      runningRef.current = false;
      abortRef.current = null;
      setRunning(false);
      setLive(null);
    }
    // A page may have been queued just as the loop finished; pick it up.
    if (pagesRef.current.some((p) => p.status === 'queued')) {
      setTimeout(() => {
        if (pagesRef.current.some((p) => p.status === 'queued')) void processQueue();
      }, 0);
    } else if (
      settingsRef.current.provider === 'ollama' &&
      settingsRef.current.unloadAfterConvert !== false &&
      settingsRef.current.model
    ) {
      void unloadModel(settingsRef.current);
    }
  }, []);

  /** Queue one page (it starts now, or after the page being converted). */
  const convertOne = useCallback(
    (id: string) => {
      dispatch({ type: 'update', id, patch: { status: 'queued', error: undefined } });
      // Let the dispatch land before the queue reads pagesRef.
      setTimeout(processQueue, 0);
    },
    [processQueue],
  );

  /** Take a waiting page back out of the queue. */
  const unqueue = useCallback((id: string) => {
    const p = pagesRef.current.find((x) => x.id === id);
    if (p?.status === 'queued') dispatch({ type: 'update', id, patch: { status: p.source ? 'done' : 'idle' } });
  }, []);

  const convertAll = () => {
    dispatch({ type: 'setStatus', from: CONVERTIBLE, to: 'queued' });
    setTimeout(processQueue, 0);
  };

  /** Stops the current page and empties the queue. */
  const stop = () => {
    abortRef.current?.abort();
    pagesRef.current
      .filter((p) => p.status === 'queued')
      .forEach((p) => dispatch({ type: 'update', id: p.id, patch: { status: p.source ? 'done' : 'idle' } }));
  };

  const onUpdate = useCallback((id: string, patch: Partial<Page>) => dispatch({ type: 'update', id, patch }), []);
  /** Re-reads one region of a page with the current model (2.0). Changes nothing by itself. */
  const onReread = useCallback((page: Page, box: Box, signal: AbortSignal) => {
    const s = settingsRef.current;
    if (!s.model) return Promise.reject(new Error('Choose a model first.'));
    if (runningRef.current) return Promise.reject(new Error('Wait for the conversion to finish, then re-read.'));
    const thinking = modelsRef.current.find((m) => m.name === s.model)?.thinking ?? false;
    setRereading((n) => n + 1);
    return rereadRegion(page, box, s, thinking, signal).finally(() => setRereading((n) => n - 1));
  }, []);
  /** Asks the model for a figure's redraw spec (2.2). Changes nothing by itself. */
  const onRedraw = useCallback((page: Page, fig: Figure, signal: AbortSignal) => {
    const s = settingsRef.current;
    if (!s.model) return Promise.reject(new Error('Choose a model first.'));
    if (runningRef.current) return Promise.reject(new Error('Wait for the conversion to finish, then try again.'));
    const thinking = modelsRef.current.find((m) => m.name === s.model)?.thinking ?? false;
    setRereading((n) => n + 1);
    return redrawFigure(page, fig, s, thinking, signal, true).finally(() => setRereading((n) => n - 1));
  }, []);
  /** Asks the model for a figure's title and detailed description (3.2). Changes nothing by itself. */
  const onDescribe = useCallback((page: Page, fig: Figure, signal: AbortSignal) => {
    const s = settingsRef.current;
    if (!s.model) return Promise.reject(new Error('Choose a model first.'));
    if (runningRef.current) return Promise.reject(new Error('Wait for the conversion to finish, then try again.'));
    const thinking = modelsRef.current.find((m) => m.name === s.model)?.thinking ?? false;
    setRereading((n) => n + 1);
    return describeFigure(page.image, page.source, fig, s, thinking, signal).finally(() => setRereading((n) => n - 1));
  }, []);

  const onMove = useCallback((id: string, dir: -1 | 1) => dispatch({ type: 'move', id, dir }), []);
  const onRotate = useCallback(async (id: string, dir: 'cw' | 'ccw') => {
    const p = pagesRef.current.find((x) => x.id === id);
    if (!p || p.status === 'transcribing' || p.status === 'locating') return;
    try {
      const rotated = await rotatePageBlob(p.image, dir);
      const figures = await Promise.all(
        p.figures.map(async (f) => {
          const box = rotateBox90(f.box, dir);
          const src = await cropFigure(rotated.image, box);
          return { ...f, box, src };
        }),
      );
      const cur = pagesRef.current.find((x) => x.id === id);
      if (!cur) return;
      const idx = pagesRef.current.indexOf(cur) + 1;
      markImageDirty(id);
      URL.revokeObjectURL(cur.url);
      const url = URL.createObjectURL(rotated.image);
      dispatch({
        type: 'update',
        id,
        patch: { image: rotated.image, url, width: rotated.width, height: rotated.height, figures },
      });
      setStatus(`Rotated page ${idx} 90° ${dir === 'cw' ? 'clockwise' : 'counter-clockwise'}.`);
    } catch (e) {
      setStatus(`Couldn’t rotate page: ${(e as Error).message}`);
    }
  }, []);
  const onRemove = useCallback((id: string) => {
    const all = pagesRef.current;
    const i = all.findIndex((x) => x.id === id);
    if (i < 0) return;
    URL.revokeObjectURL(all[i].url);
    // Show the next page (or the previous one, if this was the last).
    setCurrentId((c) => (c === id ? (all[i + 1] ?? all[i - 1])?.id ?? null : c));
    dispatch({ type: 'remove', id });
  }, []);

  const clearAll = () => {
    if (
      pagesRef.current.some((p) => p.status === 'done') &&
      !window.confirm('Clear all pages? Your converted pages and edits move to Recent and are cleared from the workspace.')
    )
      return;
    void archiveCurrentSession()
      .then(() => listRecentSessions())
      .then((list) => setRecent(list))
      .catch(() => undefined);
    abortRef.current?.abort();
    pagesRef.current.forEach((p) => URL.revokeObjectURL(p.url));
    dispatch({ type: 'clear' });
    setCurrentId(null);
    setTitle('');
    setTitleAuto(true);
    setLang('en');
    setMathErrorsByPage({});
    setTabConflict(null);
    setStatus('');
  };

  const done = pages.filter((p) => p.status === 'done');
  const convertible = pages.filter((p) => CONVERTIBLE.includes(p.status)).length;
  const useHeading = titleAuto || looksLikeFileName(title);
  const current = pages.find((p) => p.id === currentId) ?? pages[0] ?? null;
  const currentIndex = current ? pages.indexOf(current) : -1;
  const model = models.find((m) => m.name === settings.model);
  const rawModelProblem = !!modelError || !settings.model || model?.vision === false;
  const reviewOnly = pages.length > 0 && done.length === pages.length && !running && rawModelProblem;
  const modelProblem = rawModelProblem && !reviewOnly;
  const canConvert = !!settings.model && !modelError && model?.vision !== false;
  const setupState = classifySetupState({
    provider: settings.provider,
    models,
    selectedModel: settings.model,
    modelError,
    modelErrorCode,
    loadingModels,
    genaiHasKey: desktopConfig?.hasGenaiKey ?? null,
  });

  useEffect(() => {
    const onFocus = () => {
      if (setupState === 'ready' || setupState === 'loading' || loadingModels || running || pullingModel) return;
      const now = Date.now();
      if (now - lastFocusCheckRef.current < 2000) return;
      lastFocusCheckRef.current = now;
      void refreshModels();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [setupState, loadingModels, running, pullingModel, refreshModels]);

  const reviewItems = useMemo(() => collectReviewItems(pages), [pages]);

  const a11yReport = useMemo(
    () =>
      auditAccessibility(pages, {
        title,
        titleFromFileName: titleAuto,
        lang,
        look: exportLook,
        format: exportFormat,
        pageMarkers,
        mathErrorsByPage,
      }),
    [pages, title, titleAuto, lang, exportLook, exportFormat, pageMarkers, mathErrorsByPage],
  );

  const onPageMathErrors = useCallback((pageId: string, count: number) => {
    setMathErrorsByPage((prev) => ((prev[pageId] ?? 0) === count ? prev : { ...prev, [pageId]: count }));
  }, []);

  useEffect(() => {
    if (reviewIdx >= reviewItems.length && reviewItems.length > 0) setReviewIdx(reviewItems.length - 1);
  }, [reviewItems.length, reviewIdx]);

  useEffect(() => {
    const onReviewKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || !reviewItems.length || running) return;
      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        setReviewIdx((i) => (i + (e.key === ']' ? 1 : -1) + reviewItems.length) % reviewItems.length);
      }
    };
    window.addEventListener('keydown', onReviewKey);
    return () => window.removeEventListener('keydown', onReviewKey);
  }, [reviewItems.length, running]);

  useEffect(() => {
    if (!pages.length) return;
    const onSidebarKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === '\\') {
        e.preventDefault();
        setSidebarHidden((h) => !h);
      }
    };
    window.addEventListener('keydown', onSidebarKey);
    return () => window.removeEventListener('keydown', onSidebarKey);
  }, [pages.length]);

  const onGo = useCallback((dir: -1 | 1) => {
    setCurrentId((c) => {
      const all = pagesRef.current;
      const i = Math.max(0, all.findIndex((p) => p.id === c));
      return all[Math.min(all.length - 1, Math.max(0, i + dir))]?.id ?? c;
    });
  }, []);

  // A new page starts at the top of the workspace.
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [current?.id]);

  const exportOpts = () => ({
    title,
    titleFromFileName: titleAuto,
    lang: lang || 'en',
    pageMarkers,
    look: exportLook,
    sourceFile: linkSource && sourceFile ? sourceFile : undefined,
  });

  const exportCurrent = async () => {
    const opts = exportOpts();
    const slug = fileSlug(title);
    if (exportFormat === 'md') {
      if (await saveTextFile(buildMarkdownDocument(done, opts), `${slug}.md`, 'text/markdown;charset=utf-8')) {
        setStatus(`Downloaded Markdown (${done.length} page${done.length > 1 ? 's' : ''}).`);
        setExportOpen(false);
      }
      return;
    }
    if (exportFormat === 'tex') {
      if (await saveTextFile(buildLatexDocument(done, opts), `${slug}.tex`, 'application/x-tex;charset=utf-8')) {
        setStatus(`Downloaded LaTeX (.tex) (${done.length} page${done.length > 1 ? 's' : ''}).`);
        setExportOpen(false);
      }
      return;
    }
    if (exportFormat === 'lms') {
      if (await saveTextFile(buildLmsHtmlSnippet(done, opts), `${slug}.lms.html`, 'text/html;charset=utf-8')) {
        setStatus(`Downloaded Canvas / LMS HTML (${done.length} page${done.length > 1 ? 's' : ''}).`);
        setExportOpen(false);
      }
      return;
    }
    const rawHtml = buildDocument(done, opts);
    let saved = false;
    if (offlineMath) {
      setExporting(true);
      try {
        const offline = await prerenderOfflineHtml(rawHtml);
        saved = await saveHtml(offline, title);
        if (saved) setStatus(`Downloaded offline HTML (${done.length} page${done.length > 1 ? 's' : ''}).`);
      } catch (e) {
        saved = await saveHtml(rawHtml, title);
        if (saved) setStatus(`Pre-rendering failed (${(e as Error).message}); downloaded standard HTML instead.`);
      } finally {
        setExporting(false);
      }
    } else {
      saved = await saveHtml(rawHtml, title);
      if (saved) setStatus(`Downloaded ${done.length} page${done.length > 1 ? 's' : ''}.`);
    }
    if (saved) setExportOpen(false);
  };

  const copyLmsSnippet = async (): Promise<boolean> => {
    const snippet = buildLmsHtmlSnippet(done, exportOpts());
    try {
      await navigator.clipboard.writeText(snippet);
      setStatus(`Copied Canvas / LMS HTML (${done.length} page${done.length > 1 ? 's' : ''}) to clipboard.`);
      return true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = snippet;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        if (ok) {
          setStatus(`Copied Canvas / LMS HTML (${done.length} page${done.length > 1 ? 's' : ''}) to clipboard.`);
          return true;
        }
      } catch {
        /* clipboard blocked */
      }
      setStatus('Clipboard access was blocked by the browser. Use “Download LMS HTML” instead.');
      return false;
    }
  };

  const goTo = (pageId: string, figure?: number, block?: number) => {
    setExportOpen(false);
    setA11yOpen(false);
    setCurrentId(pageId);
    if (figure !== undefined) setFocusFigure({ pageId, id: figure, n: Date.now() });
    else if (block !== undefined) setFocusBlockReq({ pageId, id: block, n: Date.now() });
  };

  const applyA11yAutoFix = (finding: A11yFinding) => {
    const res = applyDeterministicFix(pagesRef.current, title, finding);
    if (!res.changed) return;
    res.pages.forEach((np, idx) => {
      const old = pagesRef.current[idx];
      if (old && (np.source !== old.source || np.figures !== old.figures)) {
        onUpdate(np.id, { source: np.source, figures: np.figures });
      }
    });
    if (res.title !== title) {
      setTitle(res.title);
      setTitleAuto(false);
    }
    setStatus(res.summary);
  };

  const applyAllA11yAutoFixes = () => {
    const res = applyAllDeterministicFixes(pagesRef.current, title, a11yReport.findings);
    if (!res.applied) return;
    res.pages.forEach((np, idx) => {
      const old = pagesRef.current[idx];
      if (old && (np.source !== old.source || np.figures !== old.figures)) {
        onUpdate(np.id, { source: np.source, figures: np.figures });
      }
    });
    if (res.title !== title) {
      setTitle(res.title);
      setTitleAuto(false);
    }
    setStatus(`Applied ${res.applied} accessibility fix${res.applied === 1 ? '' : 'es'}.`);
  };

  const handleProposeModelFix = async (finding: A11yFinding, signal: AbortSignal): Promise<ModelFixProposal | null> => {
    const s = settingsRef.current;
    if (!s.model) throw new Error('Choose a model first.');
    if (runningRef.current) throw new Error('Wait for the conversion to finish first.');
    const thinking = modelsRef.current.find((m) => m.name === s.model)?.thinking ?? false;
    setRereading((n) => n + 1);
    try {
      return await proposeModelFix(pagesRef.current, finding, s, thinking, signal);
    } finally {
      setRereading((n) => n - 1);
    }
  };

  const handleAcceptModelFix = (proposal: ModelFixProposal) => {
    const res = applyModelFixProposal(pagesRef.current, title, proposal);
    res.pages.forEach((np, idx) => {
      const old = pagesRef.current[idx];
      if (old && (np.source !== old.source || np.figures !== old.figures)) {
        onUpdate(np.id, { source: np.source, figures: np.figures });
      }
    });
    if (res.title !== title) {
      setTitle(res.title);
      if (res.titleAuto === false) setTitleAuto(false);
    }
    setStatus('Applied model accessibility fix.');
  };

  const downloadA11yReport = () => {
    const md = formatA11yReportMarkdown(a11yReport, title);
    void saveTextFile(md, `${fileSlug(title)}.a11y.md`, 'text/markdown;charset=utf-8');
    setStatus('Downloaded WCAG 2.2 AA Score Card report.');
  };

  const openReviewItem = (item: ReviewItem) => {
    goTo(item.pageId, item.figure, item.block);
  };

  const resolveReviewRedraw = (item: ReviewItem, action: 'ok' | FigureShow) => {
    const targetPage = pagesRef.current.find((p) => p.id === item.pageId);
    if (!targetPage || item.figure === undefined) return;
    onUpdate(item.pageId, {
      figures: targetPage.figures.map((f) => {
        if (f.id !== item.figure) return f;
        if (action === 'ok') return { ...f, redrawCheck: false };
        return { ...f, redrawCheck: false, ...(f.redraw ? { redraw: { ...f.redraw, show: action } } : {}) };
      }),
    });
  };

  const dismissReviewItem = (item: ReviewItem) => {
    const targetPage = pagesRef.current.find((p) => p.id === item.pageId);
    if (!targetPage) return;
    const patch = dismissPageIssue(targetPage, item, 'item');
    onUpdate(item.pageId, patch);
    setStatus('Dismissed 1 item.');
    if (reviewItems.length <= 1) requestAnimationFrame(() => mainRef.current?.focus());
  };

  const removeReviewFigure = (item: ReviewItem) => {
    const targetPage = pagesRef.current.find((p) => p.id === item.pageId);
    if (!targetPage || item.figure === undefined) return;
    const patch = removeFigureFromPage(targetPage, item.figure);
    onUpdate(item.pageId, patch);
    if (focusFigure?.pageId === item.pageId && focusFigure.id === item.figure) setFocusFigure(null);
    setStatus(`Removed Figure ${item.figure}.`);
    if (reviewItems.every((r) => r.pageId === item.pageId && r.figure === item.figure)) {
      requestAnimationFrame(() => mainRef.current?.focus());
    }
  };

  const dismissAllReviewItems = () => {
    const count = reviewItems.length;
    if (!count) return;
    for (const p of pagesRef.current) {
      if (p.status !== 'done') continue;
      const patch = dismissAllPageIssues(p);
      if (patch) onUpdate(p.id, patch);
    }
    setStatus(`Dismissed ${count} item${count === 1 ? '' : 's'}.`);
    requestAnimationFrame(() => mainRef.current?.focus());
  };

  const dismissExportIssue = (pageId: string, issue: PageIssue) => {
    const targetPage = pagesRef.current.find((p) => p.id === pageId);
    if (!targetPage) return;
    onUpdate(pageId, dismissPageIssue(targetPage, issue, 'kind'));
  };

  const dismissedCount = useMemo(
    () => pages.reduce((sum, p) => sum + (p.dismissedIssues?.length ?? 0), 0),
    [pages],
  );

  const restoreDismissedIssues = () => {
    for (const p of pagesRef.current) {
      if (p.dismissedIssues?.length) onUpdate(p.id, { dismissedIssues: undefined });
    }
    setStatus('Restored dismissed issues.');
  };

  /** The original file (a PDF or image), named by the first page (3.2: linked from the export). */
  const sourceFile = (() => {
    const name = pages[0]?.label.replace(/, page \d+$/, '') ?? '';
    return /\.(pdf|png|jpe?g|webp|gif|bmp)$/i.test(name) ? name : null;
  })();

  const offerDone = offer ? offer.pages.filter((p) => p.status === 'done').length : 0;

  const chooseFiles = () => fileInput.current?.click();
  const chooseProject = () => projectInput.current?.click();

  return (
    <div
      className={`app${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target || !e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void addFiles([...e.dataTransfer.files]);
      }}
    >
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <input
        ref={fileInput}
        type="file"
        accept={`${ACCEPT},${PROJECT_EXT},.json`}
        multiple
        hidden
        onChange={(e) => {
          void addFiles([...(e.target.files ?? [])]);
          e.target.value = '';
        }}
      />
      <input
        ref={projectInput}
        type="file"
        accept={`${PROJECT_EXT},.json,application/json`}
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openProject(f);
          e.target.value = '';
        }}
      />

      <header className="top" ref={topRef}>
        <div className="brand">
          Ink2Web <span>Lite</span>
        </div>
        {pages.length > 0 && (
          <button
            ref={sidebarToggleRef}
            type="button"
            className="sidebar-toggle"
            aria-expanded={!sidebarHidden}
            aria-controls="pages-sidebar"
            onClick={() => setSidebarHidden((h) => !h)}
            title={sidebarHidden ? 'Show pages pane (⌘\\ or Ctrl+\\)' : 'Hide pages pane (⌘\\ or Ctrl+\\)'}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
              <line x1="6" y1="2.5" x2="6" y2="13.5" stroke="currentColor" strokeWidth="1.4" />
            </svg>
            <span>Pages</span>
          </button>
        )}
        <div className="title-field">
          <label htmlFor="title" className="sr-only">
            Document title
          </label>
          <input
            id="title"
            value={title}
            placeholder="Document title"
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleAuto(false);
            }}
          />
          {saveNote && (
            <span className={`save-note${saveFailed ? ' failed' : ''}`} title={saveNote}>
              {saveFailed ? 'Not saved' : saveNote.replace(/^Saved in this browser at /, 'Saved ').replace(/\.$/, '')}
            </span>
          )}
        </div>
        <div className="top-actions">
          <button type="button" onClick={chooseProject} disabled={running}>
            Open
          </button>
          <button type="button" onClick={saveProject} disabled={!pages.length}>
            Save
          </button>
          <button
            type="button"
            className={`model-button${modelProblem ? ' problem' : reviewOnly ? ' review-mode' : ''}`}
            onClick={() => setSettingsOpen(true)}
            aria-haspopup="dialog"
            title={
              reviewOnly
                ? 'Review mode (offline): all local editing, crop, redraw, and export tools are active. Click to configure a model.'
                : undefined
            }
          >
            <span className="sr-only">Model and settings: </span>
            {modelProblem ? '⚠ ' : ''}
            {!reviewOnly && settings.provider === 'genai' && (
              <span title={`Runs on ${PROVIDERS.genai.label}`}>
                <span aria-hidden="true">☁ </span>
                <span className="sr-only">{PROVIDERS.genai.label}: </span>
              </span>
            )}
            {reviewOnly ? 'Review mode (offline)' : settings.model || (loadingModels ? 'Loading models…' : 'Choose a model')}
          </button>
          <button type="button" className="primary" onClick={() => setExportOpen(true)} disabled={!pages.length} aria-haspopup="dialog">
            Export
          </button>
        </div>
      </header>

      {tabConflict !== null && (
        <p className="banner warn custom-prompt-banner" role="alert">
          <span>
            <strong>Newer edits were saved in another browser tab at {timeOf(tabConflict)}.</strong> Autosave here is paused so tabs don’t
            overwrite each other.
          </span>
          <span className="actions">
            <button type="button" className="primary" onClick={reloadFromOtherTab}>
              Reload latest
            </button>
            <button
              type="button"
              onClick={() => {
                setTabConflict(null);
                setAutosaveOn(true);
              }}
            >
              Keep and save this tab
            </button>
          </span>
        </p>
      )}
      {saveFailed && saveNote && (
        <p className="banner warn" role="alert">
          {saveNote}
        </p>
      )}
      {customPrompt !== null && (
        <p className="banner warn custom-prompt-banner" role="status">
          {promptInUse ? (
            <>
              <strong>Custom prompt in use: “{promptInUse.name}”.</strong> Pages you convert now use this saved prompt
              {promptInUse.id === promptLib.startupId ? ', which is set to start with the app' : ''}.
            </>
          ) : (
            <>
              <strong>Custom prompt in use.</strong> Pages you convert now use your edited prompt. It isn’t saved and ends when you
              reload the app.
            </>
          )}{' '}
          <button type="button" onClick={() => setCustomPrompt(null)} disabled={running}>
            Use the built-in prompt ({BUILTIN_PROMPTS[settings.promptSet].label})
          </button>
        </p>
      )}
      {offer && (
        <section className="banner restore" aria-labelledby="restore-h">
          <h2 id="restore-h">Continue where you left off?</h2>
          <p>
            Work saved in this browser on {dateOf(offer.savedAt)}: <strong>{offer.title || 'Untitled'}</strong>, {offer.pages.length} page
            {offer.pages.length > 1 ? 's' : ''} ({offerDone} converted).
          </p>
          <div className="actions">
            <button type="button" className="primary" onClick={restore}>
              Restore
            </button>
            <button type="button" onClick={startFresh}>
              Start fresh
            </button>
          </div>
          <p className="hint">Autosave is paused until you choose, so the saved work isn’t overwritten.</p>
        </section>
      )}

      <div className={`layout${!pages.length ? ' empty' : sidebarHidden ? ' sidebar-hidden' : ''}`}>
        {pages.length > 0 && !sidebarHidden && (
          <nav id="pages-sidebar" className="sidebar" aria-label="Pages and conversion">
            <div className="sidebar-head">
              <span className="sidebar-title">Pages ({pages.length})</span>
              <button
                type="button"
                className="sidebar-close"
                aria-label="Hide pages pane"
                title="Hide pages pane (⌘\ or Ctrl+\)"
                onClick={() => {
                  setSidebarHidden(true);
                  requestAnimationFrame(() => sidebarToggleRef.current?.focus());
                }}
              >
                ‹
              </button>
            </div>
            <div className="sidebar-actions">
              <button type="button" onClick={chooseFiles}>
                + Add pages
              </button>
              {running ? (
                <button type="button" className="danger" onClick={stop}>
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  onClick={convertAll}
                  disabled={!convertible || !canConvert || rereading > 0}
                  title={
                    !canConvert
                      ? 'Start Ollama or pick a vision model to convert unconverted pages.'
                      : rereading > 0
                        ? 'Wait for the re-read to finish.'
                        : undefined
                  }
                >
                  Convert all{convertible ? ` (${convertible})` : ''}
                </button>
              )}
            </div>
            <p className="status" role="status" aria-live="polite">
              {loadingFiles || status}
            </p>
            <PageList pages={pages} currentId={current?.id ?? null} onSelect={setCurrentId} />
            <button type="button" className="clear-all" onClick={clearAll} disabled={running}>
              Clear all pages
            </button>
          </nav>
        )}

        <main id="main" tabIndex={-1} ref={mainRef}>
          {pages.length > 0 && sidebarHidden && (
            <p className={loadingFiles ? 'status' : 'sr-only'} role="status" aria-live="polite">
              {loadingFiles || status}
            </p>
          )}
          {pages.length > 0 && !running && (
            <>
              <A11yScoreBar report={a11yReport} onOpen={() => setA11yOpen(true)} onApplyAllAuto={applyAllA11yAutoFixes} />
              <ReviewBar
                items={reviewItems}
                index={reviewIdx}
                onIndex={setReviewIdx}
                onOpen={openReviewItem}
                onResolveRedraw={resolveReviewRedraw}
                onRemoveFigure={removeReviewFigure}
                onDismiss={dismissReviewItem}
                onDismissAll={dismissAllReviewItems}
              />
            </>
          )}
          {current ? (
            <PageView
              key={current.id}
              page={current}
              index={currentIndex}
              count={pages.length}
              liveText={live?.id === current.id ? live.text : null}
              canConvert={canConvert}
              busy={running ? 'converting' : rereading > 0 ? 'rereading' : null}
              focusFigure={focusFigure?.pageId === current.id ? { id: focusFigure.id, n: focusFigure.n } : null}
              focusBlockRequest={focusBlockReq?.pageId === current.id ? { id: focusBlockReq.id, n: focusBlockReq.n } : null}
              look={exportLook}
              onUpdate={onUpdate}
              onConvert={convertOne}
              onUnqueue={unqueue}
              onRemove={onRemove}
              onMove={onMove}
              onRotate={onRotate}
              onGo={onGo}
              onReread={onReread}
              onRedraw={onRedraw}
              onDescribe={onDescribe}
              onMathErrors={onPageMathErrors}
            />
          ) : (
            <section className="welcome" aria-labelledby="welcome-h">
              <h1 id="welcome-h">Handwritten math → accessible HTML</h1>
              <p className="lead">
                  {settings.provider === 'genai'
                    ? 'Pages are read by Purdue GenAI Studio; your work is saved only in this browser. Use it for your own notes, never for student work.'
                    : 'Everything runs on your own computer. Nothing leaves it.'}
                </p>
              <div className="drop">
                <p>Drop PDFs or photos of handwritten notes anywhere in this window, paste an image, or</p>
                <div className="actions center">
                  <button type="button" className="primary" onClick={chooseFiles}>
                    Choose files
                  </button>
                  <button type="button" onClick={chooseProject}>
                    Open a saved project
                  </button>
                </div>
                <p className="hint">PDF, PNG, JPEG, WebP, or an {PROJECT_EXT} project.</p>
              </div>
              <ol className="steps">
                <li>
                  <strong>Add your notes.</strong> Each page appears in the list on the left.
                </li>
                <li>
                  <strong>Convert</strong> one page, or all of them. The model reads one page at a time.
                </li>
                <li>
                  <strong>Review</strong> each page beside its original: click anything to fix it, or have the model re-read just that spot.
                </li>
                <li>
                  <strong>Export</strong> one accessible HTML file. Your work is saved in this browser as you go.
                </li>
              </ol>
              {modelProblem && setupState !== 'loading' && (
                <SetupGuide
                  setupState={setupState}
                  provider={settings.provider}
                  settings={settings}
                  modelError={modelError}
                  loadingModels={loadingModels}
                  desktop={desktop}
                  desktopConfig={desktopConfig}
                  onRefresh={() => void refreshModels()}
                  onSwitchProvider={(p) => patchSettings({ provider: p, model: settings.lastModels[p] ?? '' })}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onSaveGenaiKey={saveGenaiKey}
                  onPullStateChange={setPullingModel}
                />
              )}
              <p className="status" role="status" aria-live="polite">
                {loadingFiles || status}
              </p>
              {recent.length > 0 && (
                <section className="recent" aria-labelledby="recent-h">
                  <div className="recent-head">
                    <h2 id="recent-h">Recent sessions in this browser</h2>
                    <button type="button" className="recent-clear" onClick={() => void clearRecent()}>
                      Clear recent
                    </button>
                  </div>
                  <ul className="recent-list">
                    {recent.map((r) => (
                      <li key={r.id}>
                        <button type="button" className="link" onClick={() => restoreRecent(r.id)}>
                          {r.title || 'Untitled'}
                        </button>{' '}
                        <span className="hint">
                          ({r.pageCount} page{r.pageCount > 1 ? 's' : ''}, {r.doneCount} converted · {dateOf(r.savedAt)})
                        </span>{' '}
                        <button
                          type="button"
                          className="link recent-remove"
                          onClick={() => void removeRecent(r)}
                          aria-label={`Remove ${r.title || 'Untitled'} (${dateOf(r.savedAt)}) from recent sessions`}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </section>
          )}
        </main>
      </div>

      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <p>Drop to add pages</p>
        </div>
      )}

      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Model and settings" id="settings" wide>
        <SettingsPanel
          settings={settings}
          models={models}
          modelError={modelError}
          modelErrorCode={modelErrorCode}
          loadingModels={loadingModels}
          disabled={running}
          desktop={desktop}
          desktopConfig={desktopConfig}
          onChange={patchSettings}
          onRefresh={refreshModels}
          onSaveGenaiKey={saveGenaiKey}
          customPrompt={customPrompt}
          onCustomPrompt={setCustomPrompt}
          promptLibrary={promptLib}
          onPromptLibrary={updatePromptLib}
        />
      </Dialog>

      <Dialog open={exportOpen} onClose={() => setExportOpen(false)} title="Export" id="export">
        <ExportPanel
          pages={pages}
          titleFromHeading={useHeading}
          lang={lang}
          onLang={setLang}
          a11yReport={a11yReport}
          onOpenScoreCard={() => {
            setExportOpen(false);
            setA11yOpen(true);
          }}
          format={exportFormat}
          onFormat={setExportFormat}
          pageMarkers={pageMarkers}
          onPageMarkers={setPageMarkers}
          look={exportLook}
          onLook={setExportLook}
          sourceFile={sourceFile}
          linkSource={linkSource}
          onLinkSource={setLinkSource}
          offlineMath={offlineMath}
          onOfflineMath={setOfflineMath}
          exporting={exporting}
          onDownload={exportCurrent}
          onCopyLms={copyLmsSnippet}
          onGoTo={goTo}
          dismissedCount={dismissedCount}
          onDismissIssue={dismissExportIssue}
          onRestoreDismissed={restoreDismissedIssues}
        />
      </Dialog>

      <Dialog open={a11yOpen} onClose={() => setA11yOpen(false)} title="Accessibility Score Card (WCAG 2.2 AA)" id="a11y" wide>
        <A11yScoreDialogContent
          report={a11yReport}
          currentPageId={current?.id ?? null}
          canUseModel={canConvert && !running && rereading === 0}
          modelBlockedReason={
            running
              ? 'Wait for conversion to finish.'
              : rereading > 0
                ? 'Wait for the current model job to finish.'
                : 'Configure a vision model in Model & Settings to enable model-assisted fixes.'
          }
          onJumpTo={goTo}
          onApplyAutoFix={applyA11yAutoFix}
          onApplyAllAuto={applyAllA11yAutoFixes}
          onProposeModelFix={handleProposeModelFix}
          onAcceptModelFix={handleAcceptModelFix}
          onDownloadReport={downloadA11yReport}
        />
      </Dialog>
    </div>
  );
}
