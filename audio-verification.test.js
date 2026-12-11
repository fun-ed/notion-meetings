import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  verifyMeetingAudio,
  compareVerificationFeatures,
  extractVerificationFeatures,
  AUDIO_VERIFICATION_STATUSES,
  AUDIO_VERIFICATION_RESULT_SHAPE,
} from './audio-verification.js';

const execFileAsync = promisify(execFile);
let root = null;
let tmpRoot = null;
const sections = [
  { id: 'one', file: 'one.wav' },
  { id: 'two', file: 'two.wav' },
];

// The waveform is deterministic test audio, not speech. It exercises real ffmpeg extraction;
// every independent second-ASR result in this file is injected and therefore simulated.
async function makeTone(file, frequency, seconds) {
  await execFileAsync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i',
    `sine=frequency=${frequency}:sample_rate=16000:duration=${seconds}`, '-ac', '1', file]);
}

before(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'audio-verification-fixture-'));
  tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'audio-verification-tmp-'));
  await makeTone(path.join(root, 'one.wav'), 440, 6);
  await makeTone(path.join(root, 'two.wav'), 660, 6);
});

after(async () => {
  await fsp.rm(root, { recursive: true, force: true });
  await fsp.rm(tmpRoot, { recursive: true, force: true });
});

const inputFor = (segments, extra = {}) => ({
  segments,
  sections,
  directory: root,
  lang: 'zh-TW',
  ...extra,
});

const depsFor = (textOrHandler, extra = {}) => ({
  tmpdir: tmpRoot,
  transcribeClip: typeof textOrHandler === 'function' ? textOrHandler : async () => ({
    text: textOrHandler,
    provider: 'simulated-openrouter',
    model: 'simulated-independent-asr',
    costUsd: 0,
    ms: 1,
    requestId: 'simulated-test',
  }),
  ...extra,
});

const ffmpegCalls = [];
const recordingExec = async (file, args, opts) => {
  ffmpegCalls.push({ file, args });
  return execFileAsync(file, args, opts);
};

function statuses(result) {
  return result.targets.map(t => t.status);
}

function mismatchTypes(target) {
  return target.mismatches.map(m => `${m.type}:${m.subtype}`);
}

test('audio-level regression: narrow and broad EKS transcripts require review', async () => {
  ffmpegCalls.length = 0;
  // The simulated secondary result adds a broad scope and removes the primary restriction.
  const primary = '僅限部分 EKS node group 升級';
  const result = await verifyMeetingAudio(inputFor([
    { start: 2, end: 3, speaker: 0, sectionId: 'one', text: primary, raw: primary },
  ]), depsFor('EKS node group 都升級', { exec: recordingExec }));

  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.equal(result.targets.length, 1);
  assert.equal(result.targets[0].status, 'needs_review');
  assert.ok(mismatchTypes(result.targets[0]).includes('scope:conflict'));
  assert.equal(result.targets[0].agreement, false);
  assert.equal(result.targets[0].agreementOnly, true, 'agreement metadata must never claim truth');
  assert.equal(result.provenance.transcriptModified, false);
  assert.equal(result.provenance.engineMakesNoProviderCalls, true);

  assert.equal(ffmpegCalls.length, 1, 'real ffmpeg extraction should run once');
  const args = ffmpegCalls[0].args;
  assert.equal(args[args.indexOf('-ss') + 1], '1', 'start is padded backward by one second');
  assert.equal(args[args.indexOf('-t') + 1], '3', 'duration includes one second padding on both sides');
  assert.ok(args.includes('libmp3lame'));
  assert.ok(args.some(a => /(?:^|[/\\])one\.wav$/.test(a)), 'global segment maps to its owning section original file');
  assert.equal(result.targets[0].evidence.primary, primary);
  assert.equal(result.targets[0].evidence.secondary, 'EKS node group 都升級');
  assert.equal(result.targets[0].evidence.provenance.clip.format, 'mp3');
});

test('historical MAI EKS scope insertion is flagged against the synthetic speech reference', async () => {
  await fsp.copyFile(new URL('./eval/fixtures/eks-scope.mp3', import.meta.url), path.join(root, 'eks-scope.mp3'));
  const raw = 'EKS的holder都调来用Karpenter，顺便把HPA的CPU session调到70%。';
  const reference = 'EKS 的 node group 要改用 Karpenter，順便把 HPA 的 CPU threshold 調到 70%。';
  const segments = [{ start: 0, end: 7.8, speaker: 0, sectionId: 'eks', text: raw, raw }];
  const result = await verifyMeetingAudio(inputFor(segments, { sections: [{ id: 'eks', file: 'eks-scope.mp3' }] }),
    depsFor(clip => {
      assert.ok(clip.length > 1000);
      return { text: reference };
    }));
  assert.equal(result.status, 'needs_review');
  assert.ok(result.targets[0].mismatches.some(m => m.type === 'scope'));
  assert.equal(result.targets[0].evidence.secondary, reference);
  assert.equal(segments[0].text, raw);
});

