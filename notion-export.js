// Explicit one-shot export of a meeting's rendered Markdown summary into a
// uniquely owner-provisioned region of an existing, user-specified Notion page,
// via the official markdown endpoints (GET/PATCH /v1/pages/{page_id}/markdown,
// update_content exact search-and-replace, markdown_version v2, Notion-Version
// 2026-12-01). Verified against the official Update page markdown reference:
// update_content operations replace exact `old_str` matches; a miss is a
// validation_error and changes nothing, multiple matches are a validation_error,
// and a synchronous response can carry `warnings` when edits miss.
// Never creates pages, never touches content outside the managed region, and
// never runs automatically: only scripts/export-notion.js calls this.
// Production traffic goes to https://api.notion.com only (exact host, https, no
// redirects); tests inject fetchFn — there is no endpoint override or fallback.
//
// Write-reconciliation guarantees:
// - Content outside the provisioned region is never sent, matched or replaced:
//   old_str is exactly the current managed region (markers included), so any
//   drift of the region makes Notion reject the write instead of overwriting
//   external content.
// - Before the first write the region must be empty or already owned (recorded
//   in the per-target journal); foreign content inside the region is refused
//   until the operator explicitly adopts it (--adopt).
// - Every write is journaled BEFORE the PATCH with the persisted preimage
//   markdown, its hashes and the intent. A write whose outcome is unclear
//   (timeout, network failure, 5xx/429, unparseable response) is reconciled by
//   a read-only GET: only `applied` settles automatically, anything
//   else stays pending and blocks all further writes to the target until the
//   operator resolves it with the entry fingerprint (--resolve).
// - No automatic retry of any write. Notion documents no page-level atomic
//   compare-and-swap, so a concurrent external edit between our GET and PATCH
//   remains a race window; the exact-match old_str and the journal make it
//   detectable and refuse-closed rather than silent.
// - Identical desired content is a `noop` (hash-compare after normalization)
//   and sends no PATCH.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const NOTION_VERSION = '2026-12-01';
export const API_ORIGIN = 'https://api.notion.com';
export const DEFAULT_TIMEOUT_MS = 30000;
// Required summary section headings per SUMMARY_SYSTEM in server.js.
export const REQUIRED_SECTIONS = ['## 摘要', '## 重點', '## 決策', '## 待辦事項'];

export class ExportError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    Object.assign(this, details);
  }
}
const fail = (code, message, details) => { throw new ExportError(code, message, details); };

// ---- Managed region ----
//
// The owner provisions exactly one region per export target on the Notion page:
//   notion-meetings:export-begin <region-id>
//
//   notion-meetings:export-end <region-id>
// Marker lines are plain paragraph lines so Notion's markdown round-trip keeps
// them verbatim. Everything between (and including) the markers is the managed
// region — the only bytes this tool ever replaces. Markers must be unique and
// in order; missing, duplicated or inverted markers refuse before any write.
export const REGION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const beginMarker = regionId => `notion-meetings:export-begin ${regionId}`;
export const endMarker = regionId => `notion-meetings:export-end ${regionId}`;
export const MANAGED_REGION_PROVISION = [
  'notion-meetings:export-begin <region-id>',
  '',
  'notion-meetings:export-end <region-id>',
].join('\n');
// A summary containing region-marker bytes would corrupt the scan after a write.
export const REGION_MARKER_PATTERN = /notion-meetings:export-(begin|end)/;

export function assertRegionId(regionId) {
  if (!REGION_ID_PATTERN.test(String(regionId ?? ''))) {
    fail('invalid_region', `匯出範圍 id 格式錯誤：${String(regionId)}（只接受英數、點、底線、連字號）`);
  }
  return regionId;
}

// Locates the exact raw substring with markers included. A writer separately
// requires newline boundaries on both marker lines.
// Refuses missing, duplicated or inverted markers — never guesses.
export function extractManagedRegion(pageMarkdown, regionId) {
  const md = String(pageMarkdown ?? '').replace(/\r\n/g, '\n');
  const begin = beginMarker(regionId), end = endMarker(regionId);
  const lines = md.split('\n');
  const begins = [], ends = [];
  lines.forEach((line, i) => {
    if (line.trimEnd() === begin) begins.push(i);
    if (line.trimEnd() === end) ends.push(i);
  });
  if (!begins.length && !ends.length) {
    fail('region_not_provisioned', '目標頁沒有這個匯出範圍的標記。請由擁有者在頁面加入專屬範圍：\n'
      + MANAGED_REGION_PROVISION.replace(/<region-id>/g, regionId), { regionId });
  }
  if (begins.length !== 1 || ends.length !== 1) {
    fail('region_marker_ambiguous', `匯出範圍標記重複或不完整（begin ${begins.length} 處、end ${ends.length} 處），拒絕寫入；請人工修正頁面`);
  }
  if (begins[0] >= ends[0]) {
    fail('region_marker_ambiguous', '匯出範圍標記順序錯誤（end 在 begin 之前），拒絕寫入；請人工修正頁面');
  }
  // Nested foreign region markers inside the selected region mean malformed
  // provisioning: replacing the outer region would silently destroy another
  // managed region's boundaries. Refuse before any write.
  for (let i = begins[0] + 1; i < ends[0]; i++) {
    if (REGION_MARKER_PATTERN.test(lines[i])) {
      fail('region_marker_ambiguous', '匯出範圍內出現巢狀的範圍標記，可能是錯誤的佈建；拒絕寫入，請人工修正頁面');
    }
  }
  const endLineEnd = lines.slice(0, ends[0] + 1).join('\n').length;
  const exact = md.slice(lines.slice(0, begins[0]).join('\n').length + (begins[0] ? 1 : 0), endLineEnd);
  const inner = exactInner(lines.slice(begins[0] + 1, ends[0]).join('\n'));
  return { exact, inner, beginLine: begins[0], endLine: ends[0], bounded: begins[0] > 0 && ends[0] < lines.length - 1 };
}

