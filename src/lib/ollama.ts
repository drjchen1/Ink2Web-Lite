import type { ModelInfo } from '../types.ts';

/** Hosted or older Ollama lists don't always report capabilities; these names usually read images. */
export const VISION_NAME =
  /vl\b|vision|llava|pixtral|gemma-?[34]|qwen3\.[5-9]|qwen-?2(?:\.5)?-?vl|lightonocr|\bocr\b|ocr-|ministral-?3|minicpm-v|mistral-small|internvl|moondream|bakllava|cogvlm|glm-?4v|deepseek-vl|smolvlm|paligemma|molmo|ovis|florence|(?:llama|phi|granite)[^\s]*vision/i;

export interface OllamaShowResponse {
  capabilities?: string[];
  projector_info?: Record<string, unknown>;
  model_info?: Record<string, unknown>;
}

const VISION_ARCH = /vl|vision|ocr|llava|pixtral|gemma3|gemma4|mllama|minicpmv|internvl|qwen2vl|qwen25vl|qwen3vl/i;

/**
 * Infers whether an Ollama model can read images from `/api/show` metadata + name.
 * Community Hugging Face `-i1-GGUF` repos sometimes omit the `mmproj` file, causing
 * Ollama to report `capabilities: ["completion"]` without `"vision"`; in that case
 * we flag `missingProjector` instead of hard-blocking conversion so users can either
 * test or see the exact cause if Ollama rejects image inputs.
 */
export function inferOllamaVision(
  name: string,
  show: OllamaShowResponse | null,
): { vision: boolean | null; missingProjector?: boolean } {
  const caps = show?.capabilities ?? null;
  const hasProjector = !!show?.projector_info && Object.keys(show.projector_info).length > 0;
  const hasVisionTensor =
    !!show?.model_info && Object.keys(show.model_info).some((k) => /(?:^|\.)(?:vision|clip|mmproj)(?:\.|$)/i.test(k));

  if ((caps && caps.includes('vision')) || hasProjector || hasVisionTensor) {
    return { vision: true };
  }
  if (caps) {
    const arch = String(show?.model_info?.['general.architecture'] ?? '');
    if (VISION_NAME.test(name) || VISION_ARCH.test(arch)) {
      return { vision: null, missingProjector: true };
    }
    return { vision: false };
  }
  return { vision: VISION_NAME.test(name) ? true : null };
}

/** Minimal Ollama REST client: list models, stream a chat, request JSON. */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Base64 images WITHOUT the data: prefix (Ollama's format). */
  images?: string[];
}

export interface ChatRequest {
  /** Which server answers (3.0). Missing means Ollama. */
  provider?: 'ollama' | 'genai';
  baseUrl: string;
  /** Optional Bearer API key for direct GenAI Studio requests (used by CLI). */
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  /** Ollama model options (temperature, num_ctx, num_predict, ...). */
  options?: Record<string, unknown>;
  /** "json" or a JSON schema for structured output. */
  format?: unknown;
  /** Explicit Ollama `think` override (true / false); takes precedence over `disableThinking`. */
  think?: boolean;
  /** Legacy shorthand: send think:false when `think` is unset. */
  disableThinking?: boolean;
  signal?: AbortSignal;
  /** Called with each streamed text chunk. Return false to stop early. */
  onToken?: (chunk: string, full: string) => boolean | void;
  /** GenAI Studio only: called when a rate-limited request waits before retrying. */
  onWait?: (seconds: number) => void;
}

export type ModelErrorCode = 'unreachable' | 'auth' | 'rate_limit' | 'missing_projector' | 'http';

export class OllamaError extends Error {
  readonly code?: ModelErrorCode;
  constructor(message: string, code?: ModelErrorCode) {
    super(message);
    this.code = code;
  }
}

const trimSlash = (u: string) => u.replace(/\/+$/, '');
const UNREACHABLE_OLLAMA_MSG = 'Cannot reach Ollama. Open the Ollama app (or run "ollama serve") and try again.';

async function request(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new OllamaError(UNREACHABLE_OLLAMA_MSG, 'unreachable');
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = ((await res.json()) as { error?: string }).error ?? '';
    } catch {
      /* body not JSON */
    }
    if (
      res.status === 502 ||
      ((res.status === 503 || res.status === 504) &&
        /proxy failed reaching|econnrefused|connection refused|connect error/i.test(detail))
    ) {
      throw new OllamaError(UNREACHABLE_OLLAMA_MSG, 'unreachable');
    }
    throw new OllamaError(`Ollama error ${res.status}${detail ? `: ${detail}` : ''}`, 'http');
  }
  return res;
}

