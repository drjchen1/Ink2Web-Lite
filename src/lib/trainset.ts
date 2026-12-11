import type { Figure, Page } from '../types.ts';
import { TRANSCRIBE_SYSTEM, transcribePrompt, type BuiltinPromptId } from './prompts.ts';
import { stripThinkingTraces } from './transcript.ts';

/**
 * Training-set helpers (3.6): pure functions shared by `cli/trainset.ts` and the tests.
 *
 * The workflow builds a page-level transcription data set for a small local "student"
 * model from three versions of each page:
 *   student  - what the local model wrote (an ordinary .ink2web.json from `npm run convert`)
 *   teacher  - a GenAI Studio model's correction of that draft, made while looking at the page
 *   final    - the teacher version after you checked it in the app (optional but best)
 *
 * The training target is the best version available (final > teacher), written in the
 * same raw format the transcription prompt asks the model for, so training matches use.
 */

/** One page of the data set, stored one per line in records.jsonl. */
export interface TrainRecord {
  /** Hash of the page image: the same page always gets the same id (re-collecting updates it). */
  id: string;
  /** 'verified' = you checked it; 'teacher' = the teacher's correction only. */
  status: 'verified' | 'teacher';
  /** Image path relative to the data-set folder. */
  image: string;
  label: string;
  /** Which built-in transcription prompt the target is written for. */
  prompt: BuiltinPromptId;
  student: { model: string; text: string };
  teacher?: { model: string; text: string };
  /** The checked version (verified records only). */
  final?: string;
  /** What the student should have written (the training answer). */
  target: string;
  metrics: {
    /** Student draft vs target. */
    student: TextScore;
    /** Teacher vs target (verified records only): how much checking the teacher needed. */
    teacher?: TextScore;
  };
  collectedAt: string;
}

export interface TextScore {
  /** Character error rate: character edits / target length. */
  cer: number;
  /** Word-level edits (insert, delete, or replace one word): "corrections". */
  wordEdits: number;
  targetWords: number;
}

/* ------------------------------------------------------------------------------ */
/* Target text                                                                    */
/* ------------------------------------------------------------------------------ */

const FIGURE_MARKER = /^\s*\[\[\s*FIGURE\s+(\d+)\s*\]\]\s*$/i;
/** App-only layout lines the transcription prompt never asks the model to write. */
const LAYOUT_ONLY = /^\s*\[\[\s*(?:columns|next|\/columns|CLEAR|FIGROW(?:\s+\d+)+)\s*\]\]\s*$/i;

/**
 * A page source as the model would have written it: numbered markers [[FIGURE n]]
 * become [[FIGURE: alt text]] again, and app-only layout lines are dropped.
 */
