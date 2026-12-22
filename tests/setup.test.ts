// Run: npm test   (First-run setup classifier, unreachable Ollama 502/network errors, pullModel progress, GenAI auth code)
import assert from 'node:assert/strict';
import { GenAIError, listModels as listGenaiModels } from '../src/lib/genai.ts';
import { classifySetupState } from '../src/lib/model.ts';
import { OllamaError, chat, listModels as listOllamaModels, pullModel, type PullProgress } from '../src/lib/ollama.ts';
import type { ModelInfo } from '../src/types.ts';

const realFetch = globalThis.fetch;

try {
  /* ---------------- 1. Ollama 502 proxy & network errors ---------------- */
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'Proxy failed reaching http://127.0.0.1:11434/api/tags: tcp connect error' }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  await assert.rejects(
    listOllamaModels('/ollama'),
    (e: unknown) =>
      e instanceof OllamaError &&
      e.code === 'unreachable' &&
      /Cannot reach Ollama/i.test(e.message) &&
      !/Proxy failed reaching/i.test(e.message),
  );

  await assert.rejects(
    chat({ baseUrl: '/ollama', model: 'qwen3.5:4b-mlx', messages: [{ role: 'user', content: 'hi' }] }),
    (e: unknown) => e instanceof OllamaError && e.code === 'unreachable',
  );

  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as typeof fetch;

  await assert.rejects(
    listOllamaModels('/ollama'),
    (e: unknown) => e instanceof OllamaError && e.code === 'unreachable',
  );

  /* ---------------- 2. pullModel streaming progress, error, & abort ---------------- */
  const ndjson = (lines: object[]) =>
    new Response(new Blob([lines.map((l) => `${JSON.stringify(l)}\n`).join('')]).stream(), { status: 200 });

  globalThis.fetch = (async () =>
    ndjson([
      { status: 'pulling manifest' },
      { status: 'downloading', completed: 500, total: 1000 },
      { status: 'downloading', completed: 1000, total: 1000 },
      { status: 'success' },
    ])) as typeof fetch;

  const progress: PullProgress[] = [];
  await pullModel('/ollama', 'qwen3.5:4b-mlx', (p) => progress.push(p));
  assert.equal(progress.length, 4);
  assert.equal(progress[0].percent, undefined);
  assert.equal(progress[1].percent, 50);
  assert.equal(progress[2].percent, 100);
  assert.equal(progress[3].status, 'success');

  globalThis.fetch = (async () => ndjson([{ error: 'pull model manifest: file does not exist' }])) as typeof fetch;
  await assert.rejects(
    pullModel('/ollama', 'missing:latest'),
    (e: unknown) => e instanceof OllamaError && e.code === 'http' && /does not exist/.test(e.message),
  );

  const ac = new AbortController();
  ac.abort();
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    return ndjson([]);
  }) as typeof fetch;
  await assert.rejects(
    pullModel('/ollama', 'qwen3.5:4b-mlx', undefined, ac.signal),
    (e: unknown) => (e as Error).name === 'AbortError',
  );

  /* ---------------- 3. GenAI auth & unreachable error codes ---------------- */
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ detail: 'Not authenticated' }), { status: 401 })) as typeof fetch;

  await assert.rejects(
    listGenaiModels('/genai'),
    (e: unknown) => e instanceof GenAIError && e.code === 'auth' && /\.env\.local/.test(e.message),
  );

  globalThis.fetch = (async () => {
    throw new TypeError('NetworkError');
  }) as typeof fetch;

  await assert.rejects(
    listGenaiModels('/genai'),
    (e: unknown) => e instanceof GenAIError && e.code === 'unreachable',
  );
} finally {
  globalThis.fetch = realFetch;
}

/* ---------------- 4. classifySetupState ---------------- */
const mk = (name: string, vision: boolean | null = true): ModelInfo => ({
  name,
  vision,
  thinking: false,
  sizeGB: 3.3,
});

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [],
    selectedModel: '',
    modelError: '',
    loadingModels: true,
  }),
  'loading',
);

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [],
    selectedModel: '',
    modelError: 'Cannot reach Ollama.',
    modelErrorCode: 'unreachable',
    loadingModels: false,
  }),
  'ollama_unreachable',
);

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [],
    selectedModel: '',
    modelError: 'Ollama is running but has no models. Pull a vision model first.',
    loadingModels: false,
  }),
  'ollama_no_models',
);

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [mk('llama3.1:8b', false)],
    selectedModel: 'llama3.1:8b',
    modelError: '',
    loadingModels: false,
  }),
  'ollama_no_vision',
);

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [mk('qwen3.5:4b-mlx', true)],
    selectedModel: 'qwen3.5:4b-mlx',
    modelError: '',
    loadingModels: false,
  }),
  'ready',
);

assert.equal(
  classifySetupState({
    provider: 'genai',
    models: [],
    selectedModel: '',
    modelError: 'GenAI Studio needs a valid API key (.env.local)',
    modelErrorCode: 'auth',
    loadingModels: false,
    genaiHasKey: false,
  }),
  'genai_needs_key',
);

assert.equal(
  classifySetupState({
    provider: 'genai',
    models: [],
    selectedModel: '',
    modelError: '',
    loadingModels: false,
    genaiHasKey: false,
  }),
  'genai_needs_key',
);

assert.equal(
  classifySetupState({
    provider: 'genai',
    models: [],
    selectedModel: '',
    modelError: 'Cannot reach Purdue GenAI Studio.',
    modelErrorCode: 'unreachable',
    loadingModels: false,
    genaiHasKey: true,
  }),
  'genai_unreachable',
);

assert.equal(
  classifySetupState({
    provider: 'ollama',
    models: [],
    selectedModel: '',
    modelError: 'Unexpected 500 error',
    modelErrorCode: 'http',
    loadingModels: false,
  }),
  'error',
);

assert.equal(
  classifySetupState({
    provider: 'genai',
    models: [mk('qwen3.8:27b', true)],
    selectedModel: 'qwen3.8:27b',
    modelError: '',
    loadingModels: false,
    genaiHasKey: true,
  }),
  'ready',
);

console.log('First-run setup and error-classification tests passed.');