test('permanent regression companion: broad primary narrowed to 僅限 in independent simulated ASR is a conflict', async () => {
  const primary = '全部都套用';
  const comparison = compareVerificationFeatures(primary, '僅限部分套用');
  assert.equal(comparison.agreement, false);
  assert.ok(comparison.mismatches.some(m => m.type === 'scope' && m.subtype === 'conflict'));
});

test('feature extraction covers scope, negation, numbers, HTTP statuses, versions, dates, owner, deadline, destructive handling', () => {
  const f = extractVerificationFeatures('小明負責在12月25日前不要刪除 HTTP 500 的 v2.5.1 三台節點，僅限部分 EKS。');
  assert.equal(f.scope.class, 'narrow');
  assert.ok(f.scope.narrow.includes('僅限') || f.scope.narrow.includes('部分'));
  assert.equal(f.negationCount, 1);
  assert.ok(f.numbers.some(n => n.value === 3 && n.unit === '台'));
  assert.ok(f.versions.includes('2.5.1'));
  assert.ok(f.dates.includes('12月25日'));
  assert.ok(f.httpStatuses.includes('500'));
  assert.ok(f.owners.includes('小明'));
  assert.ok(f.deadlines.some(x => x.includes('12月') || x.includes('前')));
  assert.ok(f.destructive.includes('刪除'));
  assert.equal(f.destructiveNegated, true);
});

test('human numerals normalize across writing styles and numeric mismatch is detected', () => {
  const same = compareVerificationFeatures('延後三天', '延後3天');
  assert.equal(same.mismatches.some(m => m.type === 'number'), false);
  const different = compareVerificationFeatures('延後三天', '延後四天');
  assert.ok(different.mismatches.some(m => m.type === 'number' && m.subtype === 'conflict'));
});

test('negation reversal is audited in both directions', () => {
  assert.ok(compareVerificationFeatures('不要刪除節點', '要刪除節點').mismatches.some(m => m.type === 'negation'));
  assert.ok(compareVerificationFeatures('要刪除節點', '不要刪除節點').mismatches.some(m => m.type === 'negation'));
});

test('HTTP status numeric values are compared, not only HTTP token count', () => {
  const comparison = compareVerificationFeatures('HTTP 500 全部重試', 'HTTP 502 全部重試');
  assert.ok(comparison.mismatches.some(m => m.type === 'http_status'));
});

test('destructive-operation negation is compared safely without editing or executing transcript text', () => {
  const negated = compareVerificationFeatures('不要刪除所有節點', '刪除所有節點');
  assert.ok(negated.mismatches.some(m => m.type === 'destructive' || m.type === 'negation'));
  const safeAgreement = compareVerificationFeatures('不要刪除所有節點', '不要刪除所有節點');
  assert.equal(safeAgreement.agreement, true);
  assert.equal(safeAgreement.agreementOnly, true);
});

test('multi-section real clip extraction maps global segments to their original section file', async () => {
  ffmpegCalls.length = 0;
  const seen = [];
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 1.8, speaker: 0, sectionId: 'one', text: '先處理一部分', raw: '先處理一部分' },
    { start: 2, end: 2.8, speaker: 1, sectionId: 'two', text: '全部都完成', raw: '全部都完成' },
  ]), {
    tmpdir: tmpRoot,
    exec: recordingExec,
    transcribeClip: async (audio, options) => {
      seen.push(options);
      assert.ok(Buffer.isBuffer(audio));
      assert.ok(audio.length > 100, 'MP3 clip buffer is passed to callback');
      return { text: options.sectionId === 'two' ? '全部都完成' : '先處理一部分', provider: 'simulated-openrouter', model: 'simulated-independent-asr' };
    },
  });
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.AGREEMENT);
  assert.deepEqual(statuses(result), ['agreement', 'agreement']);
  assert.equal(ffmpegCalls.length, 2);
  assert.ok(ffmpegCalls[0].args.some(a => /(?:^|[/\\])one\.wav$/.test(a)));
  assert.ok(ffmpegCalls[1].args.some(a => /(?:^|[/\\])two\.wav$/.test(a)));
  assert.equal(seen[1].sectionId, 'two');
  assert.equal(seen[1].format, 'mp3');
  assert.equal(seen[1].sampleRate, 16000);
  assert.equal(seen[1].clipStart, 1);
  assert.equal(seen[1].duration, 2.8);
  assert.equal(result.targets[1].provider, 'simulated-openrouter');
  assert.equal(result.targets[1].evidence.provenance.secondary.model, 'simulated-independent-asr');
});

test('callback errors are isolated per segment and never throw away the run', async () => {
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
    { start: 3, end: 4, speaker: 0, sectionId: 'one', text: '三天完成', raw: '三天完成' },
  ]), {
    tmpdir: tmpRoot,
    transcribeClip: async (_audio, options) => {
      if (options.index === 0) throw new Error('simulated provider failure');
      return { text: '三天完成', provider: 'simulated-openrouter' };
    },
  });
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.deepEqual(statuses(result), ['needs_review', 'agreement']);
  assert.match(result.targets[0].error, /simulated provider failure/);
});