export function renderManagedRegion(regionId, innerMarkdown) {
  return `${beginMarker(regionId)}\n\n${exactInner(innerMarkdown)}\n\n${endMarker(regionId)}`;
}

// ---- Phase 4.1 audio review gate ----

// Outward publication is gated by meeting-audio-review.js (shared helper owned by
// server/ReviewLifecycle): gateFlags checks owner section approvals bound to the
// live audio file hashes, plus per-target decisions bound to the verification run
// and transcript. The exporter computes audio hashes itself from the snapshot
// files and never trusts arbitrary client-written manualReview blobs.
import { gateFlags } from './meeting-audio-review.js';

// Independently hashes the meeting's audio files inside the snapshot directory.
// Basename-only, regular files, no symlinks: anything unreadable or unexpected
// is omitted, which makes the gate block rather than pass on unverifiable audio.
export function computeAudioHashes(meeting, snapshotDir) {
  const hashes = {};
  const sections = Array.isArray(meeting?.sections) ? meeting.sections : [];
  for (const section of sections) {
    if (!section || typeof section.file !== 'string' || !section.file) continue;
    try {
      const file = path.join(snapshotDir, path.basename(section.file));
      const st = fs.lstatSync(file);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      hashes[section.id] = sha256(fs.readFileSync(file));
    } catch { /* missing file -> no hash -> gate blocks */ }
  }
  return hashes;
}

// Legacy (unbound) audioVerification: statuses other than agreement/not_required
// — or any outstanding uncertainty — block export and require reprocessing; the
// old free-form manualReview is no longer trusted. Bound verifications (runId +
// meetingId + audioHashes) defer target resolution to gateFlags decisions, but
// their binding to this meeting and this summary run is verified here.
function audioGateFailure(meeting, audioHashes) {
  const verification = meeting.audioVerification;
  const legacyFlags = [];
  if (verification != null) {
    if (typeof verification !== 'object' || Array.isArray(verification)) {
      legacyFlags.push('audioVerification 格式錯誤');
    } else if (typeof verification.runId !== 'string' || typeof verification.meetingId !== 'string') {
      // Legacy unbound verification: the shared helper trusts only evidence-bound
      // decisions, so an explicit unresolved legacy outcome blocks export here.
      // Reprocessing produces the bound schema; arbitrary manualReview is never trusted.
      const status = verification.status;
      if (status !== 'agreement' && status !== 'not_required') {
        legacyFlags.push(`音檔檢視狀態是 ${String(status)}，需要重新處理並完成人工複核`);
      }
      if (Array.isArray(verification.uncertainties) && verification.uncertainties.some(u => String(u ?? '').trim())) {
        legacyFlags.push('音檔檢視有未解決的不確定項目，需要重新處理');
      }
    } else if (verification.runId !== meeting.summaryRunId) {
      // Bound schema: the verification must belong to the exact run that produced
      // the summary being exported; the helper binds decisions to the verification
      // run itself, but nothing there ties it to summaryRunId.
      legacyFlags.push('音檔檢視不是這次摘要的處理 run，請重新處理');
    }
  }
  const flags = [...legacyFlags, ...gateFlags(meeting, { audioHashes })];
  return flags.length ? { message: `音檔複核未完成，拒絕匯出：${flags.join('；')}`, flags } : null;
}

export function loadMeetingSnapshot(snapshotPath) {
  if (!snapshotPath) fail('missing_path', '需要提供會議 snapshot 目錄或 meeting.json 路徑');
  const file = snapshotPath.endsWith('.json') ? snapshotPath : path.join(snapshotPath, 'meeting.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    fail('snapshot_missing', `找不到會議 snapshot：${file}`);
  }
  let meeting;
  try {
    meeting = JSON.parse(raw);
  } catch (e) {
    fail('invalid_json', `meeting.json 不是合法 JSON：${e.message}`);
  }
  return { meeting, file: path.resolve(file) };
}

// Agreed validation schema: validation is { status: 'pass'|'review'|'unavailable',
// findings: [...], claims: [...] }. This fallback only fires when an object exists but
// does not follow that schema, conservatively treating any non-empty findings-like
// array as a review finding.
export function validationFlags(validation, v = validation, out = []) {
  if (!v || typeof v !== 'object') return out;
  if (Array.isArray(v)) {
    for (const item of v) validationFlags(validation, item, out);
    return out;
  }
  for (const [key, val] of Object.entries(v)) {
    if (Array.isArray(val) && val.length && /flag|finding|issue|unsupported|uncertain|warning/i.test(key)) {
      out.push(...val.map(item => `${key}: ${typeof item === 'string' ? item : JSON.stringify(item)}`));
    } else if (typeof val === 'object' && val) {
      validationFlags(validation, val, out);
    }
  }
  return out;
}

