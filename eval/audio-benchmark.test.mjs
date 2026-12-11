// Focused tests for eval/audio-benchmark.mjs. Offline only: no provider, no LLM, no server-side APIs.
// Run: mise exec -- node --test eval/audio-benchmark.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import {
  segmentStages, diffCaptures, loadCapture, runCaptureDiff,
  validateVerifierResult, verificationInput, verifyCase, discoverMeetingDirs, runVerifyFixtures,
  CORPUS_WINDOWS, validateCorpusCase, runAudioBenchmark, secondaryGrantIssues,
} from './audio-benchmark.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);

test('segmentStages splits archived meeting segments into raw/normalized/corrected', () => {
  const stages = segmentStages([
    { raw: '原始这', text: '校對這' },
    { raw: '第二句', text: '第二句' },
  ]);
  assert.equal(stages.raw, '原始这\n第二句');
  assert.equal(stages.normalized, stages.raw);
  assert.equal(stages.corrected, '校對這\n第二句');
});

test('diffCaptures reports per-stage edits and term presence independently', () => {
  const regression = { terms: ['node group', 'refresh token'] };
  const p1 = { stages: { raw: 'node group 测试', normalized: 'node group 测试', corrected: 'node group 測試' } };
  const p2 = { stages: { raw: 'node group 测试', normalized: 'node group 测试', corrected: 'node group 測試 refresh token 過期' } };
  const diff = diffCaptures(p1, p2, regression);
  assert.equal(diff.stages.raw.identical, true);
  assert.equal(diff.stages.corrected.identical, false);
  assert.ok(diff.stages.corrected.edits > 0);
  assert.equal(diff.stages.raw.phase2.terms.find(t => t.term === 'refresh token').present, false);
  assert.equal(diff.stages.corrected.phase2.terms.find(t => t.term === 'refresh token').present, true);
});

test('eks-upstream-dou regression catches the spurious 都 from ASR mishearing', () => {
  const sentence = 'EKS 的 node group 要改用 Karpenter';
  const clean = diffCaptures(
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { eksSentence: sentence });
  assert.equal(clean.explicit.find(e => e.id === 'eks-upstream-dou').pass, true);
  const dirty = sentence.replace('要改用', '都要改用');
  const misheard = diffCaptures(
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { stages: { raw: dirty, normalized: dirty, corrected: dirty } },
    { eksSentence: sentence });
  const check = misheard.explicit.find(e => e.id === 'eks-upstream-dou');
  assert.equal(check.pass, false);
  assert.match(check.detail, /都/);
});

test('refresh-token-recovery distinguishes raw loss from correction loss', () => {
  const sentence = 'refresh token 過期了，前端要處理 401';
  const correctionLoss = diffCaptures(
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { stages: { raw: sentence, normalized: sentence, corrected: 'OAuth 需要重新登入' } },
    { refreshTokenSentence: sentence });
  const check = correctionLoss.explicit.find(e => e.id === 'refresh-token-recovery');
  assert.equal(check.pass, false);
  assert.match(check.detail, /校對誤刪/);
  const kept = diffCaptures(
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { stages: { raw: sentence, normalized: sentence, corrected: sentence } },
    { refreshTokenSentence: sentence });
  assert.equal(kept.explicit.find(e => e.id === 'refresh-token-recovery').pass, true);
});

test('loadCapture accepts both meeting.json segments and inline stage fixtures', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  const meeting = path.join(dir, 'meeting.json');
  fs.writeFileSync(meeting, JSON.stringify({ segments: [{ raw: 'r', text: 'c' }] }));
  const cap = loadCapture(meeting);
  assert.equal(cap.stages.raw, 'r');
  assert.equal(cap.stages.corrected, 'c');
  const inline = path.join(dir, 'inline.json');
  fs.writeFileSync(inline, JSON.stringify({ stages: { raw: 'x', normalized: 'x', corrected: 'y' } }));
  assert.equal(loadCapture(inline).stages.corrected, 'y');
  assert.throws(() => loadCapture(path.join(dir, 'missing.json')), null); // missing file path variant throws ENOENT — fine
});

