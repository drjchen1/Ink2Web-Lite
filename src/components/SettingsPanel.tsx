import { useEffect, useState } from 'react';
import type { ModelInfo, Provider, Settings } from '../types.ts';
import { PROVIDERS, unloadModel, type ModelErrorCode } from '../lib/model.ts';
import { openExternalUrl, type DesktopConfig } from '../lib/desktop.ts';
import { PromptInspector } from './PromptInspector.tsx';
import type { PromptLibrary } from '../lib/promptLibrary.ts';
import { BUILTIN_IDS, BUILTIN_PROMPTS, promptSizeHint } from '../lib/prompts.ts';

interface Props {
  settings: Settings;
  models: ModelInfo[];
  modelError: string;
  modelErrorCode?: ModelErrorCode;
  loadingModels: boolean;
  disabled: boolean;
  desktop: boolean;
  desktopConfig: DesktopConfig | null;
  onChange: (patch: Partial<Settings>) => void;
  onRefresh: () => void;
  onSaveGenaiKey: (key: string) => Promise<void>;
  /** Custom transcription prompt in use (null = the built-in one chosen in settings.promptSet). */
  customPrompt: string | null;
  onCustomPrompt: (prompt: string | null) => void;
  /** Saved prompts; onPromptLibrary returns false if the browser refused to store them. */
  promptLibrary: PromptLibrary;
  onPromptLibrary: (lib: PromptLibrary) => boolean;
}

const DETAIL = [
  { value: 1024, label: 'Fast (1024 px)' },
  { value: 1344, label: 'Balanced (1344 px)' },
  { value: 1792, label: 'High detail (1792 px)' },
];

