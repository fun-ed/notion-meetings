// Focused tests for eval/benchmark.mjs. Offline only: no provider, no LLM, no server-side APIs.
// Run: mise exec -- node --test eval/benchmark.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  REGRESSION_TERMS, normTermMatch, loadTerms, syntheticCase, validateRealCase, loadManifest,
  scoreAsr, staticCategories, staticClaims, validationReport, aggregate, percentile, run,
} from './benchmark.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);

test('the three user-named regression terms exist in eval/terms.txt and in the reference lines', () => {
  assert.deepEqual(REGRESSION_TERMS, ['node group', 'Argo Rollouts', 'state lock']);
  const terms = loadTerms();
  const lines = fs.readFileSync(path.join(HERE, 'lines.tsv'), 'utf8');
  for (const t of REGRESSION_TERMS) {
    assert.ok(terms.includes(t), `${t} must be in eval/terms.txt`);
    assert.ok(lines.includes(t), `${t} must appear in eval/lines.tsv reference text`);
  }
  // existing aggregate threshold terms are untouched: still all 45 present in the references
  assert.equal(terms.length, 45);
  for (const t of terms) assert.ok(lines.includes(t), `${t} covered by reference lines`);
});

test('term matching tolerates Simplified output and case', () => {
  assert.ok(normTermMatch('這個 node group 要改', 'node group'));
  assert.ok(normTermMatch('Node Group 調整', 'node group'));
  assert.ok(normTermMatch('調到百分之七十', '調到'));
  assert.ok(!normTermMatch('降到百分之七十', '調到'));
});

function fakeSet(dir) {
  fs.writeFileSync(path.join(dir, 'lines.tsv'), 'A\t第一句 node group\nB\t第二句 Argo Rollouts 與 state lock\n');
  for (const [i, dur] of [[1, 3.6], [2, 4.6]]) {
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', String(dur), path.join(dir, `l${i}.wav`)]);
  }
}

test('syntheticCase builds speaker/timed reference segments from lines.tsv and wav durations', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-set-'));
  fakeSet(dir);
  const tc = await syntheticCase(dir, 'meeting.mp3', 1.0);
  assert.equal(tc.segments.length, 2);
  assert.equal(tc.segments[0].speaker, 'A');
  assert.equal(tc.segments[0].start, 0);
  // speech ends 0.6s before the padded line end (make-testset.sh apad)
  assert.ok(Math.abs(tc.segments[0].end - 3.0) < 0.05, `end ${tc.segments[0].end}`);
  assert.ok(Math.abs(tc.segments[1].start - 3.6) < 0.05, `start ${tc.segments[1].start}`);
  assert.ok(tc.referenceText.includes('node group'));
  const fast = await syntheticCase(dir, 'meeting-hard.mp3', 1.15);
  assert.ok(fast.segments[1].start < tc.segments[1].start, 'tempo shifts lines earlier');
});

function validReal(tmp) {
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1900', path.join(tmp, 'long.mp3')]);
  return {
    id: 'case-1', audio: 'long.mp3', coverage: ['mixed-language', 'overlap', 'accent-variation', 'noise'],
    approval: 'V1E-1234 批准紀錄',
    authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: false },
    reference: { segments: [{ start: 0, end: 10, speaker: '甲', text: '內容' }] },
  };
}

test('validateRealCase enforces duration, coverage, reference, azure pinning and explicit approval', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-real-'));
  const good = await validateRealCase(validReal(tmp), tmp);
  assert.deepEqual(good.issues, []);
  assert.equal(good.case.kind, 'real');

  const no = (mutate, part) => validateRealCase((({ ...validReal(tmp), ...mutate() })), tmp)
    .then(r => assert.ok(r.issues.some(i => i.includes(part)), `${part}: ${r.issues}`));
  await no(() => ({ approval: '' }), 'approval');
  await no(() => ({ approval: '有人說可以' }), 'approval'); // no ticket/link/批准 wording
  await no(() => ({ authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: true } }), 'fallback');
  await no(() => ({ authorizedProvider: { zdr: false, only: ['azure'], allow_fallbacks: false } }), 'zdr');
  await no(() => ({ authorizedProvider: { zdr: true, allow_fallbacks: false } }), 'only');
  await no(() => ({ coverage: ['mixed-language'] }), 'coverage');
  await no(() => ({ reference: { segments: [{ start: 0, end: 5, speaker: '', text: 'x' }] } }), '講者');
  await no(() => ({ reference: { segments: [{ start: 9, end: 5, speaker: '甲', text: 'x' }] } }), '時間');

  // short audio rejected
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '30', path.join(tmp, 'short.mp3')]);
  const short = await validateRealCase({ ...validReal(tmp), audio: 'short.mp3' }, tmp);
  assert.ok(short.issues.some(i => i.includes('30–120')), short.issues.join());

  // symlink escape rejected
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-outside-'));
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1900', path.join(outside, 'out.mp3')]);
  fs.symlinkSync(path.join(outside, 'out.mp3'), path.join(tmp, 'link.mp3'));
  const escaped = await validateRealCase({ ...validReal(tmp), audio: 'link.mp3' }, tmp);
  assert.ok(escaped.issues.some(i => i.includes('symlink')), escaped.issues.join());

  // manifest loader reports per-case issues without reading audio content
  fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify({ cases: [validReal(tmp)] }));
  const loaded = await loadManifest(path.join(tmp, 'manifest.json'));
  assert.equal(loaded.length, 1);
  assert.deepEqual(loaded[0].issues, []);
});

