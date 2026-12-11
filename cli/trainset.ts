import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '../src/types.ts';
import * as genai from '../src/lib/genai.ts';
import { asBuiltinId, type BuiltinPromptId } from '../src/lib/prompts.ts';
import { projectFromJson, projectToJson, type Session } from '../src/lib/storage.ts';
import {
  TEACHER_SYSTEM,
  buildRecord,
  cleanTeacherAnswer,
  parseJsonl,
  pickTestIds,
  scoreText,
  splitRecords,
  summarize,
  teacherPrompt,
  toJsonl,
  toMlxExample,
  toPreferenceExample,
  toTrainingTarget,
  upsertRecords,
  type TextScore,
  type TrainRecord,
} from '../src/lib/trainset.ts';
import { nodeRaster } from './nodeRaster.ts';

/**
 * Ink2Web training-set tools (3.6): `npm run trainset -- <command> ...`
 *
 *   teach        student.ink2web.json --model <GenAI model>   -> student.teacher.ink2web.json
 *   collect      student.ink2web.json [--teacher f] [--final f] -> trainset/records.jsonl
 *   freeze-test  --count 12 | --from pages.ink2web.json       -> trainset/test-ids.txt (once)
 *   export-mlx   [--detail 1024] [--verified-only] [--pairs]   -> trainset/mlx/{train,valid,test}.jsonl
 *   score        converted.ink2web.json [--name label]         -> scores on the frozen test pages
 *   stats                                                      -> what's in the data set
 */

const HELP = `Ink2Web training-set tools

Usage: npm run trainset -- <command> [files] [options]

Commands
  teach <student.ink2web.json> --model <name>
      Ask a GenAI Studio model to correct each page of a student draft while looking at
      the page. Writes <stem>.teacher.ink2web.json next to it: open that in Ink2Web Lite,
      fix anything the teacher missed, and save it as <stem>.final.ink2web.json.
      Options: --student-model <name>  (recorded with the data; e.g. qwen3.5:2b-mlx)
               --detail <px>           image size sent to the teacher (default 1792)
               --pages 1,3-5           only these pages

  collect <student.ink2web.json> [--teacher <file>] [--final <file>]
      Add the pages to the data set. Teacher and final files are found automatically
      when they sit next to the student file with the names above. Pages from a final
      file are marked "verified"; otherwise "teacher".
      Options: --student-model <name>, --teacher-model <name>

  freeze-test --count <n> | --from <pages.ink2web.json>
      Choose the test pages once (never trained on). Refuses to change an existing
      test set unless you add --force.

  export-mlx [--detail <px>] [--verified-only] [--pairs] [--out <dir>]
      Write train/valid/test JSONL in mlx-vlm's chat format, with images resized
      the way the app sends them (default 1024 px long side, contrast on).
      --pairs also writes preference pairs (target vs student draft) for DPO/ORPO.

  score <converted.ink2web.json> [--name <label>]
      Score a model's conversion of the test pages against their targets. Run
      "npm run convert" on the test PDF with the model you want to measure first.
      Results are added to trainset/scores.jsonl.

  stats
      Summary of the data set and the score history.

Common options
  --set <dir>      data-set folder (default ./trainset)
  --prompt <id>    everyday (default) or large: the transcription prompt the targets are for
  --genai-url <u>  GenAI Studio address (default https://genai.rcac.purdue.edu)`;

/* ------------------------------------------------------------------------------ */

interface Args {
  cmd: string;
  files: string[];
  flags: Map<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const [cmd = '', ...rest] = argv.filter((a) => a !== '--');
  const files: string[] = [];
  const flags = new Map<string, string | true>();
  const boolean = new Set(['--verified-only', '--pairs', '--force', '--help', '-h']);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('-')) {
      if (boolean.has(a)) flags.set(a, true);
      else {
        if (i + 1 >= rest.length) throw new Error(`Missing value after ${a}`);
        flags.set(a, rest[++i]);
      }
    } else files.push(a);
  }
  return { cmd, files, flags };
}