// Rejects missing, stale, invalid, unvalidated or flagged summaries. A summary only
// leaves this machine when the meeting is done, the summary is current, carries a
// summaryRunId, passed the agreed validation schema with status 'pass' — or 'review'
// with zero findings — or the operator deliberately confirmed manual review
// (allowFlagged). 'unavailable' or missing validation is never exportable.
// audioHashes: independently computed snapshot audio hashes (see computeAudioHashes).
export function validateMeeting(meeting, { allowFlagged = false, audioHashes } = {}) {
  if (!meeting || typeof meeting !== 'object' || Array.isArray(meeting)) fail('invalid_schema', '會議 snapshot 格式錯誤：不是會議物件');
  const problems = [];
  if (typeof meeting.id !== 'string' || !meeting.id) problems.push('缺少 id');
  if (typeof meeting.summary !== 'string' || !meeting.summary.trim()) problems.push('沒有摘要');
  if (problems.length) fail('invalid_schema', `會議 snapshot 格式錯誤：${problems.join('；')}`);
  if (meeting.deletedAt) fail('meeting_deleted', '會議在垃圾桶裡，拒絕匯出');
  if (meeting.status !== 'done') fail('not_done', `會議狀態是 ${meeting.status ?? '未知'}，處理完成（done）後才能匯出`);
  if (meeting.summaryStale) fail('summary_stale', '摘要之後逐字稿或筆記有變更，摘要已過期；請重新產生摘要再匯出');
  const missingSections = REQUIRED_SECTIONS.filter(s => !meeting.summary.includes(s));
  if (missingSections.length) fail('invalid_schema', `摘要缺少必要段落：${missingSections.join('、')}`);
  if (typeof meeting.summaryRunId !== 'string' || !meeting.summaryRunId) {
    fail('invalid_schema', '缺少 summaryRunId，無法確認摘要來自哪一次處理，拒絕匯出');
  }
  if (REGION_MARKER_PATTERN.test(meeting.summary)) {
    fail('invalid_schema', '摘要含有匯出範圍標記文字，會破壞範圍掃描，拒絕匯出');
  }
  const v = meeting.validation;
  if (!v || typeof v !== 'object') fail('unvalidated', '摘要沒有檢驗結果，拒絕匯出；請重新處理會議');
  if (v.status === 'unavailable') fail('unvalidated', '摘要檢驗 unavailable，無法確認內容有依據，拒絕匯出（人工檢視不能取代檢驗）');
  let findings;
  if (Array.isArray(v.findings)) {
    if (v.status !== 'pass' && v.status !== 'review') fail('invalid_schema', `validation.status 是未知的 ${v.status}，拒絕匯出`);
    findings = v.findings.map(f => typeof f === 'string' ? f : JSON.stringify(f));
  } else {
    // shortcut: pre-schema objects fall back to the conservative recursive scan; drop
    // this branch once every stored meeting carries the agreed validation shape.
    findings = validationFlags(v);
  }
  if (findings.length && !allowFlagged) {
    fail('summary_flagged', `摘要檢查有 ${findings.length} 項標記，需要人工檢視；確認內容無誤後加 --reviewed 匯出`, { flags: findings });
  }
  const audio = audioGateFailure(meeting, audioHashes ?? {});
  if (audio) fail('audio_review_required', audio.message, { flags: audio.flags });
  return { flags: findings, flaggedButAllowed: findings.length > 0 };
}

// ---- Markdown hashing ----

export function sha256(input) {
  return crypto.createHash('sha256').update(input, typeof input === 'string' ? 'utf8' : undefined).digest('hex');
}