test('scoreAsr asserts regression terms individually on raw output', () => {
  const tc = { referenceText: 'node group 與 Argo Rollouts 還有 state lock 都出現在參考' };
  const hit = scoreAsr(tc, { segments: [{ text: 'node group 用 Argo Rollouts，state lock 走 DynamoDB' }] }, loadTerms());
  assert.equal(hit.regressionOk, true);
  assert.equal(hit.regression.length, 3);
  assert.equal(hit.simplifiedChars, 0);
  const miss = scoreAsr(tc, { segments: [{ text: 'node group 用別的工具，state 放在 S3' }] }, loadTerms());
  assert.equal(miss.regressionOk, false);
  assert.deepEqual(miss.missingRegression, ['Argo Rollouts', 'state lock']);
  const simp = scoreAsr(tc, { segments: [{ text: '这从飙们顺调' }] }, loadTerms());
  assert.ok(simp.simplifiedChars >= 5, 'raw Simplified output is visible without OpenCC correction');
});

test('staticCategories checks required headings and citation coverage/range', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures', 'summary-cases.json'), 'utf8'));
  const t = fx.transcripts['sre-review'];
  const ok = staticCategories(fx.cases[0].summary, t);
  assert.equal(ok.headings.ok, true);
  assert.equal(ok.citations.ok, true);
  const grouped = staticCategories('## 重點\n- 已確認 [1、2]\n## 決策\n- 無', t);
  assert.equal(grouped.citations.ok, true);
  assert.equal(grouped.citations.lines, 1);
  const bad = staticCategories('## 摘要\n\nx\n\n## 重點\n\n- 沒有引用\n- 超過範圍 [99]', t);
  assert.equal(bad.headings.ok, false);
  assert.equal(bad.citations.ok, false);
  assert.equal(bad.citations.uncited, 1);
  assert.equal(bad.citations.outOfRange, 1);
});

test('staticClaims verify required and forbidden substrings', () => {
  const claims = staticClaims('latency 到八百毫秒', [{ id: 'x', required: ['八百毫秒'], forbidden: ['三百'] }]);
  assert.equal(claims[0].ok, true);
  const bad = staticClaims('latency 到三百毫秒', [{ id: 'x', required: ['八百毫秒'], forbidden: ['三百'] }]);
  assert.equal(bad[0].ok, false);
  assert.deepEqual(bad[0].requiredMissing, ['八百毫秒']);
  assert.deepEqual(bad[0].forbiddenPresent, ['三百']);
});

test('validationReport implements the validateFaithfulness contract including unavailable', () => {
  assert.equal(validationReport(null).status, 'pending');
  const pass = validationReport({ status: 'pass', findings: [], claims: [{ id: 'a' }] }, { verdict: 'pass' });
  assert.equal(pass.pass, true);
  assert.equal(pass.expectationOk, true);
  const flagged = validationReport({ status: 'review', findings: [{ category: 'scope-expansion', claim: '全部的 EKS node group', citations: [2], detail: 'd' }], claims: [] }, { verdict: 'flag', flagKinds: ['scope-expansion'] });
  assert.equal(flagged.pass, false);
  assert.equal(flagged.expectationOk, true);
  const wrongKind = validationReport({ status: 'review', findings: [{ category: 'citation-missing', claim: 'x', citations: [] }], claims: [] }, { verdict: 'flag', flagKinds: ['number-mismatch'] });
  assert.equal(wrongKind.expectationOk, false);
  const unavailable = validationReport({ status: 'unavailable', reason: '無法解析', findings: [], claims: [] }, { verdict: 'pass' });
  assert.equal(unavailable.expectationOk, false, 'unavailable never silently passes');
});