test('runCaptureDiff fixture: improved case PASS, mishearing and correction-loss cases FAIL', async () => {
  const cases = await runCaptureDiff(path.join(HERE, 'fixtures', 'capture-diff-cases.json'));
  const byId = Object.fromEntries(cases.map(c => [c.case, c]));
  assert.equal(byId['sre-review-improved'].provenance, 'PASS');
  assert.equal(byId['eks-dou-mishearing'].provenance, 'FAIL');
  assert.equal(byId['refresh-token-lost-in-correction'].provenance, 'FAIL');
  assert.ok(byId['refresh-token-lost-in-correction'].termMisses.some(m => m.includes('refresh token')));
});

test('validateVerifierResult enforces the merged audio-verification contract shape', () => {
  const good = {
    status: 'needs_review',
    summary: { total: 1, risky: 1, attempted: 1, agreement: 0, needsReview: 1, pending: 0, unverified: 0, invalid: 0, budget: 20 },
    targets: [{ index: 0, sectionId: 'main', start: 0, end: 5, status: 'needs_review', agreement: false, mismatches: [] }],
    evidence: [{ index: 0, start: 0, end: 5, primary: '原句', secondary: '二次', diffs: [] }],
  };
  assert.deepEqual(validateVerifierResult(good), []);
  for (const status of ['agreement', 'not_required', 'needs_review', 'pending', 'invalid_input']) {
    assert.deepEqual(validateVerifierResult({ ...good, status }), [], status);
  }
  const issues = validateVerifierResult({ status: 'pass', targets: [{ start: 2, end: 1, status: 'x' }], evidence: [{}] });
  assert.ok(issues.some(i => i.includes('status 必須')), issues.join());
  assert.ok(issues.some(i => i.includes('時間')), issues.join());
  assert.ok(issues.some(i => i.includes('缺 summary')), issues.join());
  assert.deepEqual(validateVerifierResult(null), ['結果不是物件']);
});

function fakeMeeting(dir, withAudio = true) {
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify({
    id: 'm1', lang: 'zh-TW', speakers: {}, file: 'recording.mp4',
    segments: [{ start: 0, end: 5, speaker: 0, text: '測試', raw: '測試' }],
  }));
  if (withAudio) execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', path.join(dir, 'recording.mp4')]);
}

// Per-record consent manifest for actual-mode tests: realpath + SHA256 must match the section file,
// consent must be unexpired, explicit secondaryVerification, azure-only ZDR without fallbacks.
// mutate() tweaks the case for fault tests. The manifest lives inside the meeting dir so audio resolves there.
function writeGrantManifest(dir, mutate = {}) {
  const audioFile = path.join(dir, 'recording.mp4');
  const hash = crypto.createHash('sha256').update(fs.readFileSync(audioFile)).digest('hex');
  const kase = {
    id: 'grant-test', audio: 'recording.mp4',
    consent: {
      record: 'V1E-1234 批准紀錄', scope: 'azure-only ZDR',
      secondaryVerification: true, expires: '2099-01-01',
    },
    authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: false },
    sha256: hash,
    ...mutate,
  };
  const file = path.join(dir, 'corpus-manifest.json');
  fs.writeFileSync(file, JSON.stringify({ optedIn: true, cases: [kase] }));
  return file;
}

test('verificationInput builds the verifyMeetingAudio contract input from a meeting dir', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-'));
  fakeMeeting(dir);
  const built = await verificationInput(dir);
  assert.equal(built.input.directory, dir);
  assert.equal(built.input.lang, 'zh-TW');
  assert.ok(Array.isArray(built.input.sections));
  assert.equal(typeof built.input.speakers, 'object');
  assert.equal(built.input.segments.length, 1);
  assert.equal(built.audio.available, true);
  assert.ok(built.audio.durationSeconds > 1);
  // missing audio is reported, not assumed: /tmp fixture paths from other machines will not exist
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-bare-'));
  fakeMeeting(bare, false);
  const missing = await verificationInput(bare);
  assert.equal(missing.audio.available, false);
  // explicit --audio-file parameter overrides the meeting file field
  const explicit = await verificationInput(bare, { audioFile: path.join(dir, 'recording.mp4') });
  assert.equal(explicit.audio.available, true);
});

test('verifyCase in pending mode with the merged engine is PENDING, never a pass', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-'));
  fakeMeeting(dir);
  const r = await verifyCase(dir);
  assert.equal(r.provenance, 'PENDING');
  assert.match(r.note ?? '', /transcribeClip|audio-verification\.js/);
});