// Notion re-serializes markdown, so exact string equality is too strict for the no-op
// comparison. Normalization: strip trailing whitespace per line, collapse blank runs,
// trim the ends. Documented limit: formatting-level differences inside a line
// (e.g. list marker style) still count as different content and cause a rewrite.
export function normalizedMarkdown(md) {
  return String(md ?? '').replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

// Ownership and readback digests are computed on the EXACT interior text: only the
// structural wrapper padding (leading/trailing blank lines around the content) is
// stripped. Everything inside — trailing whitespace for hard breaks, indentation,
// blank runs inside code blocks — is significant and must round-trip byte-for-byte.
// shortcut: Notion v2 markdown canonicalization inside lines (e.g. list spacing) is
// not modeled; an unexpected serializer difference surfaces as write_uncertain for
// manual review rather than silent acceptance — upgrade to a full canonicalizer if
// live sandbox evidence shows systematic re-serialization.
export function exactInner(inner) {
  const lines = String(inner ?? '').split('\n');
  let start = 0, end = lines.length;
  while (start < end && lines[start].trim() === '') start++;
  while (end > start && lines[end - 1].trim() === '') end--;
  return lines.slice(start, end).join('\n');
}
const innerHash = inner => sha256(exactInner(inner));

// The exported body: the already-rendered summary Markdown plus a trailing evidence
// reference. The reference carries only the opaque meeting UUID and the processing
// run id — never a title, a local path, a user name or any transcript content.
export function renderExportMarkdown(meeting) {
  return `${meeting.summary.trim()}\n\n---\n\n> 來源：notion-meetings 會議 \`${meeting.id}\`，摘要處理 \`${meeting.summaryRunId}\`\n`;
}

// ---- Notion API client (https://api.notion.com only) ----

async function notionRequest(fetchFn, token, method, pageId, body, timeoutMs) {
  const controller = new AbortController();
  const started = Date.now();
  // The timeout covers the whole request including reading the response body, not just headers.
  const work = (async () => {
    const res = await fetchFn(`${API_ORIGIN}/v1/pages/${encodeURIComponent(pageId)}/markdown${method === 'GET' ? '?markdown_version=v2' : ''}`, {
      method,
      signal: controller.signal,
      redirect: 'error', // a redirect away from api.notion.com must never be followed with the token
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': NOTION_VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    let json = null;
    try {
      json = await res.json();
    } catch { /* a non-JSON error body is still an error */ }
    return { res, json };
  })();
  const timeout = new Promise((_, reject) => {
    controller.timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    }, timeoutMs);
  });
  let outcome;
  try {
    outcome = await Promise.race([work, timeout]);
  } catch (e) {
    const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
    // A failed GET is read-only; a PATCH that never got a response is ambiguous — the
    // write may have applied server-side, so it is quarantined as uncertain.
    throw new ExportError(method === 'PATCH' ? 'write_uncertain' : 'read_failed',
      `${method} /v1/pages/{page}/markdown 連線失敗${timedOut ? `（逾時 ${timeoutMs}ms）` : ''}`,
      { timeout: timedOut });
  } finally {
    clearTimeout(controller.timer);
  }
  const { res, json } = outcome;
  const ms = Date.now() - started;
  if (!res.ok) {
    // Sanitized: only the upstream error code and HTTP status are kept; raw upstream
    // response bodies/messages are never forwarded.
    const notionCode = typeof json?.code === 'string' ? json.code : undefined;
    // Validation errors (4xx) mean nothing was written — update_content either matches
    // and replaces, or misses everything and validates out. 5xx/429 after a PATCH are
    // ambiguous and quarantined.
    const uncertain = method === 'PATCH' && (res.status >= 500 || res.status === 429);
    throw new ExportError(uncertain ? 'write_uncertain' : method === 'PATCH' ? 'write_rejected' : 'read_failed',
      `Notion ${method} 失敗（HTTP ${res.status}${notionCode ? ` ${notionCode}` : ''}）`,
      { status: res.status, notionCode, ms });
  }
  return { json, ms };
}

// Reads the full current markdown of an existing page. Refuses (page_too_large)
// truncated or unknown content and schema mismatches: a page we cannot fully
// compare is never written.
export async function readPageMarkdown({ pageId, token, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch, usage }) {
  const res = await notionRequest(fetchFn, token, 'GET', pageId, null, timeoutMs);
  if (usage) { usage.requests++; usage.ms += res.ms; }
  if (!res.json || res.json.object !== 'page_markdown' || typeof res.json.markdown !== 'string') {
    fail('schema_mismatch', 'GET markdown 回應不是 page_markdown 物件（API schema 可能已變更）');
  }
  if (res.json.truncated || (Array.isArray(res.json.unknown_block_ids) && res.json.unknown_block_ids.length)) {
    fail('page_too_large', '頁面內容被截斷或含未知區塊，無法安全比對與替換，拒絕寫入');
  }
  return { markdown: res.json.markdown, hash: sha256(normalizedMarkdown(res.json.markdown)) };
}

// ---- Per-target write journal (private permissions) ----
//
// One journal file per target page+region under <dataDir>/notion-export/ (mode
// 700, files mode 600, atomic tmp+rename). It records every write intent before
// the PATCH — including the persisted preimage markdown — the confirmed outcome,
// and a fingerprint the operator must quote to manually resolve a pending write.

const journalDirFor = dataDir => path.join(dataDir, 'notion-export');
const journalFileFor = (dataDir, pageId, regionId) =>
  path.join(journalDirFor(dataDir), `${sha256(`${pageId}:${regionId}`)}.json`);


// ---- Journal writer exclusion ----
// One writer per journal file at a time, across processes. The lock is an
// atomic wx-created file: if it exists the target is locked and the operator
// must remove it manually after checking no writer is alive — no automatic
// stealing and no in-process queueing, because a killed writer can leave a
// pending entry that must be resolved rather than overwritten blind.
function acquireJournalLock(journalFile) {
  fs.mkdirSync(path.dirname(journalFile), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(journalFile), 0o700); } catch { /* best effort on POSIX */ }
  const lockFile = `${journalFile}.lock`;
  try {
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
  } catch (e) {
    if (e.code === 'EEXIST') {
      fail('export_locked', '另一個寫入程序正在或曾經操作這個目標（lock 檔存在）。確認沒有進行中的匯出後，人工刪除 lock 檔再試：' + lockFile, { lockFile });
    }
    throw e;
  }
  return () => { try { fs.rmSync(lockFile); } catch { /* already gone */ } };
}

function loadJournal(dataDir, pageId, regionId) {
  const file = journalFileFor(dataDir, pageId, regionId);
  let journal;
  try {
    journal = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') fail('journal_corrupt', `匯出紀錄損毀，拒絕寫入；請人工檢視 ${file}`);
    journal = null;
  }
  if (!journal) {
    journal = { version: 1, pageId, regionId, state: { lastConfirmedInnerHash: null, at: null }, entries: [] };
  }
  if (!Array.isArray(journal.entries) || typeof journal.state !== 'object') {
    fail('journal_corrupt', `匯出紀錄格式錯誤，拒絕寫入；請人工檢視 ${file}`);
  }
  return { journal, file };
}

function saveJournal(file, journal) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try { fs.chmodSync(path.dirname(file), 0o700); } catch { /* best effort on POSIX */ }
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(journal, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
}

export function findPendingEntry(journal) {
  return journal.entries.find(e => e.status === 'pending') ?? null;
}

function newEntryId() {
  return `${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`;
}

function lastOutcome(entry) {
  return entry.outcome?.at(-1) ?? null;
}

function finalizeEntry(journal, entry, result, extra = {}) {
  entry.status = result;
  entry.outcome = [...(entry.outcome ?? []), { result, at: new Date().toISOString(), ...extra }];
  return entry;
}

function confirmState(journal, entry, innerHashValue) {
  journal.state = { lastConfirmedInnerHash: innerHashValue, at: new Date().toISOString(), entryId: entry?.id ?? null };
}