const str = (a: Args, k: string, d = ''): string => {
  const v = a.flags.get(k);
  return typeof v === 'string' ? v : d;
};
const num = (a: Args, k: string, d: number): number => {
  const v = Number(str(a, k, String(d)));
  if (!Number.isFinite(v) || v <= 0) throw new Error(`${k} needs a positive number`);
  return v;
};

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function readGenAiKey(): Promise<string> {
  if (process.env.GENAI_API_KEY) return process.env.GENAI_API_KEY;
  for (const name of ['.env.local', '.env']) {
    try {
      const txt = await fs.readFile(path.join(process.cwd(), name), 'utf8');
      const m = txt.match(/^\s*GENAI_API_KEY\s*=\s*(.+?)\s*$/m);
      if (m) return m[1].replace(/^["']|["']$/g, '').trim();
    } catch {
      /* file absent */
    }
  }
  return '';
}

/** A project file with its pages as app Pages (no display URL in Node). */
async function loadProject(file: string): Promise<Omit<Session, 'pages'> & { pages: Page[] }> {
  const s = projectFromJson(await fs.readFile(file, 'utf8'));
  return { ...s, pages: s.pages.map((p) => ({ ...p, url: '' })) };
}
const stemOf = (file: string) => file.replace(/(\.(?:teacher|final))?\.ink2web\.json$|\.json$/i, '');
const sha = async (blob: Blob) => crypto.createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex').slice(0, 16);

/** "1,3-5" -> {1,3,4,5} (1-based). Empty = all. */
function pageFilter(spec: string): (n: number) => boolean {
  if (!spec) return () => true;
  const want = new Set<number>();
  for (const part of spec.split(',')) {
    const [a, b] = part.split('-').map((x) => Number(x.trim()));
    if (!Number.isInteger(a)) throw new Error(`Bad --pages value: ${spec}`);
    for (let n = a; n <= (Number.isInteger(b) ? b : a); n++) want.add(n);
  }
  return (n) => want.has(n);
}

/** Pairs each student page with the same page in another project (same image, else same position). */
async function matchPages(student: Page[], other: Page[]): Promise<(Page | undefined)[]> {
  const byHash = new Map<string, Page>();
  for (const p of other) byHash.set(await sha(p.image), p);
  return Promise.all(
    student.map(async (p, i) => byHash.get(await sha(p.image)) ?? (other[i]?.label === p.label ? other[i] : undefined)),
  );
}

interface TeachMeta {
  studentModel: string;
  teacherModel: string;
  prompt: BuiltinPromptId;
  createdAt: string;
}

/* ------------------------------------------------------------------------------ */
/* Data-set folder                                                                */
/* ------------------------------------------------------------------------------ */

class DataSet {
  readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }
  get recordsFile() {
    return path.join(this.dir, 'records.jsonl');
  }
  get testFile() {
    return path.join(this.dir, 'test-ids.txt');
  }
  get scoresFile() {
    return path.join(this.dir, 'scores.jsonl');
  }
  async records(): Promise<TrainRecord[]> {
    return (await exists(this.recordsFile)) ? parseJsonl<TrainRecord>(await fs.readFile(this.recordsFile, 'utf8')) : [];
  }
  async saveRecords(rs: TrainRecord[]) {
    await fs.mkdir(this.dir, { recursive: true });
    const tmp = `${this.recordsFile}.tmp`;
    await fs.writeFile(tmp, toJsonl(rs), 'utf8');
    await fs.rename(tmp, this.recordsFile); // never leave a half-written file
  }
  async testIds(): Promise<Set<string>> {
    if (!(await exists(this.testFile))) return new Set();
    return new Set((await fs.readFile(this.testFile, 'utf8')).split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean));
  }
}

/* ------------------------------------------------------------------------------ */
/* Commands                                                                       */
/* ------------------------------------------------------------------------------ */

