// Pure binding of human review/consent/approval to the exact server-generated artifacts
// they cover. Consent authorizes secondary ASR of one exact recording (audio SHA-256) for
// a purpose, with mandatory expiry and an explicit approval reference; it binds only the
// file, never the transcript. Section approval binds the current verification run, the
// exact transcript and the audio content. Target decisions are append-only under versioned
// keys so no reviewer's evidence is ever overwritten; they bind the run, the segment
// identity, both hashes and both ASR outputs verbatim. No IO here: hashes are injected
// by the server, which computes them right before the serialized update.
import { createHash } from 'node:crypto';

export const REVIEW_VERSION = 1;
export const TARGET_DECISIONS = Object.freeze(['confirmed', 'rejected', 'corrected']);
export const OPEN_TARGET_STATUSES = Object.freeze(['needs_review', 'pending', 'invalid']);
export const CONSENT_PURPOSES = Object.freeze(['secondary-asr']);
const HISTORY_CAP = 200;
const MAX_EVIDENCE = 20;
const EXCERPT_CHARS = 80;

export const sha256Hex = input => createHash('sha256').update(input).digest('hex');

// Canonical transcript: only the fields a listener can verify, in segment order.
export function hashTranscript(segments) {
  const canonical = (segments ?? []).map(s => [s.sectionId ?? '', s.start, s.end, s.speaker, String(s.text ?? '')]);
  return sha256Hex(JSON.stringify(canonical));
}

export const targetKey = index => String(index);
// Immutable decision storage keys carry the run and the target, so a later decision can
// never overwrite an earlier run's reviewer or dual-ASR evidence.
export const decisionKey = (runId, index, at) => `${runId ?? 'norun'}:${index}:${at}`;

export function emptyAudioReview() {
  return { version: REVIEW_VERSION, consent: {}, sections: {}, targets: {}, decisions: {}, history: [] };
}

export function audioReviewOf(meeting) {
  const review = meeting?.audioReview;
  if (!review || typeof review !== 'object' || Array.isArray(review)) return emptyAudioReview();
  return {
    version: REVIEW_VERSION,
    consent: review.consent && typeof review.consent === 'object' && !Array.isArray(review.consent) ? { ...review.consent } : {},
    sections: review.sections && typeof review.sections === 'object' && !Array.isArray(review.sections) ? { ...review.sections } : {},
    targets: review.targets && typeof review.targets === 'object' && !Array.isArray(review.targets) ? { ...review.targets } : {},
    decisions: review.decisions && typeof review.decisions === 'object' && !Array.isArray(review.decisions) ? { ...review.decisions } : {},
    history: Array.isArray(review.history) ? [...review.history] : [],
  };
}

const fail = (status, message) => Object.assign(new Error(message), { status });

function appendHistory(review, entry) {
  review.history = [...review.history, entry].slice(-HISTORY_CAP);
}

export function consentValid(consent, now = new Date().toISOString()) {
  return !!consent && typeof consent === 'object' && typeof consent.expiresAt === 'string' && consent.expiresAt > now;
}

// Owner consent for one exact recording, one purpose: audio SHA-256 + section + meeting
// scope + purpose + by/at + mandatory expiry + explicit approval reference. Transcripts
// are irrelevant here because consent may precede the primary transcription.
export function grantConsent(meeting, { sectionId, userId, at, audioHash, purpose = 'secondary-asr', expiresAt, approvalRef }) {
  if (!CONSENT_PURPOSES.includes(purpose)) throw fail(400, '未知的同意用途');
  if (typeof userId !== 'string' || !userId.trim()) throw fail(400, '缺少同意者');
  if (typeof audioHash !== 'string' || !/^[0-9a-f]{64}$/.test(audioHash)) throw fail(409, '無法核對錄音內容，請稍後再試');
  const expiry = Date.parse(expiresAt ?? '');
  if (Number.isNaN(expiry)) throw fail(400, '同意必須有明確效期');
  if (expiry <= Date.parse(at)) throw fail(400, '同意效期必須在未來');
  if (typeof approvalRef !== 'string' || !approvalRef.trim()) throw fail(400, '外部傳輸同意需要明確的核准依據');
  const sections = Array.isArray(meeting.sections) ? meeting.sections : [];
  if (!sections.some(s => s.id === sectionId)) throw fail(404, '錄音段落不存在');
  const review = audioReviewOf(meeting);
  review.consent[sectionId] = {
    audioHash, purpose,
    scope: { meetingId: meeting.id, sectionId },
    grantedBy: userId, grantedAt: at,
    expiresAt: new Date(expiry).toISOString(),
    approvalRef: approvalRef.trim().slice(0, 200),
  };
  appendHistory(review, { at, by: userId, kind: 'consent', sectionId, detail: purpose });
  return { audioReview: review };
}