// Reconciles an uncertain write with a read-only GET. Only `applied` settles
// automatically; anything else stays pending for manual resolution — a preimage
// readback cannot prove a slow write never lands. Never issues a PATCH.
async function reconcileEntry({ entry, regionId, pageId, token, timeoutMs, fetchFn, usage }) {
  // Only the desired content auto-settles. Reading back the preimage does NOT prove
  // the write never applied: a slow PATCH can land after the reconciliation GET.
  // Anything but a confirmed applied state stays pending for manual resolution.
  let read;
  try {
    read = await readPageMarkdown({ pageId, token, timeoutMs, fetchFn, usage });
  } catch {
    return { result: 'pending', readback: 'unreadable' };
  }
  let innerHashValue;
  try {
    innerHashValue = innerHash(extractManagedRegion(read.markdown, regionId).inner);
  } catch {
    return { result: 'pending', readback: 'region_unreadable', pageHash: read.hash };
  }
  if (innerHashValue === entry.hashes.desiredInner) {
    return { result: 'applied', innerHash: innerHashValue };
  }
  if (innerHashValue === entry.hashes.preimageInner) {
    return { result: 'pending', readback: 'preimage', innerHash: innerHashValue };
  }
  return { result: 'pending', readback: 'unknown', innerHash: innerHashValue };
}

// Applies one exact update_content replacement of the managed region and
// confirms the returned page markdown. Throws ExportError write_rejected when
// Notion definitively refused (nothing changed), or write_uncertain when the
// outcome cannot be confirmed from the response.
async function patchRegion({ pageId, token, regionId, preimageExact, desiredRegion, desiredHash, timeoutMs, fetchFn, usage }) {
  const patched = await notionRequest(fetchFn, token, 'PATCH', pageId, {
    type: 'update_content',
    update_content: { content_updates: [{ old_str: `\n${preimageExact}\n`, new_str: `\n${desiredRegion}\n` }] },
    markdown_version: 'v2',
  }, timeoutMs);
  if (usage) { usage.requests++; usage.ms += patched.ms; }
  const after = patched.json;
  if (!after || after.object !== 'page_markdown' || typeof after.markdown !== 'string' || after.truncated || after.unknown_block_ids?.length) {
    throw new ExportError('write_uncertain', 'PATCH 回應不是 page_markdown 物件，無法確認寫入結果，請人工檢視頁面');
  }
  let actualInner;
  try {
    actualInner = innerHash(extractManagedRegion(after.markdown, regionId).inner);
  } catch {
    throw new ExportError('write_uncertain', 'PATCH 回應裡找不到完整的匯出範圍，無法確認寫入結果，請人工檢視頁面');
  }
  if (actualInner !== desiredHash) {
    throw new ExportError('write_uncertain', '寫入後範圍內容與送出的 markdown 不一致，請人工檢視頁面',
      { expected: desiredHash, actual: actualInner, warnings: after.warnings });
  }
  return { hash: actualInner, warnings: after.warnings ?? [] };
}

// Reads the managed region's inner markdown with the same read semantics.
export async function readRegionMarkdown({ pageId, token, regionId, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch, usage }) {
  const read = await readPageMarkdown({ pageId, token, timeoutMs, fetchFn, usage });
  const region = extractManagedRegion(read.markdown, regionId);
  return { inner: region.inner, exact: region.exact, hash: innerHash(region.inner) };
}

// ---- Data-transfer policy (static import — the module must exist) ----
import { assertDataTransfer as dataPolicyAssert } from './data-policy.js';
export let assertDataTransfer = dataPolicyAssert;
export function setAssertDataTransfer(fn) { assertDataTransfer = fn; } // test hook only

const defaultDataDir = () => path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');