async function teach(a: Args) {
  const file = a.files[0];
  const model = str(a, '--model');
  if (!file || !model) throw new Error('Usage: npm run trainset -- teach <student.ink2web.json> --model <GenAI Studio model>');
  const apiKey = await readGenAiKey();
  if (!apiKey) throw new Error('Missing GENAI_API_KEY (set it in .env.local).');
  const genaiUrl = process.env.GENAI_URL || str(a, '--genai-url', 'https://genai.rcac.purdue.edu');
  const promptSet = asBuiltinId(str(a, '--prompt', 'everyday'));
  const detail = num(a, '--detail', 1792);
  const only = pageFilter(str(a, '--pages'));

  const session = await loadProject(file);
  const stem = stemOf(file);
  const outFile = `${stem}.teacher.ink2web.json`;
  // Resume: pages already corrected in an earlier (interrupted) run are kept.
  const previous = (await exists(outFile)) ? await loadProject(outFile) : null;
  const prevMatch = previous ? await matchPages(session.pages, previous.pages) : [];

  const pages: Page[] = [...session.pages];
  let changedPages = 0;
  for (let i = 0; i < pages.length; i++) {
    const p = pages[i];
    const tag = `  [${i + 1}/${pages.length}] ${p.label}`;
    if (p.status !== 'done' || !p.source.trim()) {
      console.log(`${tag}: skipped (not converted)`);
      continue;
    }
    if (!only(i + 1)) continue;
    const prior = prevMatch[i];
    if (prior && prior.source !== p.source && !a.flags.has('--force')) {
      pages[i] = { ...p, source: prior.source };
      console.log(`${tag}: kept earlier correction (use --force to redo)`);
      continue;
    }
    process.stdout.write(`${tag}: checking…`);
    const t0 = Date.now();
    const image = await nodeRaster.modelImage(p.image, detail, true);
    const answer = await genai.chat({
      provider: 'genai',
      baseUrl: genaiUrl,
      apiKey,
      model,
      options: { temperature: 0, num_predict: 6000 },
      messages: [
        { role: 'system', content: TEACHER_SYSTEM },
        { role: 'user', content: teacherPrompt(p.source, promptSet), images: [image] },
      ],
      onWait: (s) => process.stdout.write(` (rate-limited, waiting ${s}s)`),
    });
    const { text, restoredMarkers } = cleanTeacherAnswer(answer, p.source);
    if (!text.trim()) {
      console.log(' empty answer; page left as the student wrote it');
      continue;
    }
    const s = scoreText(toTrainingTarget(p.source, p.figures), toTrainingTarget(text, p.figures));
    pages[i] = { ...p, source: text };
    if (s.wordEdits) changedPages++;
    console.log(
      ` ${s.wordEdits} word edit${s.wordEdits === 1 ? '' : 's'} (${((Date.now() - t0) / 1000).toFixed(1)}s)` +
        (restoredMarkers.length ? `; re-added figure marker(s) ${restoredMarkers.join(', ')} at the end — move them back` : ''),
    );
    // Save after every page so an interruption loses nothing.
    await fs.writeFile(outFile, await projectToJson({ ...session, title: session.title }, pages), 'utf8');
  }
  await fs.writeFile(outFile, await projectToJson({ ...session, title: session.title }, pages), 'utf8');
  const meta: TeachMeta = { studentModel: str(a, '--student-model', 'unknown'), teacherModel: model, prompt: promptSet, createdAt: new Date().toISOString() };
  await fs.writeFile(`${stem}.teach.json`, JSON.stringify(meta, null, 2), 'utf8');
  console.log(`\nWrote ${outFile} (${changedPages} page(s) changed by the teacher).`);
  console.log(`Next: open it in Ink2Web Lite, check the pages, and save as ${path.basename(stem)}.final.ink2web.json.`);
}

async function collect(a: Args, ds: DataSet) {
  const file = a.files[0];
  if (!file) throw new Error('Usage: npm run trainset -- collect <student.ink2web.json> [--teacher f] [--final f]');
  const stem = stemOf(file);
  const teacherFile = str(a, '--teacher') || ((await exists(`${stem}.teacher.ink2web.json`)) ? `${stem}.teacher.ink2web.json` : '');
  const finalFile = str(a, '--final') || ((await exists(`${stem}.final.ink2web.json`)) ? `${stem}.final.ink2web.json` : '');
  if (!teacherFile && !finalFile) throw new Error(`No teacher or final file found for ${file}. Run "teach" first, or pass --final.`);
  const meta: Partial<TeachMeta> = (await exists(`${stem}.teach.json`)) ? JSON.parse(await fs.readFile(`${stem}.teach.json`, 'utf8')) : {};
  const studentModel = str(a, '--student-model', meta.studentModel ?? 'unknown');
  const teacherModel = str(a, '--teacher-model', meta.teacherModel ?? 'unknown');
  const promptSet = asBuiltinId(str(a, '--prompt', meta.prompt ?? 'everyday'));

  const student = await loadProject(file);
  const teacherPages = teacherFile ? await matchPages(student.pages, (await loadProject(teacherFile)).pages) : [];
  const finalPages = finalFile ? await matchPages(student.pages, (await loadProject(finalFile)).pages) : [];
  await fs.mkdir(path.join(ds.dir, 'images'), { recursive: true });

  const incoming: TrainRecord[] = [];
  for (let i = 0; i < student.pages.length; i++) {
    const p = student.pages[i];
    if (p.status !== 'done') continue;
    const id = await sha(p.image);
    const image = `images/${id}.jpg`;
    const imgPath = path.join(ds.dir, image);
    if (!(await exists(imgPath))) await fs.writeFile(imgPath, Buffer.from(await nodeRaster.modelImage(p.image, 2048, false), 'base64'));
    const t = teacherPages[i];
    const f = finalPages[i];
    const r = buildRecord({
      id,
      image,
      promptSet,
      student: { model: studentModel, page: p },
      ...(t ? { teacher: { model: teacherModel, page: t } } : {}),
      ...(f && f.status === 'done' ? { final: f } : {}),
    });
    if (r) incoming.push(r);
  }
  const { records, added, updated, kept } = upsertRecords(await ds.records(), incoming);
  await ds.saveRecords(records);
  const verified = incoming.filter((r) => r.status === 'verified').length;
  console.log(`Collected ${incoming.length} page(s) from ${path.basename(file)}: ${verified} verified, ${incoming.length - verified} teacher-only.`);
  console.log(`Data set: ${added} added, ${updated} updated${kept ? `, ${kept} kept (already verified)` : ''}; ${records.length} pages in total.`);
  const test = await ds.testIds();
  const leaked = incoming.filter((r) => test.has(r.id)).length;
  if (leaked) console.log(`Note: ${leaked} of these pages are test pages; they stay out of training automatically.`);
}