export function revokeConsent(meeting, { sectionId, userId, at }) {
  const review = audioReviewOf(meeting);
  if (!review.consent[sectionId]) throw fail(404, '這段錄音尚未同意');
  delete review.consent[sectionId];
  appendHistory(review, { at, by: userId, kind: 'consent-revoke', sectionId });
  return { audioReview: review };
}

// Evidence a reviewer actually produced: the risky transcript excerpts of this section.
// Excerpts stay short; the full transcript is already on disk.
function sectionEvidence(meeting, sectionId) {
  const targets = meeting.audioVerification?.targets ?? [];
  const rows = targets.filter(t => t.sectionId === sectionId).map(t => ({
    index: t.index, sectionId, start: t.start, end: t.end, speaker: t.speaker,
    excerpt: String(t.evidence?.displayText ?? t.evidence?.primary ?? '').slice(0, EXCERPT_CHARS),
  }));
  if (rows.length) return rows.slice(0, MAX_EVIDENCE);
  const segments = meeting.segments ?? [];
  return segments.map((s, i) => ({ s, i })).filter(({ s }) => (s.sectionId ?? 'legacy') === sectionId).slice(0, 3)
    .map(({ s, i }) => ({ index: i, sectionId, start: s.start, end: s.end, speaker: s.speaker, excerpt: String(s.text ?? '').slice(0, EXCERPT_CHARS) }))
    .filter((r, i) => i === 0 || r.excerpt);
}

// Section approval binds the exact artifacts the owner reviewed: the audio content
// (injected hash), the current verification run and the current transcript. The client
// must name the run it saw (expectedRunId); any re-run or transcript edit invalidates
// the approval and the owner re-listens. Consent is separate and only referenced here,
// never required for the manual review itself.
export function bindSectionApproval(meeting, { sectionId, userId, at, audioHash, consentRef, expectedRunId }) {
  if (typeof userId !== 'string' || !userId.trim()) throw fail(400, '缺少核准者');
  if (typeof audioHash !== 'string' || !/^[0-9a-f]{64}$/.test(audioHash)) throw fail(409, '無法核對錄音內容，請稍後再試');
  const sections = Array.isArray(meeting.sections) ? meeting.sections : [];
  if (!sections.some(s => s.id === sectionId)) throw fail(404, '錄音段落不存在');
  const currentRunId = meeting.audioVerification?.runId ?? null;
  if (expectedRunId !== undefined && expectedRunId !== currentRunId) throw fail(409, '音訊複核資料已更新，請重新整理後再核准');
  const review = audioReviewOf(meeting);
  review.sections[sectionId] = {
    audioHash,
    transcriptHash: hashTranscript(meeting.segments),
    runId: currentRunId,
    approvedBy: userId,
    approvedAt: at,
    evidence: sectionEvidence(meeting, sectionId),
    consentRef: consentRef ?? null,
  };
  appendHistory(review, { at, by: userId, kind: 'approve', sectionId });
  return { audioReview: review };
}

export function revokeSectionApproval(meeting, { sectionId, userId, at }) {
  const review = audioReviewOf(meeting);
  if (!review.sections[sectionId]) throw fail(404, '這段錄音尚未核准');
  delete review.sections[sectionId];
  appendHistory(review, { at, by: userId, kind: 'revoke', sectionId });
  return { audioReview: review };
}

// Server-verified decision preconditions: the client must name the run and target it
// reviewed so a concurrent re-run cannot silently rebind the decision to new evidence.
export function assertExpectedTarget(meeting, { index, expectedRunId }) {
  const verification = meeting.audioVerification;
  const target = verification?.targets?.find(t => t.index === index);
  if (!target) throw fail(404, '找不到這個複核片段');
  if (expectedRunId !== undefined && expectedRunId !== (verification.runId ?? null)) {
    throw fail(409, '音訊複核資料已更新，請重新整理後再決定');
  }
  return target;
}