// Export one validated meeting into the managed region of an existing Notion page.
//   snapshotPath  required local meeting snapshot dir or meeting.json path (explicit evidence source)
//   pageId        required existing Notion page id; pages are never created
//   token         Notion integration token (NOTION_API_TOKEN)
//   regionId      managed region id, default: the meeting id
//   timeoutMs     per-request timeout covering headers and body, default 30000; no retries
//   allowFlagged  operator's deliberate manual-review confirmation for flagged summaries
//   dataDir       meetings data dir for transmission-policy.json and the write journal
// Returns a result object; throws ExportError for refused or failed exports.
// Shared journaled region writer. Callers validate and render `innerMarkdown`
// from a trusted source before anything reaches this function; it owns pending
// resolution, the exact-match PATCH, reconciliation, ownership detection and
// noop detection. preconditionHash: when supplied, the write is refused unless
// the current region interior matches it exactly (sandbox predecessor chaining).
async function journaledRegionWrite({
  pageId, token, regionId, innerMarkdown, desiredEvidence = {}, intent = 'export',
  preconditionHash = null, dataRoot, timeoutMs, fetchFn, usage, flaggedButAllowed,
}) {
  assertRegionId(regionId);
  const { journal, file: journalFile } = loadJournal(dataRoot, pageId, regionId);
  const save = () => saveJournal(journalFile, journal);
  const desiredHash = innerHash(innerMarkdown);
  const desiredRegion = renderManagedRegion(regionId, innerMarkdown);

  let pending = findPendingEntry(journal);
  if (pending) {
    const reconciliation = await reconcileEntry({ entry: pending, regionId, pageId, token, timeoutMs, fetchFn, usage });
    if (reconciliation.result === 'pending') {
      save();
      fail('export_pending',
        '前一次寫入結果不明，已停止對這個目標的寫入。人工開啟頁面確認實際內容後，用 --resolve 加上 '
        + `journal ${pending.id}、fingerprint ${pending.fingerprint}、讀回雜湊與人工判定（applied/external）解除`,
        { journalId: pending.id, fingerprint: pending.fingerprint, readback: reconciliation.readback,
          readbackHash: reconciliation.innerHash ?? null });
    }
    finalizeEntry(journal, pending, 'applied', { innerHash: reconciliation.innerHash });
    confirmState(journal, pending, reconciliation.innerHash);
    save();
    if (pending.hashes.desiredInner === desiredHash) {
      return { status: 'noop', reconciliation: 'applied_late', pageId, regionId,
        sha256: desiredHash, usage, message: '前一次寫入已確認生效，內容與這次內容一致，未再寫入', ...desiredEvidence };
    }
    // The late write is final but differs from what is requested now. Never chain
    // another write silently on top of a reconciled surprise: the operator reviews
    // once, then re-runs deliberately (the next run no longer reconciles).
    fail('prior_reconciled',
      '前一次不確定的寫入經讀回確認已生效，但內容與這次要寫的不同。請人工確認頁面後再次執行。',
      { journalId: pending.id, appliedHash: pending.hashes.desiredInner, requestedHash: desiredHash, ...desiredEvidence });
  }

  // Pre-write read: locate the exact region, detect noop, precondition and foreign content.
  const before = await readPageMarkdown({ pageId, token, timeoutMs, fetchFn, usage });
  const region = extractManagedRegion(before.markdown, regionId);
  const preimageHash = innerHash(region.inner);
  if (preconditionHash != null && preimageHash !== preconditionHash) {
    fail('precondition_mismatch', '範圍內容與預期的前一版不符，可能有外部編輯或順序錯誤；停止寫入', {
      expected: preconditionHash, actual: preimageHash });
  }
  const owned = journal.state.lastConfirmedInnerHash;
  if (owned != null && preimageHash !== owned) {
    fail('external_content', '範圍內容與最後確認的寫入不符，可能被外部編輯；確認內容可覆蓋後用 --adopt 重新認領，或人工還原', {
      expected: owned, actual: preimageHash, journalId: journal.state.entryId });
  }
  if (owned == null && !journal.state.adopted && region.inner.trim() !== '') {
    fail('external_content', '範圍內已有非本工具寫入的內容；確認可覆蓋後用 --adopt 認領這個範圍', {
      actual: preimageHash });
  }
  if (preimageHash === desiredHash) {
    return { status: 'noop', pageId, regionId, sha256: desiredHash, usage,
      message: '範圍內容已與內容一致，未寫入', ...desiredEvidence };
  }
  if (!region.bounded) fail('region_unbounded', '標記之前和之後都須保留獨立區塊，才能安全寫入');
  if (journal.entries.some(e => e.status === 'resolved_external' && e.hashes.preimageInner === desiredHash)) {
    fail('preimage_reuse', '此內容會還原一筆結果未明的舊寫入前版本，晚到的請求仍可能改寫它');
  }

  // Journal the intent — preimage persisted — before any PATCH.
  const entry = {
    id: newEntryId(), fingerprint: crypto.randomBytes(8).toString('hex'),
    at: new Date().toISOString(), intent,
    ...desiredEvidence,
    preimage: { markdown: before.markdown, normalizedHash: before.hash, innerHash: preimageHash },
    hashes: { preimageInner: preimageHash, desiredInner: desiredHash },
    status: 'pending', outcome: [],
  };
  journal.entries.push(entry);
  save();

  let written;
  try {
    written = await patchRegion({ pageId, token, regionId, preimageExact: region.exact, desiredRegion, desiredHash, timeoutMs, fetchFn, usage });
  } catch (e) {
    if (!(e instanceof ExportError)) throw e;
    if (e.code === 'write_rejected') {
      // Definitive refusal: nothing was written, safe to retry after fixing the cause.
      finalizeEntry(journal, entry, 'rejected', { status: e.status, notionCode: e.notionCode });
      save();
      throw e;
    }
    // Uncertain: reconcile with a read-only GET. Only a confirmed applied state
    // settles automatically; everything else stays pending — a preimage readback
    // cannot prove the slow write never lands, so there is no automatic retry.
    const reconciliation = await reconcileEntry({ entry, regionId, pageId, token, timeoutMs, fetchFn, usage });
    if (reconciliation.result === 'applied') {
      finalizeEntry(journal, entry, 'applied', { innerHash: reconciliation.innerHash });
      confirmState(journal, entry, reconciliation.innerHash);
    }
    save();
    if (reconciliation.result !== 'applied') {
      e.message += '；寫入狀態無法客觀確認，這個目標已鎖定，人工確認後用 --resolve 解除';
    }
    e.reconciliation = reconciliation.result;
    e.journalId = entry.id;
    e.fingerprint = entry.fingerprint;
    if (reconciliation.innerHash) e.readbackHash = reconciliation.innerHash;
    throw e;
  }

  finalizeEntry(journal, entry, 'applied', { innerHash: written.hash });
  confirmState(journal, entry, written.hash);
  save();
  return {
    status: 'written', pageId, regionId, sha256: written.hash, usage,
    warnings: written.warnings, entryId: entry.id,
    message: '已用 update_content 精確替換匯出範圍，並比對 SHA-256 確認寫入結果',
    flaggedButAllowed: flaggedButAllowed || undefined,
    ...desiredEvidence,
  };
}

async function exportMeetingToNotionLocked({
  snapshotPath, pageId, token, timeoutMs = DEFAULT_TIMEOUT_MS, dataDir,
  regionId: regionOverride, allowFlagged = false, fetchFn = globalThis.fetch,
}) {
  if (!pageId) fail('missing_page', '需要提供既有 Notion page id（--page）；這支工具不會建立頁面');
  if (!token) fail('missing_token', '需要 NOTION_API_TOKEN');
  const { meeting, file } = loadMeetingSnapshot(snapshotPath);
  const regionId = assertRegionId(regionOverride ?? meeting.id ?? '');
  const audioHashes = computeAudioHashes(meeting, path.dirname(file));
  // Mandatory: every meeting export validates and renders from the real snapshot.
  // There is no validate:false or caller-supplied content bypass on this path.
  const check = validateMeeting(meeting, { allowFlagged, audioHashes });
  const inner = renderExportMarkdown(meeting);
  const dataRoot = dataDir ?? defaultDataDir();
  const usage = { requests: 0, ms: 0 };

  // Policy gate precedes any network use of the token, writes included.
  await assertDataTransfer('notion', API_ORIGIN, dataRoot);

  const result = await journaledRegionWrite({
    pageId, token, regionId, innerMarkdown: inner,
    desiredEvidence: { meetingId: meeting.id, summaryRunId: meeting.summaryRunId },
    intent: 'export', dataRoot, timeoutMs, fetchFn, usage,
    flaggedButAllowed: check.flaggedButAllowed,
  });
  return { ...result, meeting: meeting.id };
}

