import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sha256Hex, hashTranscript, bindSectionApproval, revokeSectionApproval, grantConsent, revokeConsent,
  consentValid, decideTarget, unresolvedGate, emptyAudioReview, audioReviewOf,
} from './meeting-audio-review.js';

const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const AT = '2026-12-11T10:00:00+08:00';

const segment = (text, over = {}) => ({ start: 0, end: 5, speaker: 0, sectionId: 's1', text, ...over });
const target = (over = {}) => ({
  index: 0, sectionId: 's1', start: 0, end: 5, status: 'needs_review', agreement: false, mismatches: [],
  evidence: { index: 0, sectionId: 's1', start: 0, end: 5, speaker: 0, primary: '原始文字', displayText: '原始文字', secondary: '二次辨識文字', diffs: [] },
  ...over,
});
const meeting = (over = {}) => ({
  id: 'm1',
  sections: [{ id: 's1', file: 'a.wav', title: '錄音' }],
  segments: [segment('原始文字')],
  audioVerification: { status: 'needs_review', runId: 'run-1', targets: [target()], summary: { unverified: 0, invalid: 0, pending: 1 }, problems: [] },
  ...over,
});

test('hashTranscript is stable, order-sensitive and text-sensitive', () => {
  const a = hashTranscript([segment('x')]);
  assert.equal(a, hashTranscript([segment('x')]));
  assert.notEqual(a, hashTranscript([segment('y')]));
  assert.notEqual(a, hashTranscript([segment('x'), segment('x')]));
  assert.equal(sha256Hex('x').length, 64);
});

test('consent binds only the file: audio hash, scope, purpose, mandatory expiry and approval ref', () => {
  const m = meeting({ segments: [] });
  assert.throws(() => grantConsent(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, approvalRef: 'ref' }), /明確效期/);
  assert.throws(() => grantConsent(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expiresAt: '2026-01-01T00:00:00+08:00', approvalRef: 'ref' }), /在未來/);
  assert.throws(() => grantConsent(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expiresAt: '2027-01-01T00:00:00+08:00' }), /核准依據/);
  const { audioReview } = grantConsent(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expiresAt: '2027-01-01T00:00:00+08:00', approvalRef: 'DPA-2026' });
  const c = audioReview.consent.s1;
  assert.equal(c.audioHash, HASH_A);
  assert.equal(c.purpose, 'secondary-asr');
  assert.deepEqual(c.scope, { meetingId: 'm1', sectionId: 's1' });
  assert.equal(c.approvalRef, 'DPA-2026');
  assert.equal('transcriptHash' in c, false, 'consent never binds transcript');
  assert.equal(consentValid(c, AT), true);
  assert.equal(consentValid(c, '2027-06-01T00:00:00+08:00'), false);
  assert.throws(() => grantConsent(m, { sectionId: 'nope', userId: 'u1', at: AT, audioHash: HASH_A, expiresAt: '2027-01-01T00:00:00+08:00', approvalRef: 'r' }), /錄音段落不存在/);
  const revoked = revokeConsent({ ...m, audioReview }, { sectionId: 's1', userId: 'u1', at: AT });
  assert.equal(revoked.audioReview.consent.s1, undefined);
});

test('section approval binds audio hash, current run and transcript; expectedRunId guards races', () => {
  const m = meeting();
  assert.throws(() => bindSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-old' }), /已更新/);
  const { audioReview } = bindSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-1' });
  const approval = audioReview.sections.s1;
  assert.equal(approval.audioHash, HASH_A);
  assert.equal(approval.runId, 'run-1');
  assert.equal(approval.transcriptHash, hashTranscript(m.segments));
  assert.equal(approval.approvedBy, 'u1');
  assert.ok(approval.evidence.length >= 1);
  const revoked = revokeSectionApproval({ ...m, audioReview }, { sectionId: 's1', userId: 'u1', at: AT });
  assert.equal(revoked.audioReview.sections.s1, undefined);
  assert.throws(() => revokeSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT }), /尚未核准/);
});

