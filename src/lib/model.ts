import type { ModelInfo, Provider, Settings } from '../types.ts';
import * as ollama from './ollama.ts';
import * as genai from './genai.ts';
import { OllamaError, VISION_NAME, type ChatRequest, type ModelErrorCode, type PullProgress } from './ollama.ts';
import { resolveProxyUrl } from './desktop.ts';

export { OllamaError, VISION_NAME, type ModelErrorCode, type PullProgress };

/**
 * One door to the model (3.0): local Ollama or Purdue GenAI Studio. The pipeline only
 * says which provider; everything else (prompts, clean-up, figures) is shared.
 */

/** Where the browser sends requests: both go through the app's own server (vite.config.ts). */
export const GENAI_URL = '/genai';

export const PROVIDERS: Record<Provider, { label: string; short: string }> = {
  ollama: { label: 'This computer (Ollama)', short: 'Local' },
  genai: { label: 'Purdue GenAI Studio', short: 'GenAI Studio' },
};

export const asProvider = (v: unknown): Provider => (v === 'genai' ? 'genai' : 'ollama');

/** The provider and URL for a settings object (spread into a chat request). */
export function endpoint(s: Pick<Settings, 'provider' | 'baseUrl'>): { provider: Provider; baseUrl: string } {
  return s.provider === 'genai' ? { provider: 'genai', baseUrl: GENAI_URL } : { provider: 'ollama', baseUrl: s.baseUrl };
}

export async function listModels(s: Pick<Settings, 'provider' | 'baseUrl'>, apiKey?: string): Promise<ModelInfo[]> {
  const e = endpoint(s);
  const baseUrl = await resolveProxyUrl(e.baseUrl);
  return e.provider === 'genai' ? genai.listModels(baseUrl, apiKey) : ollama.listModels(baseUrl);
}

export async function chat(req: ChatRequest): Promise<string> {
  const baseUrl = await resolveProxyUrl(req.baseUrl);
  const resolved = baseUrl === req.baseUrl ? req : { ...req, baseUrl };
  return resolved.provider === 'genai' ? genai.chat(resolved) : ollama.chat(resolved);
}

/** Releases the loaded Ollama model from memory (`keep_alive: 0`). Returns false for GenAI or unreachable Ollama. */
export async function unloadModel(s: Pick<Settings, 'provider' | 'baseUrl' | 'model'>): Promise<boolean> {
  if (s.provider === 'genai' || !s.model) return false;
  const baseUrl = await resolveProxyUrl(endpoint(s).baseUrl);
  return ollama.unloadModel(baseUrl, s.model);
}

/** Downloads an Ollama model by name with streaming progress callbacks. */
export async function pullModel(
  s: Pick<Settings, 'provider' | 'baseUrl'>,
  model: string,
  onProgress?: (p: PullProgress) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (s.provider === 'genai') throw new OllamaError('Model download is only available for local Ollama.', 'http');
  const baseUrl = await resolveProxyUrl(endpoint(s).baseUrl);
  return ollama.pullModel(baseUrl, model, onProgress, signal);
}

export interface RecommendedModel {
  name: string;
  badge: string;
  size: string;
  note: string;
}

export const RECOMMENDED_MODELS: RecommendedModel[] = [
  {
    name: 'qwen3.5:4b-mlx',
    badge: 'Best for Apple Silicon',
    size: '~3.4 GB',
    note: 'Strongest handwriting OCR and mathematical SVG redraws on M-series Macs.',
  },
  {
    name: 'qwen3-vl:4b-instruct-q4_K_M',
    badge: 'Cross-platform',
    size: '~3.3 GB',
    note: 'Fast 4B vision model for Mac, Windows, and Linux.',
  },
  {
    name: 'qwen2.5vl:3b',
    badge: 'Lightest',
    size: '~3.2 GB',
    note: 'Compact 3B fallback for tight 8 GB machines or simpler pages.',
  },
];

export type SetupState =
  | 'loading'
  | 'ready'
  | 'ollama_unreachable'
  | 'ollama_no_models'
  | 'ollama_no_vision'
  | 'genai_needs_key'
  | 'genai_unreachable'
  | 'error';