// Journaled managed-region write used by the sandbox validation tool: exactly the
// same journal, lock, preimage, reconciliation and pending semantics as the meeting
// export. Content is caller-supplied synthetic validation text — never meeting
// data — and the caller chains each step with preconditionHash so an unexpected
// predecessor refuses before any PATCH.
export async function writeManagedRegionJournaled({
  pageId, token, regionId, innerMarkdown, preconditionHash = null, dataDir, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch,
}) {
  assertRegionId(regionId);
  if (!pageId) fail('missing_page', '需要提供既有 Notion page id');
  if (!token) fail('missing_token', '需要 NOTION_API_TOKEN');
  if (REGION_MARKER_PATTERN.test(innerMarkdown)) {
    fail('invalid_schema', '寫入內容不得含有匯出範圍標記文字');
  }
  const dataRoot = dataDir ?? defaultDataDir();
  await assertDataTransfer('notion', API_ORIGIN, dataRoot);
  const journalFile = journalFileFor(dataRoot, pageId, regionId);
  const releaseLock = acquireJournalLock(journalFile);
  try {
    const usage = { requests: 0, ms: 0 };
    return await journaledRegionWrite({
      pageId, token, regionId, innerMarkdown, preconditionHash,
      desiredEvidence: {}, intent: 'sandbox', dataRoot, timeoutMs, fetchFn, usage,
    });
  } finally {
    releaseLock();
  }
}

// Reads the exact interior hash of the managed region — the value callers chain
// as preconditionHash and operators quote as readback evidence.
export async function readRegionHash({ pageId, token, regionId, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch, usage }) {
  const region = await readRegionMarkdown({ pageId, token, regionId, timeoutMs, fetchFn, usage });
  return { hash: region.hash, inner: region.inner };
}

// Public export entry: holds the cross-process journal writer lock for the whole
// export so two writers can never interleave PATCHes against the same target.
// Note: Notion documents no page-level atomic compare-and-swap — the lock only
// covers writers of this tool; a concurrent human edit remains detectable via
// the exact old_str match and the journal, never prevented.
export async function exportMeetingToNotion(opts) {
  const dataRoot = opts.dataDir ?? defaultDataDir();
  // The region id defaults to the meeting id, which requires loading the snapshot;
  // do it here once for the lock key only — validation still happens inside.
  const { meeting } = loadMeetingSnapshot(opts.snapshotPath);
  const regionId = String(opts.regionId ?? meeting.id ?? '');
  const journalFile = journalFileFor(dataRoot, opts.pageId ?? '', regionId);
  const releaseLock = acquireJournalLock(journalFile);
  try {
    return await exportMeetingToNotionLocked(opts);
  } finally {
    releaseLock();
  }
}