async function freezeTest(a: Args, ds: DataSet) {
  if ((await exists(ds.testFile)) && !a.flags.has('--force')) {
    throw new Error(`${ds.testFile} already exists. The test set should stay fixed; add --force only if you really mean to change it.`);
  }
  let ids: string[];
  let note: string;
  const from = str(a, '--from');
  if (from) {
    ids = await Promise.all((await loadProject(from)).pages.map((p) => sha(p.image)));
    note = `pages of ${path.basename(from)}`;
  } else {
    const count = num(a, '--count', 12);
    ids = pickTestIds(await ds.records(), count);
    if (ids.length < count) console.log(`Only ${ids.length} page(s) in the data set so far.`);
    note = `${ids.length} random page(s), verified first`;
  }
  await fs.mkdir(ds.dir, { recursive: true });
  await fs.writeFile(ds.testFile, `# Frozen test set (${note}), ${new Date().toISOString()}\n# Never trained on. One page-image id per line.\n${ids.join('\n')}\n`, 'utf8');
  console.log(`Froze ${ids.length} test page(s) in ${ds.testFile}.`);
}

async function exportMlx(a: Args, ds: DataSet) {
  const detail = num(a, '--detail', 1024);
  const outDir = path.resolve(str(a, '--out', path.join(ds.dir, 'mlx')));
  const records = await ds.records();
  const testIds = await ds.testIds();
  if (!testIds.size) console.log('Warning: no frozen test set yet (run freeze-test first); everything goes to train/valid.');
  const { train, valid, test } = splitRecords(records, testIds, { verifiedOnly: a.flags.has('--verified-only') });
  await fs.mkdir(path.join(outDir, 'images'), { recursive: true });

  const imageFor = async (r: TrainRecord): Promise<string> => {
    const out = path.join(outDir, 'images', `${r.id}.jpg`);
    if (!(await exists(out))) {
      const src = await fs.readFile(path.join(ds.dir, r.image));
      const b64 = await nodeRaster.modelImage(new Blob([new Uint8Array(src)], { type: 'image/jpeg' }), detail, true);
      await fs.writeFile(out, Buffer.from(b64, 'base64'));
    }
    return out;
  };
  const write = async (name: string, rs: TrainRecord[]) => {
    const rows = [];
    for (const r of rs) rows.push(toMlxExample(r, await imageFor(r)));
    await fs.writeFile(path.join(outDir, `${name}.jsonl`), toJsonl(rows), 'utf8');
  };
  await write('train', train);
  await write('valid', valid);
  await write('test', test);
  if (a.flags.has('--pairs')) {
    const rows = [];
    for (const r of train) {
      const ex = toPreferenceExample(r, await imageFor(r));
      if (ex) rows.push(ex);
    }
    await fs.writeFile(path.join(outDir, 'pairs.jsonl'), toJsonl(rows), 'utf8');
    console.log(`  pairs.jsonl: ${rows.length} preference pair(s)`);
  }
  console.log(`Wrote ${outDir}: train ${train.length}, valid ${valid.length}, test ${test.length} (images ${detail}px).`);
}