/** Classifies the current model/backend state into an actionable setup state for the UI. */
export function classifySetupState(input: {
  provider: Provider;
  models: ModelInfo[];
  selectedModel: string;
  modelError: string;
  modelErrorCode?: ModelErrorCode;
  loadingModels: boolean;
  genaiHasKey?: boolean | null;
}): SetupState {
  const { provider, models, selectedModel, modelError, modelErrorCode, loadingModels, genaiHasKey } = input;
  if (loadingModels && !models.length && !modelError) return 'loading';

  if (provider === 'ollama') {
    if (modelErrorCode === 'unreachable') return 'ollama_unreachable';
    if (modelError) {
      if (!models.length && /has no models/i.test(modelError)) return 'ollama_no_models';
      return 'error';
    }
    if (!models.length) return 'ollama_no_models';
    const selected = models.find((m) => m.name === selectedModel);
    if (models.every((m) => m.vision === false) || selected?.vision === false) return 'ollama_no_vision';
    return 'ready';
  }

  if (modelErrorCode === 'auth') return 'genai_needs_key';
  if (modelErrorCode === 'unreachable') return 'genai_unreachable';
  if (genaiHasKey === false && !models.length) return 'genai_needs_key';
  if (modelError) return 'error';
  if (!models.length) return 'genai_needs_key';
  return 'ready';
}

/** LightOnOCR models expect native empty/grounding prompts rather than instruction chat prompts. */
export const isLightOnOcrModel = (model: string): boolean => /lightonocr/i.test(model);

/** Compact <=3B edge models where thinking slows down generation or causes repetition loops. */
export const isSmallEdgeModel = (model: string, sizeGB?: number): boolean =>
  /\b(?:0\.8b|1b|1\.5b|2b|3b|e2b)\b/i.test(model) || (typeof sizeGB === 'number' && sizeGB > 0 && sizeGB < 2.8);

const EVERYDAY_MODEL_PRIORITY: RegExp[] = [
  /^qwen3\.5:4b(?:-mlx)?\b/i,
  /^qwen3-vl:4b-instruct(?:-q4_k_m)?\b/i,
  /^qwen3-vl:4b\b/i,
  /^qwen2\.5vl:3b\b/i,
];

/** The model to select when the current one isn't available, preferring everyday models in priority order. */
export function pickModel(list: ModelInfo[]): string {
  for (const pat of EVERYDAY_MODEL_PRIORITY) {
    const hit = list.find((m) => m.vision !== false && pat.test(m.name));
    if (hit) return hit.name;
  }
  return (
    list.find((m) => m.vision === true) ??
    list.find((m) => m.vision !== false && VISION_NAME.test(m.name)) ??
    list.find((m) => m.vision !== false) ??
    list[0]
  )?.name ?? '';
}

export type ModelTask =
  | 'transcribe'
  | 'reread'
  | 'locate'
  | 'shortAlt'
  | 'describe'
  | 'redrawAuto'
  | 'redrawRepair'
  | 'redrawManual';

/**
 * Per-task Ollama `think` policy (`true`, `false`, or `undefined` to omit):
 * - Perceptual OCR (`transcribe`, `reread`), tiny budget (`shortAlt`), and strict JSON-schema
 *   tasks (`locate`, `describe`) disable thinking (`false`) on thinking-capable models.
 * - LightOnOCR-3 always forces `false`.
 * - <=3B edge models (`qwen2.5vl:3b`, `qwen3.5:2b-mlx`, `ministral-3:3b`, `gemma4:e2b-it-qat`) keep thinking `false`.
 * - >=3.5B thinking models (`qwen3.5:4b-mlx`, 8B+) keep Round 1 auto-redraw fast (`false`), and
 *   enable `think: true` on `redrawRepair` (Round 2 diagnostics) and interactive `redrawManual`.
 */
export function resolveTaskThink(
  task: ModelTask,
  opts: { model: string; supportsThinking: boolean; sizeGB?: number; provider?: Provider },
): boolean | undefined {
  if (opts.provider === 'genai') return undefined;
  if (isLightOnOcrModel(opts.model)) return false;
  if (!opts.supportsThinking) return undefined;
  if (task === 'redrawRepair' || task === 'redrawManual') {
    return !isSmallEdgeModel(opts.model, opts.sizeGB);
  }
  return false;
}