/** Lists installed models, marking which ones accept images. */
export async function listModels(baseUrl: string): Promise<ModelInfo[]> {
  const base = trimSlash(baseUrl);
  const tags = (await (await request(`${base}/api/tags`)).json()) as {
    models?: { name: string; size: number }[];
  };
  const models = tags.models ?? [];
  const infos = await Promise.all(
    models.map(async (m): Promise<ModelInfo> => {
      let show: OllamaShowResponse | null = null;
      try {
        show = (await (
          await request(`${base}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: m.name }),
          })
        ).json()) as OllamaShowResponse;
      } catch {
        /* older Ollama: capabilities unknown */
      }
      const caps = show?.capabilities ?? null;
      const inferred = inferOllamaVision(m.name, show);
      return {
        name: m.name,
        vision: inferred.vision,
        ...(inferred.missingProjector ? { missingProjector: true } : {}),
        thinking: caps
          ? caps.includes('thinking')
          : /\b(?:qwen3\.5|gemma-?4|lightonocr-?3|deepseek-r1|qwq)\b/i.test(m.name),
        sizeGB: m.size / 1e9,
      };
    }),
  );
  // Vision models first, then unverified/missingProjector, then confirmed non-vision, then alphabetical.
  const rank = (m: ModelInfo) => (m.vision === true ? 2 : m.vision === false ? 0 : 1);
  return infos.sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
}

/** Detects repeating tail loops inside reasoning traces when thinking is enabled. */
function isLoopingThinking(text: string): boolean {
  const tail = text.slice(-900);
  for (let p = 10; p <= 180; p++) {
    const unit = tail.slice(-p);
    if (!unit.trim()) continue;
    let count = 1;
    while (count < 8 && (count + 1) * p <= tail.length && tail.slice(-(count + 1) * p, -count * p) === unit) count++;
    if (count >= 6) return true;
  }
  return false;
}

/** Streams a chat completion and resolves with the full text. */
export async function chat(req: ChatRequest): Promise<string> {
  const thinkVal = req.think !== undefined ? req.think : req.disableThinking ? false : undefined;
  const body: Record<string, unknown> = {
    model: req.model,
    messages: req.messages,
    stream: true,
    keep_alive: '15m',
    options: req.options ?? {},
  };
  if (req.format) body.format = req.format;
  if (thinkVal !== undefined) body.think = thinkVal;

  const url = `${trimSlash(req.baseUrl)}/api/chat`;
  const send = () =>
    request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: req.signal,
    });

  const formatProjectorError = (err: unknown): unknown => {
    if (
      err instanceof OllamaError &&
      /missing data required for image input|does not support image|image input is not supported/i.test(err.message)
    ) {
      return new OllamaError(
        `Ollama cannot feed images to "${req.model}" because its vision projector (mmproj) is missing. Many Hugging Face "-i1-GGUF" repos contain only the text weights — pull a GGUF repo that bundles mmproj-*.gguf (or combine the model GGUF and mmproj GGUF in an Ollama Modelfile), or pick a bundled vision model such as qwen3.5:4b-mlx.`,
        'missing_projector',
      );
    }
    return err;
  };

  let res: Response;
  try {
    res = await send();
  } catch (e) {
    if (
      body.think !== undefined &&
      e instanceof OllamaError &&
      /(?:does not support thinking|unknown field.*think|\b400\b.*think)/i.test(e.message)
    ) {
      delete body.think;
      try {
        res = await send();
      } catch (e2) {
        throw formatProjectorError(e2);
      }
    } else {
      throw formatProjectorError(e);
    }
  }
  if (!res.body) throw new OllamaError('Ollama returned an empty response.');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let thinkingText = '';

  const handleLine = (line: string): boolean => {
    if (!line.trim()) return true;
    let msg: { message?: { content?: string; thinking?: string }; error?: string; done?: boolean };
    try {
      msg = JSON.parse(line);
    } catch {
      return true; // a stray non-JSON line (proxy keep-alive etc.): skip it rather than fail the page
    }
    if (msg.error) throw new OllamaError(msg.error);
    const thinkChunk = msg.message?.thinking ?? '';
    if (thinkChunk) {
      thinkingText += thinkChunk;
      if (thinkVal === true && thinkingText.length > 800 && isLoopingThinking(thinkingText)) {
        // Stuck before writing any answer: say so instead of returning an empty answer (3.6.0).
        if (!full.trim()) throw new OllamaError(`${req.model} got stuck repeating itself while thinking. Try again, or turn thinking off for this task.`);
        return false;
      }
    }
    const chunk = msg.message?.content ?? '';
    if (chunk) {
      full += chunk;
      if (req.onToken?.(chunk, full) === false) return false;
    }
    return !msg.done;
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!handleLine(line)) {
          await reader.cancel();
          return full;
        }
      }
    }
    handleLine(buffer);
  } catch (e) {
    await reader.cancel().catch(() => undefined); // stop the model generating into the void
    throw e;
  } finally {
    reader.releaseLock?.();
  }
  return full;
}

/** Asks Ollama to evict `model` from GPU/system RAM immediately (`keep_alive: 0`). Never throws. */
export async function unloadModel(baseUrl: string, model: string): Promise<boolean> {
  if (!model.trim()) return false;
  try {
    const res = await fetch(`${trimSlash(baseUrl)}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt: '', keep_alive: 0 }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface PullProgress {
  status: string;
  completed?: number;
  total?: number;
  percent?: number;
}

/** Downloads an Ollama model via `/api/pull` with streaming progress updates. */
export async function pullModel(
  baseUrl: string,
  model: string,
  onProgress?: (p: PullProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await request(`${trimSlash(baseUrl)}/api/pull`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, stream: true }),
    signal,
  });
  if (!res.body) throw new OllamaError('Ollama returned an empty response while downloading.', 'http');

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleLine = (line: string): void => {
    if (!line.trim()) return;
    let msg: { status?: string; completed?: number; total?: number; error?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.error) throw new OllamaError(msg.error, 'http');
    const completed = typeof msg.completed === 'number' ? msg.completed : undefined;
    const total = typeof msg.total === 'number' ? msg.total : undefined;
    const percent =
      total !== undefined && total > 0 && completed !== undefined && completed >= 0
        ? Math.min(100, Math.round((completed / total) * 100))
        : undefined;
    onProgress?.({
      status: msg.status ?? 'Downloading…',
      completed,
      total,
      percent,
    });
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
      }
    }
    handleLine(buffer);
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    throw e;
  } finally {
    reader.releaseLock?.();
  }
}