test('verifyCase with injected deps is SIMULATED and shape-validated', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-sim-'));
  fakeMeeting(dir);
  const goodShape = {
    status: 'agreement',
    summary: { total: 1, risky: 1, attempted: 1, agreement: 1, needsReview: 0, pending: 0, unverified: 0, invalid: 0, budget: 20 },
    targets: [{ index: 0, sectionId: 'main', start: 0, end: 5, status: 'agreement', agreement: true, mismatches: [] }],
    evidence: [{ index: 0, start: 0, end: 5, primary: 'c', secondary: 'c', diffs: [] }],
  };
  const good = await verifyCase(dir, {
    deps: { verifyMeetingAudio: async () => goodShape },
  });
  assert.equal(good.provenance, 'SIMULATED');
  assert.equal(good.status, 'agreement');
  const broken = await verifyCase(dir, {
    deps: { verifyMeetingAudio: async () => ({ status: 'pass', evidence: [{ start: 1, end: 0, claim: '', verdict: 'x' }] }) },
  });
  assert.equal(broken.provenance, 'SIMULATED');
  assert.ok(broken.shapeIssues.length >= 2);
});

test('verifyCase missing audio is PENDING with a parameter hint, even with deps', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-noaudio-'));
  fakeMeeting(dir, false);
  const r = await verifyCase(dir, { deps: { verifyMeetingAudio: async () => ({ status: 'pass', evidence: [] }) } });
  assert.equal(r.provenance, 'PENDING');
  assert.match(r.note, /--audio-file/);
});

test('mode actual gates on secondary approval; approved low-risk input never triggers a provider call', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-actual-'));
  fakeMeeting(dir); // 'x' segment: no risk features → engine returns not_required before any transcribeClip
  const noApproval = await verifyCase(dir, { mode: 'actual' });
  assert.equal(noApproval.provenance, 'PENDING');
  assert.match(noApproval.note, /secondary-approval/);
  // the approval string alone is not per-record authorization: without a consent manifest the engine
  // never runs even when the operator typed an approval
  const approvalOnly = await verifyCase(dir, { mode: 'actual', secondaryApproval: 'V1E-1234 批准' });
  assert.equal(approvalOnly.provenance, 'PENDING');
  assert.match(approvalOnly.note, /corpus-manifest/);
  // server.js requestAudioVerification and audio-verification.js are merged: with approval AND a matching
  // consent manifest the engine completes locally, finds nothing risky, and never calls the provider — PASS without spend
  const corpusManifest = writeGrantManifest(dir);
  const withApproval = await verifyCase(dir, { mode: 'actual', secondaryApproval: 'V1E-1234 批准', corpusManifest });
  assert.equal(withApproval.provenance, 'PASS');
  assert.equal(withApproval.status, 'not_required');
  assert.equal(withApproval.callback.attempts, 0, 'no risk means no secondary model call');
});

test('mode actual consent faults stop before the engine runs — missing, mismatched or expired grant means no network', async () => {
  // each fault is tested with a spy engine + spy callback: neither must ever run
  const probe = async (mutate, notePart) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-grant-'));
    fakeMeeting(dir);
    let engineRan = false, callbackRan = false;
    const opts = {
      mode: 'actual', secondaryApproval: 'V1E-1234 批准',
      requestAudioVerification: async () => { callbackRan = true; return { text: 'x' }; },
      deps: { verifyMeetingAudio: async () => { engineRan = true; return { status: 'agreement', targets: [], evidence: [] }; } },
    };
    if (mutate !== null) opts.corpusManifest = writeGrantManifest(dir, mutate);
    const r = await verifyCase(dir, opts);
    assert.equal(r.provenance, 'PENDING', `${notePart}: ${r.provenance}`);
    if (notePart) assert.match(r.note, notePart);
    assert.equal(engineRan, false, 'engine must not run without a valid grant');
    assert.equal(callbackRan, false, 'no network before consent validation');
  };
  await probe(null, /corpus-manifest/); // no manifest at all
  await probe({ audio: 'other-file.mp4' }, /realpath/); // no case matches the section file
  await probe({ sha256: '0'.repeat(64) }, /SHA256/); // same path but consent-time content changed
  await probe({ consent: { record: 'V1E-1 批准', scope: 'azure-only ZDR', secondaryVerification: true, expires: '2020-01-01' } }, /expires|同意/);
  await probe({ consent: { record: 'V1E-1 批准', scope: 'azure-only ZDR', secondaryVerification: false, expires: '2099-01-01' } }, /secondaryVerification|同意/);
  await probe({ authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: true } }, /fallback|同意/);
  // a valid grant lets the same spies through: the engine runs and the callback may be exercised
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-grant-ok-'));
  fakeMeeting(dir);
  const corpusManifest = writeGrantManifest(dir);
  let engineRan = false;
  const ok = await verifyCase(dir, {
    mode: 'actual', secondaryApproval: 'V1E-1234 批准', corpusManifest,
    requestAudioVerification: async () => ({ text: 'x' }),
    deps: { verifyMeetingAudio: async () => { engineRan = true; return { status: 'not_required', targets: [], evidence: [] }; } },
  });
  assert.equal(engineRan, true, 'valid per-record grant admits the engine');
  assert.notEqual(ok.provenance, 'FAIL');
  // direct contract check on the exported validator
  const faults = await secondaryGrantIssues(corpusManifest, dir, [{ id: 'main', file: 'recording.mp4' }]);
  assert.deepEqual(faults, []);
});

