/**
 * Desktop bridge for Tauri v2 (`app.withGlobalTauri: true`).
 *
 * Uses zero external npm imports so browser builds, Node `--experimental-strip-types`
 * tests, and CLI scripts all run identically without a Tauri runtime.
 */

type TauriInvoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

interface TauriWindow {
  __TAURI__?: { core?: { invoke?: TauriInvoke } };
  __TAURI_INTERNALS__?: { invoke?: TauriInvoke };
}

function getInvoke(): TauriInvoke | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as TauriWindow;
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

/** True when running inside the Tauri desktop shell rather than a normal browser tab. */
export function isDesktop(): boolean {
  return getInvoke() !== null;
}

let proxyOriginPromise: Promise<string> | null = null;

/** Base URL of the embedded loopback proxy (e.g. `http://127.0.0.1:54321`), or `''` in browsers. */
export function proxyOrigin(): Promise<string> {
  const invoke = getInvoke();
  if (!invoke) return Promise.resolve('');
  if (!proxyOriginPromise) {
    proxyOriginPromise = invoke<string>('get_proxy_url').catch((err) => {
      proxyOriginPromise = null;
      throw err;
    });
  }
  return proxyOriginPromise;
}

/** Resolves relative proxy paths (`/ollama`, `/genai`) to the desktop loopback proxy when in Tauri. */
export async function resolveProxyUrl(url: string): Promise<string> {
  if (!isDesktop() || !url.startsWith('/')) return url;
  return `${await proxyOrigin()}${url}`;
}

/** Opens a native OS Save dialog in Tauri; returns `'unsupported'` in regular browsers. */
export async function saveTextFileDesktop(
  filename: string,
  content: string,
): Promise<'saved' | 'cancelled' | 'unsupported'> {
  const invoke = getInvoke();
  if (!invoke) return 'unsupported';
  const ok = await invoke<boolean>('save_text_file', { filename, content });
  return ok ? 'saved' : 'cancelled';
}