// One decision per target per review act, appended immutably. audioHash is the current
// file hash injected by the route and never derived from a prior approval. Evidence stores
// verbatim: meeting id, source run, segment identity (section:index plus numeric
// start/end/speaker), timestamp, both transcript versions and both ASR outputs.
// 'corrected' rewrites the segment text, keeps reviewed-source and corrected versions as
// separate bindings, and makes the summary stale. 'rejected' means the target stays
// unresolved: the summary is stale and export stays blocked until a correction or a
// recompute clears it — a rejection never implies approval. Nothing carries across a
// regeneration: a new run id invalidates every prior decision for gating, while the old
// evidence stays readable in the append-only record.
export function decideTarget(meeting, { index, decision, text, userId, at, expectedRunId, transcriptHash, audioHash }) {
  if (!TARGET_DECISIONS.includes(decision)) throw fail(400, '複核決定必須是 confirmed、rejected 或 corrected');
  if (typeof userId !== 'string' || !userId.trim()) throw fail(400, '缺少核准者');
  const target = assertExpectedTarget(meeting, { index, expectedRunId });
  if (!OPEN_TARGET_STATUSES.includes(target.status)) throw fail(409, '這個片段不在待複核狀態');
  const beforeHash = hashTranscript(meeting.segments);
  if (transcriptHash !== undefined && transcriptHash !== beforeHash) throw fail(409, '逐字稿已變更，請重新整理後再決定');
  const segments = meeting.segments ?? [];
  const segment = segments[index]; // audioVerification target indexes are zero-based
  const patch = {};
  let correction;
  if (decision === 'corrected') {
    const corrected = String(text ?? '').trim();
    if (!corrected) throw fail(400, '修訂文字不能是空的');
    if (corrected.length > 2000) throw fail(400, '修訂文字最多 2000 字');
    if (!segment) throw fail(409, '逐字稿已變更，請重新整理後再修訂');
    if (corrected === String(segment.text ?? '').trim()) throw fail(400, '修訂文字與原文相同');
    correction = { from: String(segment.text ?? ''), to: corrected };
    patch.segments = segments.map((s, i) => i === index ? { ...s, text: corrected } : s);
  }
  if ((decision === 'corrected' || decision === 'rejected') && meeting.summary) patch.summaryStale = true;
  const afterSegments = patch.segments ?? segments;
  const review = audioReviewOf(meeting);
  const runId = meeting.audioVerification?.runId ?? null;
  const evidence = {
    meetingId: meeting.id,
    runId,
    segment: `${target.sectionId ?? segment?.sectionId ?? 'legacy'}:${index}`,
    index, sectionId: target.sectionId ?? segment?.sectionId ?? 'legacy',
    start: target.start, end: target.end, speaker: target.speaker ?? segment?.speaker ?? null,
    at,
    audioHash: typeof audioHash === 'string' && /^[0-9a-f]{64}$/.test(audioHash) ? audioHash : null,
    transcriptHashBefore: beforeHash,
    transcriptHashAfter: hashTranscript(afterSegments),
    primary: String(target.evidence?.primary ?? target.evidence?.displayText ?? ''),
    secondary: target.evidence?.secondary == null ? null : String(target.evidence.secondary),
  };
  const baseKey = decisionKey(runId, index, at);
  let key = baseKey;
  for (let n = 1; Object.hasOwn(review.decisions, key); n++) key = `${baseKey}:${n}`;
  const record = {
    key,
    status: decision,
    decisionBy: userId,
    decidedAt: at,
    runId,
    transcriptHash: evidence.transcriptHashAfter,
    evidence,
    ...(correction && {
      correction,
      sourceVersion: { runId, transcriptHash: beforeHash, text: correction.from },
      correctedVersion: { transcriptHash: evidence.transcriptHashAfter, text: correction.to },
    }),
  };
  review.decisions[key] = record;
  review.targets[targetKey(index)] = { key, status: decision, decidedAt: at, decisionBy: userId };
  appendHistory(review, { at, by: userId, kind: decision, index, ...(correction && { detail: correction.to.slice(0, EXCERPT_CHARS) }) });
  return { ...patch, audioReview: review };
}

// A decision clears a target only when it was made against the exact current evidence
// (same run, same transcript) and is not a rejection.
const KNOWN_VERIFICATION_STATUSES = new Set(['agreement', 'not_required', 'needs_review', 'pending', 'invalid_input']);

const decisionFor = (review, index) => {
  const ref = review.targets[targetKey(index)];
  return ref && typeof ref === 'object' ? review.decisions[ref.key] ?? null : null;

};
const decisionClears = (decision, verification, transcriptHash, currentAudio) =>
  !!decision && decision.status !== 'rejected'
  && decision.runId === (verification.runId ?? null) && decision.transcriptHash === transcriptHash
  && (!decision.evidence?.audioHash || !currentAudio || decision.evidence.audioHash === currentAudio);