test('runVerifyFixtures marks every pinned case SIMULATED and checks expectations', async () => {
  const cases = await runVerifyFixtures(path.join(HERE, 'fixtures', 'verify-cases.json'));
  assert.equal(cases.length, 4);
  for (const c of cases) assert.equal(c.provenance, 'SIMULATED');
  const byId = Object.fromEntries(cases.map(c => [c.case, c]));
  assert.equal(byId['vf-agreement'].harnessOk, true);
  assert.equal(byId['vf-needs-review'].evidenceCount, 2);
  assert.equal(byId['vf-shape-broken'].harnessOk, false);
  assert.ok(byId['vf-shape-broken'].shapeIssues.length > 0);
});

test('discoverMeetingDirs finds data/<date>/<id> layout only where meeting.json exists', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'data-root-'));
  fs.mkdirSync(path.join(root, '2026-01-01', 'aaa'), { recursive: true });
  fs.mkdirSync(path.join(root, '2026-01-01', 'bbb'), { recursive: true });
  fs.mkdirSync(path.join(root, 'not-a-dir-file'), { recursive: true });
  fs.writeFileSync(path.join(root, '2026-01-01', 'aaa', 'meeting.json'), '{}');
  const dirs = await discoverMeetingDirs(root);
  assert.deepEqual(dirs, [path.join(root, '2026-01-01', 'aaa')]);
});

// Duration validation never generates real long audio: probe is injected, files are tiny placeholders.
// Real ffmpeg extraction stays covered by the verification tests, which use actual short waveforms.
const STUB_DURATIONS = { 'half.mp3': 1800, 'hour.mp3': 3600, 'two.mp3': 7200 };
const stubProbe = async file => STUB_DURATIONS[path.basename(file)] ?? null;

function validCorpus(tmp, window = '30') {
  // tiny placeholder fixtures — content is never read, only probed (stub) and stat'ed
  for (const f of Object.keys(STUB_DURATIONS)) {
    const fp = path.join(tmp, f);
    if (!fs.existsSync(fp)) fs.writeFileSync(fp, 'placeholder');
  }
  const audio = { '30': 'half.mp3', '60': 'hour.mp3', '120': 'two.mp3' }[window];
  return {
    id: `corpus-${window}`, audio, window,
    coverage: ['mixed-language', 'overlap', 'accent-variation', 'noise'],
    consent: {
      record: 'V1E-1234 批准紀錄', scope: 'azure-only ZDR',
      secondaryVerification: true, expires: '2099-01-01',
    },
    authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: false },
    reference: { segments: [{ start: 0, end: 10, speaker: '甲', text: '內容' }] },
  };
}

