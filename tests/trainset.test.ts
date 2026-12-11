import assert from 'node:assert/strict';
import {
  buildRecord,
  cleanTeacherAnswer,
  editDistance,
  pickTestIds,
  scoreText,
  splitRecords,
  summarize,
  teacherPrompt,
  toMlxExample,
  toPreferenceExample,
  toTrainingTarget,
  upsertRecords,
  type TrainRecord,
} from '../src/lib/trainset.ts';
import type { Page } from '../src/types.ts';

const fig = (id: number, alt: string) => ({ id, alt });

// Target text: markers back to the model's own format, layout-only lines dropped.
{
  const src = 'Intro $x$\n\n[[FIGURE 1]]\n\n[[columns]]\nLeft\n[[next]]\nRight\n[[/columns]]\n\n[[FIGURE 2]]';
  const t = toTrainingTarget(src, [fig(1, 'graph of  u(t)'), fig(2, '')]);
  assert.equal(t, 'Intro $x$\n\n[[FIGURE: graph of u(t)]]\n\nLeft\nRight\n\n[[FIGURE: figure]]');
}

// Edit distance and scores.
{
  assert.equal(editDistance('kitten', 'sitting'), 3);
  assert.equal(editDistance([], ['a']), 1);
  const s = scoreText('$u(t) = R cos$ here', '$u(t) = R\\cos$  here');
  assert.equal(s.wordEdits, 2); // "R cos$" -> "R\cos$": one word replaced, one removed
  assert.equal(s.targetWords, 4);
  assert.ok(s.cer > 0 && s.cer < 0.2);
  assert.deepEqual(scoreText('same\n\n  text', 'same\ntext'), { cer: 0, wordEdits: 0, targetWords: 2 });
  assert.equal(scoreText('', '').cer, 0);
  assert.equal(summarize([]).pages, 0);
  assert.equal(summarize([{ cer: 0.1, wordEdits: 4, targetWords: 100 }, { cer: 0.3, wordEdits: 0, targetWords: 100 }]).editsPerPage, 2);
}

// Teacher prompt carries the draft and the rules; answer clean-up keeps every marker.
{
  const p = teacherPrompt('draft text\n[[FIGURE 1]]');
  assert.ok(p.includes('draft text') && p.includes('Most important'));
  const c = cleanTeacherAnswer('<think>hmm</think>```markdown\nfixed text\n```', 'x\n[[FIGURE 1]]\n[[FIGURE 2]]');
  assert.equal(c.text, 'fixed text\n\n[[FIGURE 1]]\n\n[[FIGURE 2]]');
  assert.deepEqual(c.restoredMarkers, [1, 2]);
  assert.deepEqual(cleanTeacherAnswer('ok\n[[FIGURE 1]]', '[[FIGURE 1]]').restoredMarkers, []);
}

// Records: final beats teacher; teacher-only never overwrites verified.
const page = (source: string): Page => ({ id: 'p', label: 'L, page 1', image: new Blob([]), url: '', width: 1, height: 1, status: 'done', source, figures: [] });
{
  const r = buildRecord({ id: 'a1', image: 'images/a1.jpg', promptSet: 'everyday', student: { model: 's', page: page('a b c') }, teacher: { model: 't', page: page('a b d') }, final: page('a x d') })!;
  assert.equal(r.status, 'verified');
  assert.equal(r.target, 'a x d');
  assert.equal(r.metrics.student.wordEdits, 2);
  assert.equal(r.metrics.teacher?.wordEdits, 1);
  const t = buildRecord({ id: 'a1', image: 'i', promptSet: 'everyday', student: { model: 's', page: page('a b c') }, teacher: { model: 't', page: page('a b d') } })!;
  assert.equal(t.status, 'teacher');
  assert.equal(buildRecord({ id: 'z', image: 'i', promptSet: 'everyday', student: { model: 's', page: page('x') } }), null);
  const u = upsertRecords([r], [t]);
  assert.equal(u.kept, 1);
  assert.equal(u.records[0].status, 'verified');
  assert.equal(upsertRecords([t], [r]).updated, 1);

  // Splits: test pages never in train/valid; valid is never empty when possible.
  const many: TrainRecord[] = Array.from({ length: 30 }, (_, i) => ({ ...r, id: (i * 2654435761 >>> 0).toString(16).padStart(16, '0'), status: i % 3 ? 'verified' : 'teacher' }));
  const testIds = new Set(pickTestIds(many, 5));
  assert.equal(testIds.size, 5);
  assert.deepEqual(pickTestIds(many, 5), [...testIds]); // seeded: same every run
  const sp = splitRecords(many, testIds);
  assert.equal(sp.test.length, 5);
  assert.ok(sp.valid.length >= 1);
  assert.equal(sp.train.length + sp.valid.length, 25);
  assert.ok([...sp.train, ...sp.valid].every((x) => !testIds.has(x.id)));
  assert.ok(splitRecords(many, testIds, { verifiedOnly: true }).train.every((x) => x.status === 'verified'));

  // mlx-vlm example: system + user (image first, same prompt as the app) + assistant target.
  const ex = toMlxExample(r, '/data/a1.jpg') as { images: string[]; messages: { role: string; content: { type: string; text?: string }[] }[] };
  assert.deepEqual(ex.images, ['/data/a1.jpg']);
  assert.deepEqual(ex.messages.map((m) => m.role), ['system', 'user', 'assistant']);
  assert.equal(ex.messages[1].content[0].type, 'image');
  assert.equal(ex.messages[2].content[0].text, 'a x d');
  assert.equal(toPreferenceExample({ ...r, student: { model: 's', text: 'a x d' } }, 'p'), null);
  assert.ok(toPreferenceExample(r, 'p'));
}

console.log('Training-set tests passed.');