test('approval expires on audio change, re-run or transcript edit', () => {
  const m = meeting();
  const { audioReview } = bindSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-1' });
  const decided = decideTarget({ ...m, audioReview }, { index: 0, decision: 'confirmed', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  const clean = { ...m, ...decided, audioVerification: { ...m.audioVerification, status: 'needs_review', summary: { unverified: 0, invalid: 0, pending: 0 } } };
  assert.equal(unresolvedGate(clean, { audioHashes: { s1: HASH_A } }).blocked, false);
  const changedAudio = unresolvedGate(clean, { audioHashes: { s1: HASH_B } });
  assert.ok(changedAudio.items.some(i => /錄音檔案內容已變更/.test(i.reason)));
  const rerun = { ...clean, audioVerification: { ...clean.audioVerification, runId: 'run-2' } };
  assert.ok(unresolvedGate(rerun, { audioHashes: { s1: HASH_A } }).items.some(i => /重新執行/.test(i.reason)));
  const edited = { ...clean, segments: [segment('改了')] };
  assert.ok(unresolvedGate(edited, { audioHashes: { s1: HASH_A } }).items.some(i => /逐字稿已變更/.test(i.reason)));
});

test('decision stores full evidence: meeting, run, segment identity, hashes, both ASR outputs', () => {
  const m = meeting();
  const out = decideTarget(m, { index: 0, decision: 'confirmed', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  const ref = out.audioReview.targets['0'];
  const d = out.audioReview.decisions[ref.key];
  assert.equal(d.status, 'confirmed');
  assert.equal(d.runId, 'run-1');
  assert.equal(d.evidence.meetingId, 'm1');
  assert.equal(d.evidence.segment, 's1:0');
  assert.equal(d.evidence.index, 0);
  assert.equal(d.evidence.start, 0);
  assert.equal(d.evidence.end, 5);
  assert.equal(d.evidence.speaker, 0);
  assert.equal(d.evidence.audioHash, HASH_A);
  assert.equal(d.evidence.primary, '原始文字');
  assert.equal(d.evidence.secondary, '二次辨識文字');
  assert.equal(d.evidence.transcriptHashBefore, hashTranscript(m.segments));
  assert.equal('segments' in out, false);
  assert.equal('summaryStale' in out, false, 'confirm does not stale the summary');
});

test('decision evidence is append-only: a second decision never erases the first run evidence', () => {
  const m = meeting();
  const first = decideTarget(m, { index: 0, decision: 'rejected', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  // A correction after the rejection (re-review of the same run evidence is a new act).
  const second = decideTarget({ ...m, audioReview: first.audioReview }, { index: 0, decision: 'corrected', text: '修訂後文字', userId: 'u2', at: '2026-12-11T11:00:00+08:00', expectedRunId: 'run-1', audioHash: HASH_A });
  const keys = Object.keys(second.audioReview.decisions);
  assert.equal(keys.length, 2, 'both decisions retained');
  const statuses = keys.map(k => second.audioReview.decisions[k].status).sort();
  assert.deepEqual(statuses, ['corrected', 'rejected']);
  const rejected = keys.map(k => second.audioReview.decisions[k]).find(d => d.status === 'rejected');
  assert.equal(rejected.evidence.primary, '原始文字', 'original dual-ASR evidence intact');
  assert.equal(rejected.decisionBy, 'u1');
});

test('rejected blocks export and stales the summary; never counts as approval', () => {
  const m = { ...meeting(), summary: '## 摘要\nx' };
  const approved = bindSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-1' });
  const out = decideTarget({ ...m, audioReview: approved.audioReview }, { index: 0, decision: 'rejected', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  assert.equal(out.summaryStale, true);
  const gate = unresolvedGate({ ...m, ...out }, { audioHashes: { s1: HASH_A } });
  assert.ok(gate.items.some(i => i.kind === 'target'), 'rejected target stays unresolved');
});

test('client expected runId or transcript hash mismatch is rejected before writing', () => {
  assert.throws(() => decideTarget(meeting(), { index: 0, decision: 'confirmed', userId: 'u1', at: AT, expectedRunId: 'run-old' }), /已更新/);
  assert.throws(() => decideTarget(meeting(), { index: 99, decision: 'confirmed', userId: 'u1', at: AT }), /找不到/);
  assert.throws(() => decideTarget(meeting(), { index: 0, decision: 'confirmed', userId: 'u1', at: AT, transcriptHash: 'stale' }), /逐字稿已變更/);
  const agreed = meeting({ audioVerification: { status: 'agreement', runId: 'run-1', targets: [target({ status: 'agreement' })] } });
  assert.throws(() => decideTarget(agreed, { index: 0, decision: 'confirmed', userId: 'u1', at: AT }), /不在待複核狀態/);
});

test('correction rewrites the segment, keeps both versions, stales the summary', () => {
  const m = { ...meeting(), summary: '## 摘要\nx' };
  const out = decideTarget(m, { index: 0, decision: 'corrected', text: '修訂後文字', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  assert.equal(out.segments[0].text, '修訂後文字');
  assert.equal(out.summaryStale, true);
  const ref = out.audioReview.targets['0'];
  const d = out.audioReview.decisions[ref.key];
  assert.deepEqual(d.correction, { from: '原始文字', to: '修訂後文字' });
  assert.equal(d.sourceVersion.text, '原始文字');
  assert.equal(d.sourceVersion.runId, 'run-1');
  assert.equal(d.correctedVersion.text, '修訂後文字');
  assert.notEqual(d.evidence.transcriptHashBefore, d.evidence.transcriptHashAfter);
  assert.equal(d.transcriptHash, hashTranscript(out.segments));
  assert.throws(() => decideTarget(m, { index: 0, decision: 'corrected', text: '原始文字', userId: 'u1', at: AT }), /與原文相同/);
  assert.throws(() => decideTarget(m, { index: 0, decision: 'corrected', text: '  ', userId: 'u1', at: AT }), /不能是空的/);
});

test('gate: structural problems, truncation, invalid and pending block even without targets', () => {
  const base = meeting({ audioVerification: { status: 'agreement', runId: 'run-1', targets: [], summary: { unverified: 0, invalid: 0, pending: 0 }, problems: [] } });
  const approved = bindSectionApproval(base, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-1' });
  const clean = { ...base, audioReview: approved.audioReview };
  assert.equal(unresolvedGate(clean, { audioHashes: { s1: HASH_A } }).blocked, false);
  for (const [verification, pattern] of [
    [{ ...base.audioVerification, problems: ['section x 的檔名無效或不安全'] }, /結構問題/],
    [{ ...base.audioVerification, summary: { unverified: 2, invalid: 0, pending: 0 } }, /超出預算/],
    [{ ...base.audioVerification, summary: { unverified: 0, invalid: 1, pending: 0 } }, /中繼資料無效/],
    [{ ...base.audioVerification, summary: { unverified: 0, invalid: 0, pending: 1 } }, /尚未驗證/],
  ]) {
    const gate = unresolvedGate({ ...clean, audioVerification: verification }, { audioHashes: { s1: HASH_A } });
    assert.ok(gate.blocked && gate.flags.some(f => pattern.test(f)), `${pattern}: ${gate.flags.join()}`);
  }
});

test('no implicit carry: regeneration reopens targets and approvals must be redone', () => {
  const m = meeting();
  const approved = bindSectionApproval(m, { sectionId: 's1', userId: 'u1', at: AT, audioHash: HASH_A, expectedRunId: 'run-1' });
  const decided = decideTarget({ ...m, audioReview: approved.audioReview }, { index: 0, decision: 'confirmed', userId: 'u1', at: AT, expectedRunId: 'run-1', audioHash: HASH_A });
  const rerun = { ...m, ...decided, audioVerification: { status: 'needs_review', runId: 'run-2', targets: [target()], summary: { unverified: 0, invalid: 0, pending: 0 }, problems: [] } };
  const gate = unresolvedGate(rerun, { audioHashes: { s1: HASH_A } });
  assert.ok(gate.items.some(i => i.kind === 'target'), 'new run reopens the target');
  assert.ok(gate.items.some(i => /重新執行/.test(i.reason)), 'approval must be redone');
});

test('legacy meetings without audioVerification are not gated', () => {
  const legacy = meeting({ audioVerification: undefined });
  assert.equal(unresolvedGate(legacy, { audioHashes: {} }).blocked, false);
});

test('audioReviewOf tolerates missing or malformed stored data', () => {
  assert.deepEqual(audioReviewOf({}), emptyAudioReview());
  assert.deepEqual(audioReviewOf({ audioReview: [] }), emptyAudioReview());
  const partial = audioReviewOf({ audioReview: { sections: { s1: { audioHash: HASH_A } }, history: 'junk', decisions: [] } });
  assert.equal(partial.sections.s1.audioHash, HASH_A);
  assert.deepEqual(partial.history, []);
  assert.deepEqual(partial.decisions, {});
});