export function SettingsPanel({
  settings,
  models,
  modelError,
  modelErrorCode,
  loadingModels,
  disabled,
  desktop,
  desktopConfig,
  onChange,
  onRefresh,
  onSaveGenaiKey,
  customPrompt,
  onCustomPrompt,
  promptLibrary,
  onPromptLibrary,
}: Props) {
  const selected = models.find((m) => m.name === settings.model);
  // Typed freely, applied when the field loses focus (so typing "16384" isn't clamped at "1").
  const [ctxDraft, setCtxDraft] = useState(String(settings.numCtx));
  useEffect(() => setCtxDraft(String(settings.numCtx)), [settings.numCtx]);
  const applyCtx = () => {
    const n = Math.max(4096, Math.round(Number(ctxDraft) || 8192));
    setCtxDraft(String(n));
    if (n !== settings.numCtx) onChange({ numCtx: n });
  };

  const genai = settings.provider === 'genai';
  const [unloadNote, setUnloadNote] = useState('');
  const [unloading, setUnloading] = useState(false);
  const [genaiKeyDraft, setGenaiKeyDraft] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyNote, setKeyNote] = useState('');
  const [keyErr, setKeyErr] = useState('');

  const saveGenaiKey = async (nextKey: string) => {
    setSavingKey(true);
    setKeyErr('');
    setKeyNote('');
    try {
      await onSaveGenaiKey(nextKey);
      setGenaiKeyDraft('');
      setKeyNote(nextKey.trim() ? 'API key saved.' : 'API key removed.');
    } catch (e) {
      setKeyErr((e as Error).message);
    } finally {
      setSavingKey(false);
    }
  };

  const freeRam = async () => {
    setUnloading(true);
    const ok = await unloadModel(settings);
    setUnloadNote(ok ? 'Unloaded model from RAM.' : 'Model wasn’t loaded.');
    setUnloading(false);
  };
  const switchTo = (provider: Provider) => {
    if (provider === settings.provider) return;
    // Each provider keeps its own model; the list reloads for the new one.
    onChange({ provider, model: settings.lastModels[provider] ?? '' });
  };

  return (
    <div className="settings">
      <fieldset className="field provider-set" disabled={disabled}>
        <legend>Where the model runs</legend>
        <div className="seg" role="group" aria-label="Where the model runs">
          {(Object.keys(PROVIDERS) as Provider[]).map((p) => (
            <button key={p} type="button" aria-pressed={settings.provider === p} onClick={() => switchTo(p)}>
              {p === 'genai' && <span aria-hidden="true">☁ </span>}
              {PROVIDERS[p].label}
            </button>
          ))}
        </div>
        {genai ? (
          <>
            <p className="warn provider-note">
              <strong>Pages are sent to Purdue GenAI Studio</strong> (Purdue-run servers; approved for public and sensitive L2
              data). Use it for your own notes, <strong>never for student work</strong> (FERPA). Your saved work and project
              files still stay in this browser.
            </p>
            {desktop && (
              <div className="field desktop-key-field">
                <label htmlFor="desktop-genai-key">GenAI Studio API key</label>
                <div className="row">
                  <input
                    id="desktop-genai-key"
                    type="password"
                    value={genaiKeyDraft}
                    disabled={disabled || savingKey}
                    placeholder={desktopConfig?.hasGenaiKey ? 'Paste a new key to replace saved key' : 'Paste sk-… API key'}
                    autoComplete="off"
                    onChange={(e) => setGenaiKeyDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    className="primary"
                    disabled={disabled || savingKey || !genaiKeyDraft.trim()}
                    onClick={() => void saveGenaiKey(genaiKeyDraft)}
                  >
                    {savingKey ? 'Saving…' : 'Save key'}
                  </button>
                  {desktopConfig?.hasGenaiKey && (
                    <button
                      type="button"
                      disabled={disabled || savingKey}
                      onClick={() => void saveGenaiKey('')}
                    >
                      Remove key
                    </button>
                  )}
                </div>
                <p className="hint">
                  {desktopConfig?.hasGenaiKey ? (
                    <span className="ok-text">Key saved on this computer.</span>
                  ) : (
                    'No API key saved yet.'
                  )}{' '}
                  {keyNote && <span>{keyNote}</span>}
                  {keyErr && <span className="error-text">{keyErr}</span>}
                </p>
              </div>
            )}
          </>
        ) : (
          <p className="hint">Everything stays on this computer. Nothing is uploaded.</p>
        )}
      </fieldset>

      <div className="grid">
        <div className="field">
          <label htmlFor="model">{genai ? 'GenAI Studio model' : 'Ollama vision model'}</label>
          <div className="row">
            <select
              id="model"
              value={settings.model}
              disabled={disabled || !models.length}
              onChange={(e) => onChange({ model: e.target.value })}
              aria-describedby="model-help"
            >
              {!models.length && <option value="">{loadingModels ? 'Loading…' : 'No models found'}</option>}
              {models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}
                  {m.hosted ? '' : ` · ${m.sizeGB.toFixed(1)} GB`}
                  {m.vision === false ? ' · no vision' : m.missingProjector ? ' · missing mmproj?' : ''}
                </option>
              ))}
            </select>
            <button type="button" onClick={onRefresh} disabled={disabled || loadingModels}>
              Refresh
            </button>
            {!genai && (
              <button
                type="button"
                onClick={freeRam}
                disabled={disabled || unloading || !settings.model}
                title="Ask Ollama to unload the model from memory immediately (keep_alive: 0)"
              >
                {unloading ? 'Freeing…' : 'Free RAM'}
              </button>
            )}
          </div>
          {unloadNote && (
            <p className="hint" role="status" aria-live="polite">
              {unloadNote}
            </p>
          )}
          <div id="model-help" className="hint">
            {modelError && (
              <p className="error-text" role="alert">
                {modelError}{' '}
                {!genai && modelErrorCode === 'unreachable' && (
                  <button type="button" className="link" onClick={() => void openExternalUrl('https://ollama.com/download')}>
                    Download Ollama ↗
                  </button>
                )}
              </p>
            )}
            {selected?.vision === false ? (
              <p className="error-text">
                This model can’t read images. Pick a vision model{genai ? '.' : ' (e.g. pull one with “ollama pull …”).'}
              </p>
            ) : selected?.missingProjector ? (
              <p className="error-text">
                Ollama reports no vision projector (<code>mmproj</code>) for this vision/OCR model — common with Hugging Face{' '}
                <code>-i1-GGUF</code> repos that ship only text weights. You can still try converting, or switch to a bundled vision
                model (or combine its <code>mmproj-*.gguf</code> file in a Modelfile) if Ollama rejects images.
              </p>
            ) : genai ? (
              <p>
                Choose a model that reads images (for example a Qwen VL or Gemma model). Large models do best with the Larger models prompt below.
              </p>
            ) : (
              <p>
                Recommended on 8 GB machines (in order): qwen3.5:4b-mlx (Apple Silicon), qwen3-vl:4b-instruct-q4_K_M, or qwen2.5vl:3b. Any other Ollama vision model works too.
              </p>
            )}
          </div>
        </div>

        <div className="field">
          <label htmlFor="detail">Image detail</label>
          <select
            id="detail"
            value={settings.detail}
            disabled={disabled}
            onChange={(e) => onChange({ detail: Number(e.target.value) })}
          >
            {DETAIL.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
          <p className="hint">Higher detail reads small handwriting, brace notes, and labels better but takes longer.</p>
        </div>
      </div>

      {!genai && (
        <div className="field ctx-field">
          <label htmlFor="ctx">Context window (num_ctx)</label>
          <div className="row ctx-row">
            <input
              id="ctx"
              type="number"
              min={4096}
              step={1024}
              value={ctxDraft}
              disabled={disabled}
              aria-describedby="ctx-help"
              onChange={(e) => setCtxDraft(e.target.value)}
              onBlur={applyCtx}
              onKeyDown={(e) => {
                if (e.key === 'Enter') applyCtx();
              }}
            />
            <div className="seg" role="group" aria-label="Context window presets">
              {[4096, 8192, 16384].map((v) => (
                <button
                  key={v}
                  type="button"
                  disabled={disabled}
                  aria-pressed={settings.numCtx === v}
                  onClick={() => {
                    setCtxDraft(String(v));
                    onChange({ numCtx: v });
                  }}
                >
                  {v}
                </button>
              ))}
            </div>
          </div>
          <p id="ctx-help" className="hint">
            <strong>Recommended:</strong> <strong>8 GB Mac / PC:</strong> use <strong>4096</strong> with{' '}
            <code>qwen3.5:4b-mlx</code> or <code>qwen3-vl:4b-instruct-q4_K_M</code>, or <strong>4096–8192</strong> with{' '}
            <code>qwen2.5vl:3b</code> (and other 2B–4B vision models).{' '}
            <strong>16 GB+ Mac / PC:</strong> use <strong>8192</strong> for standard pages, or <strong>12288–16384</strong> for
            dense High-detail pages and mathematical redraws.
          </p>
        </div>
      )}

      <fieldset className="field prompt-set" disabled={disabled} aria-describedby="prompt-set-help">
        <legend>Transcription prompt</legend>
        {BUILTIN_IDS.map((id) => (
          <label key={id} className="prompt-choice">
            <input
              type="radio"
              name="prompt-set"
              value={id}
              checked={settings.promptSet === id}
              onChange={() => onChange({ promptSet: id })}
            />{' '}
            <span>
              <strong>{BUILTIN_PROMPTS[id].label}</strong>
              {id === 'everyday' ? ' (default)' : ''}
              <span className="hint">{BUILTIN_PROMPTS[id].hint}</span>
            </span>
          </label>
        ))}
        <label className="prompt-choice prompt-sub">
          <input
            type="checkbox"
            checked={settings.describeFigures}
            disabled={settings.promptSet !== 'large'}
            onChange={(e) => onChange({ describeFigures: e.target.checked })}
          />{' '}
          <span>
            With Larger models: also write a short title and a detailed description for each figure
            <span className="hint">One more request per figure. The title becomes the alt text; the description appears under the figure.</span>
          </span>
        </label>
        <p id="prompt-set-help" className="hint" role="status">
          {customPrompt !== null
            ? 'A custom prompt is in use (Advanced › Transcription prompt); this choice applies once you switch back to the built-in prompt.'
            : promptSizeHint(settings.promptSet, selected?.sizeGB) ||
              'Applies to pages you convert next. Converted pages keep their text until you convert them again.'}
        </p>
      </fieldset>

      <div className="checks">
        <label>
          <input
            type="checkbox"
            checked={settings.enhance}
            disabled={disabled}
            onChange={(e) => onChange({ enhance: e.target.checked })}
          />{' '}
          Boost contrast before reading (helps pencil and phone photos; ink colors are kept)
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.locateFigures}
            disabled={disabled}
            onChange={(e) => onChange({ locateFigures: e.target.checked })}
          />{' '}
          Ask the model where figures are when its list and the detected drawings disagree
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.autoRedraw}
            disabled={disabled}
            onChange={(e) => onChange({ autoRedraw: e.target.checked })}
          />{' '}
          Redraw mathematical graphs as clean SVG when their equation is in the notes
        </label>
        <label>
          <input
            type="checkbox"
            checked={settings.splitDensePages !== false}
            disabled={disabled}
            onChange={(e) => onChange({ splitDensePages: e.target.checked })}
          />{' '}
          Split dense small-model pages or two-column handouts into bands before reading
        </label>
        {!genai && (
          <label>
            <input
              type="checkbox"
              checked={settings.unloadAfterConvert !== false}
              disabled={disabled}
              onChange={(e) => onChange({ unloadAfterConvert: e.target.checked })}
            />{' '}
            Unload model from memory when conversion finishes (recommended on 8 GB machines)
          </label>
        )}
      </div>

      <details>
        <summary>Advanced</summary>
        {genai ? (
          <p className="hint">
            {desktop ? (
              <>
                GenAI Studio is reached through this app’s own local proxy, which attaches your API key saved in{' '}
                <code>{desktopConfig?.configPath || '~/Library/Application Support/org.ink2web.lite/.env.local'}</code>. The key never reaches web pages.
              </>
            ) : (
              <>
                GenAI Studio is reached through this app’s own server, which adds your API key from <code>.env.local</code> (see
                README › GenAI Studio). The key never reaches the browser.
              </>
            )}
          </p>
        ) : (
          <div className="grid">
            <div className="field">
              <label htmlFor="base">Ollama URL</label>
              <input
                id="base"
                value={settings.baseUrl}
                disabled={disabled}
                onChange={(e) => onChange({ baseUrl: e.target.value })}
                aria-describedby="base-help"
              />
              <p id="base-help" className="hint">
                {desktop
                  ? '“/ollama” uses the app’s local proxy (recommended). A direct URL needs OLLAMA_ORIGINS set.'
                  : '“/ollama” uses the dev-server proxy (recommended). A direct URL needs OLLAMA_ORIGINS set.'}
              </p>
            </div>
          </div>
        )}
        <PromptInspector
          customPrompt={customPrompt}
          onCustomPrompt={onCustomPrompt}
          promptSet={settings.promptSet}
          onPromptSet={(promptSet) => onChange({ promptSet })}
          library={promptLibrary}
          onLibrary={onPromptLibrary}
          disabled={disabled}
        />
      </details>
    </div>
  );
}