async function score(a: Args, ds: DataSet) {
  const file = a.files[0];
  if (!file) throw new Error('Usage: npm run trainset -- score <converted.ink2web.json> [--name label]');
  const testIds = await ds.testIds();
  if (!testIds.size) throw new Error('No frozen test set yet. Run freeze-test first.');
  const byId = new Map((await ds.records()).map((r) => [r.id, r]));
  const session = await loadProject(file);
  const scores: TextScore[] = [];
  const missing: string[] = [];
  for (const p of session.pages) {
    const id = await sha(p.image);
    if (!testIds.has(id)) continue;
    const r = byId.get(id);
    if (!r) {
      missing.push(p.label);
      continue;
    }
    const s = scoreText(toTrainingTarget(p.source, p.figures), r.target);
    scores.push(s);
    console.log(`  ${p.label}: ${s.wordEdits} correction(s) / ${s.targetWords} words, CER ${(s.cer * 100).toFixed(1)}%`);
  }
  if (missing.length) console.log(`  (no target yet for: ${missing.join(', ')} — collect those pages first)`);
  if (!scores.length) throw new Error('None of these pages are in the frozen test set (page images must match exactly).');
  const sum = summarize(scores);
  const name = str(a, '--name', path.basename(stemOf(file)));
  console.log(`\n${name}: ${sum.editsPerPage} corrections/page, ${sum.editsPer100Words} per 100 words, mean CER ${(sum.meanCer * 100).toFixed(1)}% over ${sum.pages} of ${testIds.size} test page(s).`);
  await fs.appendFile(ds.scoresFile, JSON.stringify({ name, file: path.basename(file), at: new Date().toISOString(), ...sum, partial: sum.pages < testIds.size }) + '\n');
}

async function stats(ds: DataSet) {
  const records = await ds.records();
  const testIds = await ds.testIds();
  const verified = records.filter((r) => r.status === 'verified');
  console.log(`Data set ${ds.dir}: ${records.length} page(s) — ${verified.length} verified, ${records.length - verified.length} teacher-only; ${testIds.size} frozen test page(s).`);
  if (records.length) {
    const s = summarize(records.map((r) => r.metrics.student));
    console.log(`Student drafts vs targets: ${s.editsPerPage} corrections/page, mean CER ${(s.meanCer * 100).toFixed(1)}%.`);
    const tScores = verified.map((r) => r.metrics.teacher).filter((x): x is TextScore => !!x);
    if (tScores.length) {
      const t = summarize(tScores);
      console.log(`Teacher vs your checked version: ${t.editsPerPage} corrections/page over ${t.pages} page(s) (how much the teacher missed).`);
    }
  }
  if (await exists(ds.scoresFile)) {
    const rows = parseJsonl<{ name: string; at: string; editsPerPage: number; editsPer100Words: number; meanCer: number; pages: number; partial: boolean }>(
      await fs.readFile(ds.scoresFile, 'utf8'),
    );
    if (rows.length) {
      console.log('\nTest-set scores (lower is better):');
      for (const r of rows) {
        console.log(`  ${r.at.slice(0, 10)}  ${r.name.padEnd(28)} ${String(r.editsPerPage).padStart(7)} /page  ${String(r.editsPer100Words).padStart(6)} /100 words  CER ${(r.meanCer * 100).toFixed(1)}%${r.partial ? '  (partial)' : ''}`);
      }
    }
  }
}

async function main() {
  const a = parseArgs(process.argv.slice(2));
  if (!a.cmd || a.cmd === 'help' || a.flags.has('--help') || a.flags.has('-h')) {
    console.log(HELP);
    return;
  }
  const ds = new DataSet(path.resolve(str(a, '--set', 'trainset')));
  switch (a.cmd) {
    case 'teach':
      return teach(a);
    case 'collect':
      return collect(a, ds);
    case 'freeze-test':
      return freezeTest(a, ds);
    case 'export-mlx':
      return exportMlx(a, ds);
    case 'score':
      return score(a, ds);
    case 'stats':
      return stats(ds);
    default:
      throw new Error(`Unknown command "${a.cmd}". Run: npm run trainset -- help`);
  }
}

main().catch((e) => {
  console.error(`Error: ${(e as Error).message}`);
  process.exit(1);
});