// Manual resolution of a pending write. Read-only against Notion: it GETs the
// page, classifies the current region content against the journaled hashes, and
// records the operator's decision. The fingerprint must match the pending entry
// exactly — it is the proof the operator read the journal. Never sends a PATCH.
export async function resolveNotionExport({
  journalId, fingerprint, readbackHash, outcome, token, dataDir, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch,
}) {
  if (!token) fail('missing_token', '需要 NOTION_API_TOKEN');
  if (!fingerprint || typeof fingerprint !== 'string') fail('missing_fingerprint', '解除鎖定需要日誌裡的 fingerprint');
  if (!/^[0-9a-f]{64}$/.test(String(readbackHash ?? ''))) {
    fail('missing_readback', '解除鎖定需要人工讀回頁面後提供的 64 位十六進位 readback hash（--readback-hash），不接受省略');
  }
  if (!['applied', 'external'].includes(outcome)) {
    fail('missing_outcome', '解除鎖定需要人工判定 --outcome applied|external。頁面仍是寫入前內容不代表寫入未生效（晚到的 PATCH 可能之後落地）：請先在頁面人工修改範圍內容作廢舊寫入，再以 external 解除');
  }
  const dataRoot = dataDir ?? defaultDataDir();
  // Policy gate precedes any network use, same as the export path.
  await assertDataTransfer('notion', API_ORIGIN, dataRoot);
  let dir;
  try {
    dir = fs.readdirSync(journalDirFor(dataRoot));
  } catch {
    fail('journal_missing', '沒有任何匯出日誌');
  }
  // Locate the journal file first, then hold the writer lock for the whole
  // read-verify-write sequence so no export can interleave a PATCH meanwhile.
  let targetFile = null;
  for (const name of dir.filter(n => n.endsWith('.json'))) {
    const file = path.join(journalDirFor(dataRoot), name);
    let probe;
    try { probe = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    if ((probe.entries ?? []).some(e => e.id === journalId)) { targetFile = file; break; }
  }
  if (!targetFile) fail('journal_missing', `找不到日誌 ${journalId}`);
  const releaseLock = acquireJournalLock(targetFile);
  try {
    const journal = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    const file = targetFile;
    const entry = (journal.entries ?? []).find(e => e.id === journalId);
    if (!entry) fail('journal_missing', `找不到日誌 ${journalId}`);
    if (entry.status !== 'pending') {
      fail('not_pending', `日誌 ${journalId} 不是待確認狀態（${entry.status}）`);
    }
    if (entry.fingerprint !== fingerprint) {
      fail('fingerprint_mismatch', 'fingerprint 與日誌不符，拒絕解除鎖定');
    }
    // Fresh read-only evidence: the operator-supplied readback hash must match a
    // live GET taken now. Never writes; manual resolution is the unlock, not a repair.
    const usage = { requests: 0, ms: 0 };
    const read = await readPageMarkdown({ pageId: journal.pageId, token, timeoutMs, fetchFn, usage });
    let currentHash = null;
    try {
      currentHash = innerHash(extractManagedRegion(read.markdown, journal.regionId).inner);
    } catch {
      fail('readback_unreadable', '頁面的匯出範圍標記無法讀取，請人工修復頁面後再解除鎖定');
    }
    if (currentHash !== readbackHash) {
      fail('readback_mismatch', '提供的 readback hash 與頁面目前內容不符；請重新讀回頁面再解除', {
        expected: currentHash, actual: readbackHash });
    }
    // Operator judgment must be corroborated by the objective evidence: applied
    // only when the readback is exactly the desired content. Anything else is
    // external drift and requires the external outcome — there is no not_applied
    // escape, because an unchanged preimage cannot rule out a late-arriving write.
    if (outcome === 'applied' && readbackHash !== entry.hashes.desiredInner) {
      fail('outcome_inconsistent', '頁面內容不是這次寫入的內容，不能判定為 applied', { readbackHash });
    }
    if (outcome === 'external') {
      const old = extractManagedRegion(entry.preimage.markdown, journal.regionId).exact;
      if (read.markdown.replace(/\r\n/g, '\n').includes(old)) {
        fail('outcome_inconsistent', '舊寫入的比對內容仍存在，請先由頁面擁有者修改該範圍，再以 external 結案');
      }
    }
    finalizeEntry(journal, entry, `resolved_${outcome}`, {
      innerHash: readbackHash, resolvedBy: 'manual', fingerprint, outcome,
      matchesDesired: readbackHash === entry.hashes.desiredInner,
      matchesPreimage: readbackHash === entry.hashes.preimageInner,
    });
    confirmState(journal, entry, readbackHash);
    saveJournal(file, journal);
    return {
      status: 'resolved', resolution: outcome, journalId, pageId: journal.pageId,
      regionId: journal.regionId, readbackHash, usage,
      consistent: {
        desired: readbackHash === entry.hashes.desiredInner,
        preimage: readbackHash === entry.hashes.preimageInner,
      },
      message: outcome === 'applied'
        ? '已依人工確認記錄為 applied；重跑匯出會是 noop 或接續更新'
        : '已依人工確認記錄為 external；之後匯出會把目前內容視為受管基線，請確認頁面內容正確',
    };
  } finally {
    releaseLock();
  }
}

// Operator adoption of foreign region content: records that the current region
// content is accepted as the managed baseline, so the next export may replace it.
// Purely local — no network use.
export async function adoptNotionRegion({ pageId, regionId, dataDir, readbackHash, token, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch }) {
  assertRegionId(regionId);
  if (!pageId) fail('missing_page', '需要提供既有 Notion page id（--page）');
  if (!/^[0-9a-f]{64}$/.test(String(readbackHash ?? ''))) {
    fail('missing_readback', '認領需要人工讀回頁面後提供的範圍內容 SHA-256（--readback-hash）；先確認內容再認領');
  }
  const dataRoot = dataDir ?? defaultDataDir();
  // Policy gate precedes any network use, same as the export path.
  await assertDataTransfer('notion', API_ORIGIN, dataRoot);
  const journalFile = journalFileFor(dataRoot, pageId, regionId);
  const releaseLock = acquireJournalLock(journalFile);
  try {
    // Loaded inside the lock: another writer's state can never be overwritten.
    const { journal, file } = loadJournal(dataRoot, pageId, regionId);
    if (findPendingEntry(journal)) {
      fail('export_pending', '有前一次寫入結果不明，必須先 --resolve，不能用 --adopt 跳過');
    }
    // Live GET under the lock: the operator-supplied hash must match the exact
    // interior of the region right now, and that exact content becomes the
    // managed baseline — anything else later is detected as an external edit.
    const read = await readPageMarkdown({ pageId, token, timeoutMs, fetchFn });
    let currentHash = null;
    try {
      currentHash = innerHash(extractManagedRegion(read.markdown, regionId).inner);
    } catch {
      fail('readback_unreadable', '頁面的匯出範圍標記無法讀取，請人工修復頁面後再認領');
    }
    if (currentHash !== readbackHash) {
      fail('readback_mismatch', '提供的 readback hash 與頁面範圍目前內容不符；請重新讀回頁面再認領', {
        expected: currentHash, actual: readbackHash });
    }
    const entry = {
      id: newEntryId(), fingerprint: crypto.randomBytes(8).toString('hex'),
      at: new Date().toISOString(), intent: 'adopt',
      hashes: { adoptedInner: readbackHash },
      status: 'adopted', outcome: [{ result: 'adopted', at: new Date().toISOString(), innerHash: readbackHash }],
    };
    journal.entries.push(entry);
    journal.state = { lastConfirmedInnerHash: readbackHash, at: new Date().toISOString(), entryId: entry.id, adopted: true };
    saveJournal(file, journal);
    return { status: 'adopted', pageId, regionId, journalId: entry.id, readbackHash,
      message: '已認領範圍：範圍內目前內容已成為受管基線，下一次匯出會精確替換它' };
  } finally {
    releaseLock();
  }
}