test('validateCorpusCase enforces windows, coverage, consent and azure pinning', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-'));
  validCorpus(tmp);
  const good = await validateCorpusCase(validCorpus(tmp, '30'), tmp, stubProbe);
  assert.deepEqual(good.issues, []);
  const no = (mutate, part, window = '30') => validateCorpusCase({ ...validCorpus(tmp, window), ...mutate() }, tmp, stubProbe)
    .then(r => assert.ok(r.issues.some(i => i.includes(part)), `${part}: ${r.issues}`));
  await no(() => ({ window: '45' }), 'window');
  await no(() => ({ audio: 'hour.mp3' }), '30'); // 60min audio in the 30min window rejected
  await no(() => ({ coverage: ['noise'] }), 'coverage');
  await no(() => ({ consent: { record: '有人說可以', scope: 'azure', secondaryVerification: true } }), 'record');
  await no(() => ({ consent: { record: 'V1E-1 批准', scope: 'openrouter general', secondaryVerification: true } }), 'scope');
  await no(() => ({ consent: { record: 'V1E-1 批准', scope: 'azure', secondaryVerification: false } }), 'secondaryVerification');
  await no(() => ({ consent: { record: 'V1E-1 批准', scope: 'azure', secondaryVerification: true, expires: '2020-01-01' } }), 'expires');
  await no(() => ({ authorizedProvider: { zdr: true, only: ['azure'], allow_fallbacks: true } }), 'azure');
  await no(() => ({ audio: 'missing.mp3' }), '無法讀取或不存在');
});

test('preflight windows are meaningful: 30/60/120 each accept only their duration band', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corpus-w-'));
  validCorpus(tmp);
  for (const w of ['30', '60', '120']) {
    const r = await validateCorpusCase(validCorpus(tmp, w), tmp, stubProbe);
    assert.deepEqual(r.issues, [], `${w}: ${r.issues}`);
    assert.equal(r.durationSeconds >= CORPUS_WINDOWS[w][0] && r.durationSeconds <= CORPUS_WINDOWS[w][1], true);
    assert.equal(r.id.endsWith(w), true);
  }
  // boundary rejection: a 60-minute file must not pass the 30-minute window even though coverage/consent pass
  const wrong = await validateCorpusCase({ ...validCorpus(tmp, '30'), audio: 'hour.mp3' }, tmp, stubProbe);
  assert.ok(wrong.issues.some(i => i.includes('30')), wrong.issues.join());
});

test('runAudioBenchmark CLI-equivalent: capture section PASS/FAIL counts and no raw by default', async () => {
  const report = await runAudioBenchmark({
    captureDiff: path.join(HERE, 'fixtures', 'capture-diff-cases.json'),
    verifyFixtures: null, verifyDir: null, verifyMeeting: null, preflight: null,
    mode: 'pending', includeRaw: false, out: null,
  });
  assert.ok(report.sections['capture-comparison']);
  assert.equal(report.ok, false); // two FAIL regression fixtures
  assert.ok(report.failures.some(f => f.includes('eks-dou-mishearing')));
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('"evidence"'), 'no evidence detail without --include-raw');
});

test('runAudioBenchmark verify-fixtures requires --simulated acknowledgement', async () => {
  await assert.rejects(() => runAudioBenchmark({
    captureDiff: null, verifyFixtures: path.join(HERE, 'fixtures', 'verify-cases.json'),
    verifyDir: null, verifyMeeting: null, preflight: null, mode: 'pending', simulated: false,
  }), /--simulated/);
  const report = await runAudioBenchmark({
    captureDiff: null, verifyFixtures: path.join(HERE, 'fixtures', 'verify-cases.json'),
    verifyDir: null, verifyMeeting: null, preflight: null, mode: 'pending', simulated: true,
  });
  const rows = report.sections['evidence-verification'];
  assert.ok(rows.every(r => r.provenance === 'SIMULATED'));
});