// Export/confirmation gate. Everything is verified against the current artifacts:
// owner approval per section bound to the live audio hash, the current run and the
// current transcript; every open-status target decided against the same run and
// transcript; structural problems, truncated budget and invalid or pending verification
// block even when no individual target is known. A legacy meeting without
// audioVerification is not gated. There is no manualReview bypass: only evidence-bound
// approvals and decisions count.
export function unresolvedGate(meeting, { audioHashes } = {}) {
  const items = [];
  const verification = meeting?.audioVerification;
  const review = audioReviewOf(meeting);
  const transcriptHash = hashTranscript(meeting?.segments);
  const hasVerification = verification && typeof verification === 'object' && !Array.isArray(verification);
  const sections = Array.isArray(meeting?.sections) ? meeting.sections.filter(s => s.file) : [];
  if (!hasVerification) return { blocked: false, items, flags: [] };
  // Validate the verification binding before trusting anything in it.
  if (!KNOWN_VERIFICATION_STATUSES.has(verification.status)) {
    items.push({ kind: 'verification', reason: `音檔檢視狀態是未知的 ${String(verification.status)}，保守起見拒絕匯出` });
  }
  if (verification.meetingId && verification.meetingId !== meeting?.id) {
    items.push({ kind: 'verification', reason: '音訊複核資料不屬於這場會議，拒絕匯出' });
  }
  if (verification.meetingId && (verification.runId !== meeting.summaryRunId || verification.transcriptHash !== transcriptHash
    || !Array.isArray(verification.targets) || !verification.audioHashes || sections.some(s => !verification.audioHashes[s.id]))) {
    items.push({ kind: 'verification', reason: '會議、逐字稿或錄音證據版本已變更，需要重新複核' });
  }
  if (verification.status === 'invalid_input') items.push({ kind: 'verification', reason: '音訊複核輸入無效，需要重新處理' });
  // The audio content the verification ran against must still be the content on disk.
  if (verification.audioHashes && typeof verification.audioHashes === 'object') {
    for (const [sectionId, hash] of Object.entries(verification.audioHashes)) {
      const currentAudio = audioHashes?.[sectionId];
      if (typeof hash === 'string' && typeof currentAudio === 'string' && hash !== currentAudio) {
        items.push({ kind: 'verification', sectionId, reason: '錄音在音訊複核後已變更，需要重新複核' });
      }
    }
  }
  for (const section of sections) {
    const approval = review.sections[section.id];
    if (!approval) {
      items.push({ kind: 'section', sectionId: section.id, reason: '錄音尚未由擁有者核准' });
      continue;
    }
    const currentAudio = audioHashes?.[section.id];
    if (typeof currentAudio !== 'string' || currentAudio !== approval.audioHash) {
      items.push({ kind: 'section', sectionId: section.id, reason: typeof currentAudio === 'string' ? '錄音檔案內容已變更，核准失效' : '無法核對錄音檔案雜湊，核准無法確認' });
      continue;
    }
    if (approval.runId !== (verification.runId ?? null)) {
      items.push({ kind: 'section', sectionId: section.id, reason: '音訊複核已重新執行，需要重新核准' });
      continue;
    }
    if (approval.transcriptHash !== transcriptHash) {
      items.push({ kind: 'section', sectionId: section.id, reason: '核准後逐字稿已變更，需要重新核准' });
    }
  }
  if (Array.isArray(verification.targets)) {
    for (const target of verification.targets) {
      if (!OPEN_TARGET_STATUSES.includes(target.status)) continue;
      const decision = decisionFor(review, target.index);
      if (!decisionClears(decision, verification, transcriptHash, audioHashes?.[target.sectionId])) {
        items.push({ kind: 'target', index: target.index, sectionId: target.sectionId, reason: `第 ${target.index + 1} 段待人工複核` });
      }
    }
  }
  const targetsArr = Array.isArray(verification.targets) ? verification.targets : [];
  const visiblePending = targetsArr.filter(t => t.status === 'pending').length;
  const problems = Array.isArray(verification.problems) ? verification.problems.filter(p => String(p ?? '').trim()) : [];
  if (problems.length) items.push({ kind: 'verification', reason: `音訊複核有 ${problems.length} 項結構問題` });
  // Truncated budgets and invalid metadata fail closed: only re-verification clears them.
  if ((verification.summary?.unverified ?? 0) > 0) items.push({ kind: 'verification', reason: `音訊複核有 ${verification.summary.unverified} 個高風險片段超出預算未驗證` });
  if ((verification.summary?.invalid ?? 0) > 0) items.push({ kind: 'verification', reason: '音訊複核有中繼資料無效的片段' });
  // Pending targets visible in the list are decided individually; only uncovered ones block here.
  if ((verification.summary?.pending ?? 0) > visiblePending) items.push({ kind: 'verification', reason: `音訊複核有 ${verification.summary.pending - visiblePending} 個片段尚未驗證` });
  if (['pending', 'needs_review'].includes(verification.status) && !targetsArr.some(t => OPEN_TARGET_STATUSES.includes(t.status))) {
    items.push({ kind: 'verification', reason: '音訊複核尚未完成，且缺少可核對片段' });
  }
  return { blocked: items.length > 0, items, flags: items.map(i => i.reason) };
}

export function gateFlags(meeting, options) {
  return unresolvedGate(meeting, options).flags;
}
