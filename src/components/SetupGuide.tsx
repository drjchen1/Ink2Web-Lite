import { useEffect, useRef, useState } from 'react';
import type { Provider, Settings } from '../types.ts';
import type { DesktopConfig } from '../lib/desktop.ts';
import { openExternalUrl } from '../lib/desktop.ts';
import { pullModel, RECOMMENDED_MODELS, type PullProgress, type SetupState } from '../lib/model.ts';

interface Props {
  setupState: SetupState;
  provider: Provider;
  settings: Settings;
  modelError: string;
  loadingModels: boolean;
  desktop: boolean;
  desktopConfig: DesktopConfig | null;
  onRefresh: () => void;
  onSwitchProvider: (provider: Provider) => void;
  onOpenSettings: () => void;
  onSaveGenaiKey: (key: string) => Promise<void>;
  onPullStateChange?: (pulling: boolean) => void;
}

function formatBytesGB(bytes: number): string {
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

export function SetupGuide({
  setupState,
  provider,
  settings,
  modelError,
  loadingModels,
  desktop,
  desktopConfig,
  onRefresh,
  onSwitchProvider,
  onOpenSettings,
  onSaveGenaiKey,
  onPullStateChange,
}: Props) {
  const [copiedModel, setCopiedModel] = useState<string | null>(null);
  const [pullingModel, setPullingModel] = useState<string | null>(null);
  const [pullProgress, setPullProgress] = useState<PullProgress | null>(null);
  const [pullError, setPullError] = useState('');
  const pullAbortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyError, setKeyError] = useState('');

  useEffect(() => {
    return () => {
      pullAbortRef.current?.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyPullCommand = async (modelName: string) => {
    const cmd = `ollama pull ${modelName}`;
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedModel(modelName);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedModel(null), 2000);
    } catch {
      setPullError(`Could not copy automatically. Run in Terminal: ${cmd}`);
    }
  };

  const startPull = async (modelName: string) => {
    if (pullingModel) return;
    const ac = new AbortController();
    pullAbortRef.current = ac;
    setPullingModel(modelName);
    setPullProgress({ status: 'Starting download…' });
    setPullError('');
    onPullStateChange?.(true);
    try {
      await pullModel(settings, modelName, (p) => setPullProgress(p), ac.signal);
      setPullProgress({ status: 'Complete!', percent: 100 });
      onRefresh();
    } catch (e) {
      if ((e as Error).name !== 'AbortError') {
        setPullError((e as Error).message);
      }
    } finally {
      pullAbortRef.current = null;
      setPullingModel(null);
      onPullStateChange?.(false);
    }
  };

  const cancelPull = () => {
    pullAbortRef.current?.abort();
  };

  const handleSaveKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setKeyError('Paste an API key first.');
      return;
    }
    setSavingKey(true);
    setKeyError('');
    try {
      await onSaveGenaiKey(trimmed);
      setApiKeyInput('');
    } catch (err) {
      setKeyError((err as Error).message);
    } finally {
      setSavingKey(false);
    }
  };

  if (setupState === 'error') {
    return (
      <section className="setup-card" aria-labelledby="setup-h">
        <div className="setup-head">
          <h2 id="setup-h">Model connection issue</h2>
          <p className="hint">{modelError || 'Could not load models.'}</p>
        </div>
        <div className="actions">
          <button type="button" className="primary" onClick={onRefresh} disabled={loadingModels}>
            {loadingModels ? 'Checking…' : 'Check again'}
          </button>
          <button type="button" onClick={onOpenSettings}>
            Open model settings
          </button>
        </div>
      </section>
    );
  }

  if (provider === 'genai') {
    const genaiUrl = desktopConfig?.genaiUrl || 'https://genai.rcac.purdue.edu';
    const configLocation = desktopConfig?.configPath || '~/Library/Application Support/org.ink2web.lite/.env.local';
    return (
      <section className="setup-card" aria-labelledby="setup-h">
        <div className="setup-head">
          <h2 id="setup-h">Connect Purdue GenAI Studio</h2>
          <p className="hint">
            Use hosted vision models with a Purdue GenAI Studio API key. Already have a <code>.ink2web.json</code> project? Open it anytime without a model.
          </p>
        </div>

        {setupState === 'genai_needs_key' ? (
          <>
            {desktop ? (
              <div className="setup-steps">
                <div className="setup-step">
                  <span className="setup-step-num" aria-hidden="true">1</span>
                  <div className="setup-step-body">
                    <div className="setup-step-title">Create an API key in Purdue GenAI Studio</div>
                    <p className="hint">
                      Sign in, open <strong>Settings › Account › API Keys</strong>, and create a key.
                    </p>
                    <div className="actions">
                      <button type="button" onClick={() => void openExternalUrl(genaiUrl)}>
                        Open GenAI Studio ↗
                      </button>
                    </div>
                  </div>
                </div>

                <div className="setup-step">
                  <span className="setup-step-num" aria-hidden="true">2</span>
                  <div className="setup-step-body">
                    <div className="setup-step-title">Paste your API key</div>
                    <form className="setup-key-form" onSubmit={(e) => void handleSaveKey(e)}>
                      <label htmlFor="setup-genai-key" className="sr-only">
                        GenAI Studio API key
                      </label>
                      <input
                        id="setup-genai-key"
                        type="password"
                        value={apiKeyInput}
                        onChange={(e) => setApiKeyInput(e.target.value)}
                        placeholder="sk-…"
                        autoComplete="off"
                        disabled={savingKey}
                      />
                      <button type="submit" className="primary" disabled={savingKey || !apiKeyInput.trim()}>
                        {savingKey ? 'Saving…' : 'Save & connect'}
                      </button>
                    </form>
                    {keyError && (
                      <p className="error-text" role="alert">
                        {keyError}
                      </p>
                    )}
                    {modelError && !keyError && (
                      <p className="hint error-text" role="status">
                        {modelError}
                      </p>
                    )}
                    <p className="hint">
                      Saved locally to <code>{configLocation}</code> and attached only by this app’s local proxy.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="setup-steps">
                <div className="setup-step">
                  <span className="setup-step-num" aria-hidden="true">1</span>
                  <div className="setup-step-body">
                    <div className="setup-step-title">Add your GenAI Studio key to <code>.env.local</code></div>
                    <p className="hint">
                      Put <code>GENAI_API_KEY=sk-…</code> in <code>.env.local</code> in the project folder, restart the app server, then click <strong>Check again</strong>.
                    </p>
                    {modelError && (
                      <p className="error-text" role="alert">
                        {modelError}
                      </p>
                    )}
                    <div className="actions">
                      <button type="button" className="primary" onClick={onRefresh} disabled={loadingModels}>
                        {loadingModels ? 'Checking…' : 'Check again'}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="setup-steps">
            <div className="setup-step">
              <span className="setup-step-num" aria-hidden="true">!</span>
              <div className="setup-step-body">
                <div className="setup-step-title">GenAI Studio is unreachable</div>
                <p className="error-text" role="alert">
                  {modelError || 'Cannot reach Purdue GenAI Studio. Check your internet connection and try again.'}
                </p>
                <div className="actions">
                  <button type="button" className="primary" onClick={onRefresh} disabled={loadingModels}>
                    {loadingModels ? 'Checking…' : 'Check again'}
                  </button>
                  <button type="button" onClick={onOpenSettings}>
                    Open model settings
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="setup-foot">
          <button type="button" className="link" onClick={() => onSwitchProvider('ollama')}>
            Use local Ollama instead
          </button>
        </div>
      </section>
    );
  }

  const ollamaRunning = setupState === 'ollama_no_models' || setupState === 'ollama_no_vision';

  return (
    <section className="setup-card" aria-labelledby="setup-h">
      <div className="setup-head">
        <h2 id="setup-h">Set up a vision model to convert notes</h2>
        <p className="hint">
          Runs privately on your computer — nothing is uploaded. Already have a <code>.ink2web.json</code> project? Open it anytime without a model.
        </p>
      </div>

      <div className="setup-steps">
        <div className={`setup-step${ollamaRunning ? ' done' : ''}`}>
          <span className="setup-step-num" aria-hidden="true">
            {ollamaRunning ? '✓' : '1'}
          </span>
          <div className="setup-step-body">
            {ollamaRunning ? (
              <div className="setup-step-title ok-text">Ollama is running</div>
            ) : (
              <>
                <div className="setup-step-title">Install and open Ollama</div>
                <p className="hint">
                  Download Ollama, drag it to <strong>Applications</strong>, and open it once so it runs in the background.
                </p>
                <div className="actions">
                  <button type="button" className="primary" onClick={() => void openExternalUrl('https://ollama.com/download')}>
                    Download Ollama ↗
                  </button>
                  <button type="button" onClick={onRefresh} disabled={loadingModels}>
                    {loadingModels ? 'Checking…' : 'Check again'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        <div className={`setup-step${!ollamaRunning ? ' muted' : ''}`}>
          <span className="setup-step-num" aria-hidden="true">2</span>
          <div className="setup-step-body">
            <div className="setup-step-title">
              {setupState === 'ollama_no_vision'
                ? 'Download a vision model (installed models cannot read images)'
                : 'Download a vision model (one-time, ~3.3 GB)'}
            </div>
            {!ollamaRunning ? (
              <>
                <p className="hint">
                  Once Ollama is open, you can download a model right here — or run this in Terminal:
                </p>
                <div className="setup-cmd-row">
                  <code className="setup-cmd">ollama pull {RECOMMENDED_MODELS[0].name}</code>
                  <button type="button" onClick={() => void copyPullCommand(RECOMMENDED_MODELS[0].name)}>
                    {copiedModel === RECOMMENDED_MODELS[0].name ? 'Copied!' : 'Copy command'}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="hint">
                  {setupState === 'ollama_no_vision'
                    ? 'Your current Ollama model is text-only. Download one of these vision models to read handwritten pages:'
                    : 'Pick one model below to download directly into Ollama (first choice recommended for Apple Silicon):'}
                </p>
                <div className="setup-models">
                  {RECOMMENDED_MODELS.map((m) => {
                    const isPullingThis = pullingModel === m.name;
                    const anyPulling = pullingModel !== null;
                    return (
                      <div key={m.name} className="setup-model-row">
                        <div className="setup-model-info">
                          <div className="setup-model-name">
                            <code>{m.name}</code>{' '}
                            <span className="badge">{m.badge}</span>{' '}
                            <span className="hint">{m.size}</span>
                          </div>
                          <div className="hint">{m.note}</div>
                        </div>
                        <div className="actions">
                          {isPullingThis ? (
                            <button type="button" className="danger" onClick={cancelPull}>
                              Cancel
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="primary"
                              disabled={anyPulling || loadingModels}
                              onClick={() => void startPull(m.name)}
                            >
                              Download
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={anyPulling && !isPullingThis}
                            onClick={() => void copyPullCommand(m.name)}
                          >
                            {copiedModel === m.name ? 'Copied!' : 'Copy command'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {pullingModel && pullProgress && (
                  <div className="setup-progress" role="status" aria-live="polite">
                    <div className="setup-progress-head">
                      <span>
                        <strong>{pullingModel}</strong>: {pullProgress.status}
                      </span>
                      <span>
                        {pullProgress.percent !== undefined ? `${pullProgress.percent}%` : ''}
                        {pullProgress.completed !== undefined && pullProgress.total !== undefined
                          ? ` (${formatBytesGB(pullProgress.completed)} / ${formatBytesGB(pullProgress.total)})`
                          : ''}
                      </span>
                    </div>
                    <progress max={100} value={pullProgress.percent} />
                  </div>
                )}

                {pullError && (
                  <p className="error-text" role="alert">
                    {pullError}
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <div className="setup-foot">
        <button type="button" className="link" onClick={() => onSwitchProvider('genai')}>
          Or use Purdue GenAI Studio instead
        </button>
        <button type="button" className="link" onClick={onOpenSettings}>
          Open model settings
        </button>
      </div>
    </section>
  );
}