test('callback timeout is structured needs_review evidence', async () => {
  let dispatchedSignal;
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
  ]), {
    tmpdir: tmpRoot,
    timeoutMs: 20,
    transcribeClip: (_audio, { signal }) => { dispatchedSignal = signal; return new Promise(() => {}); },
  });
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.equal(result.targets[0].status, 'needs_review');
  assert.match(result.targets[0].error, /逾時/);
  assert.equal(dispatchedSignal.aborted, true);
});

test('missing transcribeClip returns pending when risks exist, even beyond budget', async () => {
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
    { start: 3, end: 4, speaker: 0, sectionId: 'one', text: '三天完成', raw: '三天完成' },
  ], { maxBudget: 1 }), { tmpdir: tmpRoot });
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.PENDING);
  assert.deepEqual(statuses(result), ['pending', 'pending']);
  assert.equal(result.summary.pending, 2);
  assert.match(result.reason, /transcribeClip/);
});

test('budget overflow with a configured callback is needs_review, not silent success', async () => {
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 1.5, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
    { start: 2, end: 2.5, speaker: 0, sectionId: 'one', text: '三天完成', raw: '三天完成' },
    { start: 3, end: 3.5, speaker: 0, sectionId: 'one', text: 'HTTP 500 重試', raw: 'HTTP 500 重試' },
  ], { maxBudget: 2 }), depsFor(text => text));
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.equal(result.summary.unverified, 1);
  assert.match(result.reason, /上限/);
});

test('no risky segment returns not_required without clipping or calling ASR', async () => {
  let called = false;
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '我們討論進度', raw: '我們討論進度' },
  ]), {
    tmpdir: tmpRoot,
    transcribeClip: async () => { called = true; return { text: 'x' }; },
  });
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NOT_REQUIRED);
  assert.equal(called, false);
  assert.equal(result.targets.length, 0);
});

test('incomplete segment metadata is per-target invalid and does not throw away valid segments', async () => {
  const result = await verifyMeetingAudio(inputFor([
    { start: Number.NaN, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '三天完成', raw: '三天完成' },
  ]), depsFor('三天完成'));
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.deepEqual(statuses(result), ['invalid', 'agreement']);
  assert.match(result.targets[0].error, /中繼資料不完整/);
});

test('unsafe or missing section file metadata is structured invalid rather than traversal', async () => {
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'bad', text: '全部都完成', raw: '全部都完成' },
  ], { sections: [{ id: 'bad', file: '../secret.wav' }] }), depsFor('全部都完成'));
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW);
  assert.equal(result.targets[0].status, 'invalid');
});

test('invalid whole input is structured and never throws', async () => {
  const relative = await verifyMeetingAudio({ segments: [], sections, directory: 'relative' });
  assert.equal(relative.status, AUDIO_VERIFICATION_STATUSES.INVALID_INPUT);
  const empty = await verifyMeetingAudio(inputFor([]));
  assert.equal(empty.status, AUDIO_VERIFICATION_STATUSES.NOT_REQUIRED);
});

test('mode-0700 work directory is always cleaned up after success and failure', async () => {
  const beforeEntries = await fsp.readdir(tmpRoot);
  const result = await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
  ]), depsFor('全部都完成'));
  assert.equal(result.status, AUDIO_VERIFICATION_STATUSES.AGREEMENT);
  assert.deepEqual((await fsp.readdir(tmpRoot)).filter(x => x.startsWith('meeting-audio-verify-')), beforeEntries.filter(x => x.startsWith('meeting-audio-verify-')));

  await verifyMeetingAudio(inputFor([
    { start: 1, end: 2, speaker: 0, sectionId: 'one', text: '全部都完成', raw: '全部都完成' },
  ]), { tmpdir: tmpRoot, transcribeClip: async () => { throw new Error('simulated failure'); } });
  assert.deepEqual((await fsp.readdir(tmpRoot)).filter(x => x.startsWith('meeting-audio-verify-')), beforeEntries.filter(x => x.startsWith('meeting-audio-verify-')));
});

test('exported API names, statuses, and result shape remain stable', () => {
  assert.equal(typeof verifyMeetingAudio, 'function');
  assert.deepEqual(AUDIO_VERIFICATION_STATUSES, {
    AGREEMENT: 'agreement',
    NOT_REQUIRED: 'not_required',
    NEEDS_REVIEW: 'needs_review',
    PENDING: 'pending',
    INVALID_INPUT: 'invalid_input',
  });
  assert.match(AUDIO_VERIFICATION_RESULT_SHAPE.status, /agreement/);
  assert.match(AUDIO_VERIFICATION_RESULT_SHAPE.status, /pending/);
  assert.match(AUDIO_VERIFICATION_RESULT_SHAPE.targets, /requestId/);
});