export function toTrainingTarget(source: string, figures: Pick<Figure, 'id' | 'alt'>[]): string {
  const alt = new Map(figures.map((f) => [f.id, f.alt.replace(/\s+/g, ' ').replace(/\]\]/g, '] ]').trim()]));
  const lines: string[] = [];
  for (const line of source.split('\n')) {
    if (LAYOUT_ONLY.test(line)) continue;
    const m = line.match(FIGURE_MARKER);
    lines.push(m ? `[[FIGURE: ${alt.get(Number(m[1])) || 'figure'}]]` : line);
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ------------------------------------------------------------------------------ */
/* Teacher prompt                                                                 */
/* ------------------------------------------------------------------------------ */

export const TEACHER_SYSTEM = `You check transcriptions of handwritten mathematics notes against the page image. You fix transcription mistakes only; you never solve, explain, summarize, or improve the mathematics itself, even when the handwriting contains a mathematical error.`;

/** The teacher's instructions: the student's own format rules, then the draft to correct. */
export function teacherPrompt(draft: string, promptSet: BuiltinPromptId = 'everyday'): string {
  return `Below is a draft transcription of the attached page, written by a smaller model. Compare it carefully with the image, line by line, and correct it.

Fix: misread symbols, letters, subscripts, exponents, signs, and digits; missing or extra words, lines, or equations; wrong reading order; LaTeX that does not say what is written.
Keep: everything that is already right, exactly as it is (same wording, line breaks, and LaTeX style). Make the smallest change that fixes each mistake.
Never change a figure marker line such as [[FIGURE 2]]: keep each one, unchanged, on its own line in the same place. Keep any [[note: ...]] or similar tags in the draft's style.
If something on the page is truly unreadable, write [illegible] there.

The draft must follow these format rules (they were given to the smaller model):
<<<RULES
${transcribePrompt(promptSet)}
RULES>>>

The draft:
<<<DRAFT
${draft}
DRAFT>>>

Answer with the complete corrected transcription only: no comments, no list of changes, no code fences.`;
}

/**
 * Cleans the teacher's answer and makes sure every figure marker survived (any that
 * went missing are added at the end, so the page can still be opened and checked).
 */
export function cleanTeacherAnswer(answer: string, draft: string): { text: string; restoredMarkers: number[] } {
  let text = stripThinkingTraces(answer).trim();
  const fence = text.match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
  if (fence) text = fence[1].trim();
  text = text.replace(/^<<<DRAFT\n?|\n?DRAFT>>>$/g, '').trim();
  const ids = (s: string) => new Set(s.split('\n').map((l) => l.match(FIGURE_MARKER)?.[1]).filter(Boolean).map(Number));
  const have = ids(text);
  const restoredMarkers = [...ids(draft)].filter((id) => !have.has(id));
  if (restoredMarkers.length) text += `\n\n${restoredMarkers.map((id) => `[[FIGURE ${id}]]`).join('\n\n')}`;
  return { text, restoredMarkers };
}

/* ------------------------------------------------------------------------------ */
/* Scoring                                                                        */
/* ------------------------------------------------------------------------------ */

/** Levenshtein distance between two sequences (two-row, O(min) memory). */
export function editDistance<T>(a: ArrayLike<T>, b: ArrayLike<T>): number {
  if (a.length < b.length) [a, b] = [b, a];
  let prev = new Array<number>(b.length + 1);
  let cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[b.length];
}

/** Whitespace differences don't count as mistakes. */
const norm = (s: string) => s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
const words = (s: string) => norm(s).split(/\s+/).filter(Boolean);

/** How far `text` is from `target`. */
export function scoreText(text: string, target: string): TextScore {
  const t = norm(target);
  const cer = t.length ? editDistance(norm(text), t) / t.length : norm(text).length ? 1 : 0;
  const tw = words(target);
  return { cer: Math.round(cer * 10000) / 10000, wordEdits: editDistance(words(text), tw), targetWords: tw.length };
}

/* ------------------------------------------------------------------------------ */
/* Records, test set, and export                                                  */
/* ------------------------------------------------------------------------------ */

/** Builds one record from the three versions of a page (teacher/final may be missing). */
export function buildRecord(args: {
  id: string;
  image: string;
  promptSet: BuiltinPromptId;
  student: { model: string; page: Page };
  teacher?: { model: string; page: Page };
  final?: Page;
  now?: Date;
}): TrainRecord | null {
  const studentText = toTrainingTarget(args.student.page.source, args.student.page.figures);
  const teacherText = args.teacher ? toTrainingTarget(args.teacher.page.source, args.teacher.page.figures) : undefined;
  const finalText = args.final ? toTrainingTarget(args.final.source, args.final.figures) : undefined;
  const target = finalText ?? teacherText;
  if (!target) return null;
  return {
    id: args.id,
    status: finalText !== undefined ? 'verified' : 'teacher',
    image: args.image,
    label: args.student.page.label,
    prompt: args.promptSet,
    student: { model: args.student.model, text: studentText },
    ...(args.teacher && teacherText !== undefined ? { teacher: { model: args.teacher.model, text: teacherText } } : {}),
    ...(finalText !== undefined ? { final: finalText } : {}),
    target,
    metrics: {
      student: scoreText(studentText, target),
      ...(finalText !== undefined && teacherText !== undefined ? { teacher: scoreText(teacherText, target) } : {}),
    },
    collectedAt: (args.now ?? new Date()).toISOString(),
  };
}

/** Adds or replaces records by id. A teacher-only record never replaces a verified one. */
export function upsertRecords(existing: TrainRecord[], incoming: TrainRecord[]): { records: TrainRecord[]; added: number; updated: number; kept: number } {
  const byId = new Map(existing.map((r) => [r.id, r]));
  let added = 0;
  let updated = 0;
  let kept = 0;
  for (const r of incoming) {
    const old = byId.get(r.id);
    if (!old) added++;
    else if (old.status === 'verified' && r.status === 'teacher') {
      kept++;
      continue;
    } else updated++;
    byId.set(r.id, r);
  }
  return { records: [...byId.values()], added, updated, kept };
}

export const parseJsonl = <T>(text: string): T[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);

export const toJsonl = (rows: unknown[]): string => rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');

/** A small seeded random generator, so a split is the same every run. */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Picks `count` ids at random (seeded), preferring verified records. */
export function pickTestIds(records: TrainRecord[], count: number, seed = 366): string[] {
  const rand = mulberry32(seed);
  const shuffled = (rs: TrainRecord[]) =>
    rs
      .map((r) => ({ r, k: rand() }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.r.id);
  const verified = shuffled(records.filter((r) => r.status === 'verified'));
  const rest = shuffled(records.filter((r) => r.status !== 'verified'));
  return [...verified, ...rest].slice(0, Math.max(0, count));
}

/** Splits non-test records into train / valid (about 1 in 10 to valid, seeded by id). */
export function splitRecords(
  records: TrainRecord[],
  testIds: Set<string>,
  opts: { verifiedOnly?: boolean; validEvery?: number } = {},
): { train: TrainRecord[]; valid: TrainRecord[]; test: TrainRecord[] } {
  const every = Math.max(2, opts.validEvery ?? 10);
  const usable = records.filter((r) => !opts.verifiedOnly || r.status === 'verified');
  const test = records.filter((r) => testIds.has(r.id));
  const pool = usable.filter((r) => !testIds.has(r.id));
  const bucket = (id: string) => parseInt(id.slice(0, 8), 16) % every;
  let valid = pool.filter((r) => bucket(r.id) === 0);
  let train = pool.filter((r) => bucket(r.id) !== 0);
  if (!valid.length && train.length > 1) {
    valid = [train[train.length - 1]];
    train = train.slice(0, -1);
  }
  return { train, valid, test };
}

/**
 * One training example in mlx-vlm's Qwen chat format: the same system and user prompt
 * the app sends, the page image, and the target as the assistant's answer.
 */
export function toMlxExample(r: TrainRecord, imagePath: string): Record<string, unknown> {
  return {
    images: [imagePath],
    messages: [
      { role: 'system', content: [{ type: 'text', text: TRANSCRIBE_SYSTEM }] },
      {
        role: 'user',
        content: [
          { type: 'image', image: imagePath },
          { type: 'text', text: transcribePrompt(r.prompt) },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: r.target }] },
    ],
  };
}

/** A DPO/ORPO preference pair (chosen = target, rejected = student draft), for a later experiment. */
export function toPreferenceExample(r: TrainRecord, imagePath: string): Record<string, unknown> | null {
  if (r.student.text.trim() === r.target.trim()) return null;
  return {
    images: [imagePath],
    prompt: transcribePrompt(r.prompt),
    system: TRANSCRIBE_SYSTEM,
    chosen: r.target,
    rejected: r.student.text,
  };
}

/** Summary numbers for a set of scores. */
export function summarize(scores: TextScore[]): { pages: number; meanCer: number; editsPerPage: number; editsPer100Words: number } {
  const n = scores.length;
  if (!n) return { pages: 0, meanCer: 0, editsPerPage: 0, editsPer100Words: 0 };
  const edits = scores.reduce((s, x) => s + x.wordEdits, 0);
  const wordsTotal = scores.reduce((s, x) => s + x.targetWords, 0);
  const r = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
  return {
    pages: n,
    meanCer: r(scores.reduce((s, x) => s + x.cer, 0) / n, 4),
    editsPerPage: r(edits / n, 2),
    editsPer100Words: r(wordsTotal ? (100 * edits) / wordsTotal : 0, 2),
  };
}