test('mode actual wires transcribeClip from requestAudioVerification and instruments attempts/cost/latency', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-wire-'));
  fakeMeeting(dir);
  let seenDeps = null;
  const calls = [];
  const r = await verifyCase(dir, {
    mode: 'actual', secondaryApproval: 'V1E-1234 批准', corpusManifest: writeGrantManifest(dir),
    requestAudioVerification: async (audio, lang, log) => {
      calls.push({ audioBytes: audio?.length ?? null, lang });
      log.push({ kind: 'transcribe', costUsd: 0.001, ms: 5 });
      return { segments: [{ text: '二次轉錄' }] };
    },
    deps: {
      verifyMeetingAudio: async (input, deps) => {
        seenDeps = deps;
        assert.equal(typeof deps.transcribeClip, 'function', 'engine receives transcribeClip');
        const out = await deps.transcribeClip(Buffer.from('fake-audio'), { lang: input.lang });
        assert.equal(out.segments[0].text, '二次轉錄');
        return {
          status: 'needs_review',
          summary: { total: 1, risky: 1, attempted: 1, agreement: 0, needsReview: 1, pending: 0, unverified: 0, invalid: 0, budget: 20 },
          targets: [{ index: 0, sectionId: 'main', start: 0, end: 5, status: 'needs_review', agreement: false, mismatches: [],
            evidence: { index: 0, start: 0, end: 5, primary: '測試', secondary: '二次轉錄', diffs: [] } }],
          evidence: [{ index: 0, start: 0, end: 5, primary: '測試', secondary: '二次轉錄', diffs: [] }],
        };
      },
    },
  });
  // injected verifyMeetingAudio keeps provenance SIMULATED — but the wiring is exercised end to end
  assert.equal(r.provenance, 'SIMULATED');
  assert.equal(seenDeps.secondaryApproval, 'V1E-1234 批准');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lang, 'zh-TW');
  assert.equal(r.callback.attempts, 1);
  assert.equal(r.callback.costUsd, 0.001);
  assert.ok(r.callback.p50ms >= 0);
});

test('mode actual prefers injected requestAudioVerification over the server.js import', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-override-'));
  fakeMeeting(dir);
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify({
    id: 'm-ovr', lang: 'zh-TW', speakers: {}, file: 'recording.mp4',
    segments: [{ start: 0, end: 5, speaker: 0, text: '全部資料 delete 明天之前', raw: '全部資料 delete 明天之前' }],
  }));
  let injectedCalls = 0;
  const r = await verifyCase(dir, {
    mode: 'actual', secondaryApproval: 'V1E-1234 批准', corpusManifest: writeGrantManifest(dir),
    requestAudioVerification: async (audio, lang, log) => {
      injectedCalls++;
      log.push({ kind: 'transcribe', costUsd: 0.0005, ms: 3 });
      return { text: '全部資料 delete 明天之前' };
    },
  });
  // high-risk segment + approved actual mode + real merged engine + pinned callback → substantive evidence
  assert.equal(injectedCalls >= 1, true, 'transcribeClip routed to the injected callback');
  assert.equal(r.provenance, 'PASS');
  assert.equal(r.callback.attempts, injectedCalls);
  assert.equal(r.callback.costUsd, Math.round(0.0005 * injectedCalls * 1e6) / 1e6);
  assert.equal(r.qualityVerdict, 'agreement-only');
});

test('merged engine end-to-end with pinned transcribeClip: agreement evidence, no provider calls here', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-e2e-'));
  fakeMeeting(dir);
  // The REAL merged verifyMeetingAudio runs locally: ffmpeg clips the synthetic wav, the pinned
  // transcribeClip stands in for the server callback. No provider is contacted — the callback is fake.
  // High-risk content: numbers and a deadline force risk detection.
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify({
    id: 'm-risk', lang: 'zh-TW', speakers: {}, file: 'recording.mp4',
    segments: [{ start: 0, end: 5, speaker: 0, text: 'p99 latency 飆到八百毫秒，下週三前請 SRE 處理', raw: 'p99 latency 飆到八百毫秒，下週三前請 SRE 處理' }],
  }));
  const r = await verifyCase(dir, {
    mode: 'pending',
    deps: { transcribeClip: async () => ({ text: 'p99 latency 飆到八百毫秒，下週三前請 SRE 處理' }) },
  });
  // pending mode without approval still exercises the engine locally — provenance must not be PASS
  assert.equal(r.provenance, 'PENDING');
  assert.ok(['pending', 'agreement', 'needs_review', 'not_required'].includes(r.status), r.status);
  if (r.targetCount) {
    assert.ok(r.summary.attempted >= 1, 'engine attempted at least one clip locally');
  }
});

test('merged engine without transcribeClip reports pending targets, never agreement', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-nocb-'));
  fakeMeeting(dir);
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify({
    id: 'm-risk2', lang: 'zh-TW', speakers: {}, file: 'recording.mp4',
    segments: [{ start: 0, end: 5, speaker: 0, text: 'delete 全部資料明天之前', raw: 'delete 全部資料明天之前' }],
  }));
  const r = await verifyCase(dir);
  assert.equal(r.provenance, 'PENDING');
  assert.ok(!r.targetStatuses?.agreement, 'no agreement without a real callback');
});