test('aggregate groups cost/p50/p95/sample counts by stage and status separately', () => {
  const rows = aggregate([
    { stage: 'asr', status: 'actual', costUsd: 0.01, ms: 100 },
    { stage: 'asr', status: 'actual', costUsd: 0.03, ms: 300 },
    { stage: 'asr', status: 'actual', ms: 200, error: true },
    { stage: 'asr', status: 'mocked', ms: 5 },
    { stage: 'summary', status: 'pending' },
  ]);
  const actual = rows.find(r => r.stage === 'asr' && r.status === 'actual');
  assert.equal(actual.samples, 3);
  assert.equal(actual.errors, 1);
  assert.equal(actual.costUsd, 0.04);
  assert.equal(actual.costSamples, 2);
  assert.equal(actual.p50ms, 200);
  assert.equal(actual.p95ms, 300);
  assert.equal(rows.find(r => r.status === 'mocked').costUsd, null);
  assert.equal(rows.find(r => r.status === 'pending').samples, 1);
  assert.equal(percentile([10, 20, 30, 40], 95), 40);
  assert.equal(percentile([], 50), null);
});

test('run in pending mode validates inputs and marks every case pending without touching providers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-set-'));
  fakeSet(dir);
  fs.writeFileSync(path.join(dir, 'meeting.mp3'), '');
  fs.writeFileSync(path.join(dir, 'meeting-hard.mp3'), '');
  const report = await run({ mode: 'pending', set: dir, manifest: null, cache: null, out: null, terms: [], fixtures: path.join(HERE, 'fixtures', 'summary-cases.json'), summary: true, asr: true });
  assert.equal(report.mode, 'pending');
  assert.equal(report.asr.length, 2);
  assert.ok(report.asr.every(c => c.status === 'pending'));
  assert.equal(report.summary.length, 8, "all fixture cases run statically");
  assert.ok(report.aggregates.every(g => g.status === 'pending'));
  // static, ASR-independent grading still runs in pending mode: the faithful fixture passes static checks
  const faithful = report.summary.find(c => c.case === 'faithful');
  assert.equal(faithful.static.categories.headings.ok, true);
  assert.equal(faithful.static.claims.every(x => x.ok), true);
});

test('run in mocked mode scores cached raw ASR output and validates fixture summaries', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-set-'));
  fakeSet(dir);
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-cache-'));
  fs.writeFileSync(path.join(cache, 'meeting.json'), JSON.stringify({
    audioSeconds: 8, costUsd: 0.001,
    segments: [
      { start: 0, end: 3, speaker: 0, text: '第一句 node group' },
      { start: 3.6, end: 7.6, speaker: 1, text: '第二句 Argo Rollouts 與 state lock' },
    ],
  }));
  fs.writeFileSync(path.join(cache, 'meeting-hard.json'), JSON.stringify({
    segments: [
      { start: 0, end: 2.6, speaker: 0, text: '第一句 node group' },
      { start: 3.1, end: 6.6, speaker: 1, text: '第二句 Argo Rollouts 與 state lock' },
    ],
  }));
  const validateFaithfulness = await import('../faithfulness.js').then(m => m.validateFaithfulness, () => null);
  const prod = {
    speakerAccuracy: (await import('../server.js').catch(() => ({}))).speakerAccuracy ?? null,
    cer: (await import('../server.js').catch(() => ({}))).cer ?? null,
    validateFaithfulness,
  };
  const report = await run(
    { mode: 'mocked', set: dir, manifest: null, cache, out: null, terms: [], fixtures: path.join(HERE, 'fixtures', 'summary-cases.json'), summary: true, asr: true },
    { production: prod });
  const clean = report.asr.find(c => c.case === 'meeting');
  assert.equal(clean.status, 'mocked');
  assert.equal(clean.regressionOk, true, 'all three regression terms hit in cached raw output');
  assert.deepEqual(clean.regression.map(r => r.term), REGRESSION_TERMS);
  if (prod.speakerAccuracy) assert.equal(clean.speaker.accuracy, 100, 'matching labels score full accuracy');
  const agg = report.aggregates.find(g => g.stage === 'asr' && g.status === 'mocked');
  assert.equal(agg.samples, 2);
  assert.equal(agg.costUsd, 0.001, 'costs stay within the mocked group');
  if (validateFaithfulness) {
    const byCase = Object.fromEntries(report.summary.map(c => [c.case, c.validation]));
    assert.equal(byCase.faithful.validatorStatus, 'pass');
    assert.equal(byCase.faithful.expectationOk, true);
    for (const id of ['scope-expansion', 'number-mismatch', 'negation-reversal']) {
      assert.equal(byCase[id].validatorStatus, 'review', `${id} flagged`);
      assert.equal(byCase[id].expectationOk, true, `${id} flagged with the expected category`);
    }
  }
});
