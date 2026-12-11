// Explicit one-shot export of a meeting's rendered Markdown summary to an existing,
// user-specified Notion page via the official markdown endpoints (GET/PATCH
// /v1/pages/{page_id}/markdown, replace_content, markdown_version v2,
// Notion-Version 2026-12-01 — the documented current version; schema verified
// against the official endpoint docs: response is a page_markdown object with
// markdown/truncated/unknown_block_ids, errors carry only code+message which we
// re-wrap without forwarding raw upstream bodies).
// Never creates pages and never runs automatically: only scripts/export-notion.js calls this.
// Production traffic goes to https://api.notion.com only (exact host, https, no redirects);
// tests inject fetchFn — there is no endpoint override or fallback.
//
// Write-reconciliation guarantees:
// - `replace_content` swaps the whole page body atomically, so a confirmed response can
//   never append or duplicate; repeated identical requests converge to the same content.
// - Before writing we GET the current page markdown and skip the write as `noop` when its
//   SHA-256 (normalized, see normalizedMarkdown) already matches the content to send.
// - Every write is confirm-after-write: the PATCH response returns the full post-update
//   page markdown, whose hash must match what was sent, otherwise the export is reported
//   as `uncertain` for manual review.
// - No automatic retry of any write. Timeouts and 5xx/429 after a PATCH may still have
//   applied server-side, so they are reported as `uncertain` and must be reconciled
//   manually (re-running the same command is safe: it becomes a `noop` once the content
//   landed).
//
// replace_content side effects the operator accepts with --replace:
// - the entire existing page body is destroyed and replaced, including manually written
//   content, unknown blocks the API cannot render, and any formatting the markdown
//   round-trip cannot represent;
// - Notion refuses deletion of child pages/databases unless allow_deleting_content is
//   set; we never set it, so such pages fail with validation_error instead of losing them;
// - a truncated page (truncated: true or unknown_block_ids present) is never replaced
//   because we cannot compare or confirm its full content.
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

// ---- Phase 3 audio review gate ----

// Outward publication is gated on unresolved audio review (docs/plans/
// audio-grounded-meeting-intelligence.md). Expected shape, written by server.js:
//   audioVerification: {
//     status: 'agreement' | 'not_required' | 'needs_review' | 'pending',
//     uncertainties: string[],            // optional; non-empty blocks export
//     manualReview: {                     // written only by server.js after an
//       reviewedBy: '<authenticated user id>',   // authenticated owner listened
//       reviewedAt: '<ISO timestamp>',
//       evidence: string[]                // transcript segment + speaker + timestamp
//     }
//   }
// Model agreement is never 'verified': it is 'agreement', and it only passes when
// there is no disagreement/unavailable outcome and no outstanding uncertainties.
// 'not_required' covers meetings with no detected audio risks. 'needs_review',
// 'pending' and unknown statuses are blocked. --reviewed never substitutes for
// audio review; the only override is a manualReview bound to this snapshot
// (written by server.js) with reviewedBy, reviewedAt and evidence.
// Legacy Phase 2 meetings carry no audioVerification and keep the old workflow.
function audioReviewFlags(audioVerification) {
  if (audioVerification == null) return null; // legacy Phase 2 snapshot: no gate
  if (typeof audioVerification !== 'object' || Array.isArray(audioVerification)) {
    return ['audioVerification 格式錯誤'];
  }
  const flags = [];
  const status = audioVerification.status;
  if (status !== 'agreement' && status !== 'not_required') {
    flags.push(status === 'needs_review' || status === 'pending'
      ? `音檔檢視狀態是 ${status}，需要人工聽過音檔確認`
      : `音檔檢視狀態是未知的 ${String(status)}，保守起見拒絕匯出`);
  }
  const uncertainties = audioVerification.uncertainties;
  if (Array.isArray(uncertainties) && uncertainties.some(u => String(u ?? '').trim())) {
    flags.push(`音檔檢視有 ${uncertainties.filter(u => String(u ?? '').trim()).length} 項不確定`);
  }
  return flags;
}

// A manual review counts only when it is bound to this snapshot by server.js:
// reviewedBy (authenticated owner), an ISO reviewedAt and at least one non-empty
// evidence string (transcript segment, speaker, timestamp checked against the clip).
function hasEvidenceBackedManualReview(audioVerification) {
  const review = audioVerification?.manualReview;
  if (!review || typeof review !== 'object' || Array.isArray(review)) return false;
  if (typeof review.reviewedBy !== 'string' || !review.reviewedBy.trim()) return false;
  if (!review.reviewedAt || Number.isNaN(Date.parse(review.reviewedAt))) return false;
  return Array.isArray(review.evidence) && review.evidence.some(e => typeof e === 'string' && e.trim());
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
export function validateMeeting(meeting, { allowFlagged = false } = {}) {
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
  const audio = audioReviewFlags(meeting.audioVerification);
  if (audio && audio.length && !hasEvidenceBackedManualReview(meeting.audioVerification)) {
    fail('audio_review_required', `音檔檢視未完成，拒絕匯出：${audio.join('；')}。請人工聽過音檔片段、確認逐字稿與摘要後再匯出`, { flags: audio });
  }
  return { flags: findings, flaggedButAllowed: findings.length > 0 };
}

// ---- Markdown rendering ----

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// Notion re-serializes markdown, so exact string equality is too strict for the no-op
// comparison. Normalization: strip trailing whitespace per line, collapse blank runs,
// trim the ends. Documented limit: formatting-level differences inside a line
// (e.g. list marker style) still count as different content and cause a rewrite.
export function normalizedMarkdown(md) {
  return String(md ?? '').replace(/\r\n/g, '\n').split('\n').map(l => l.trimEnd()).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
}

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
    // Validation errors (4xx) are rejected before anything is written; 5xx/429 after a
    // PATCH are ambiguous and quarantined.
    const uncertain = method === 'PATCH' && (res.status >= 500 || res.status === 429);
    throw new ExportError(uncertain ? 'write_uncertain' : method === 'PATCH' ? 'write_rejected' : 'read_failed',
      `Notion ${method} 失敗（HTTP ${res.status}${notionCode ? ` ${notionCode}` : ''}）`,
      { status: res.status, notionCode, ms });
  }
  return { json, ms };
}

// Reads the full current markdown of an existing page. Refuses (page_too_large)
// truncated or unknown content and schema mismatches: a page we cannot fully
// compare is never written. Exported for the sandbox validation tool.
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

// Writes raw markdown with replace_content and confirms the returned page content
// hash matches what was sent. Anything unconfirmable is quarantined as
// write_uncertain. Exported for the sandbox validation tool's intentional update
// and verified rollback; exportMeetingToNotion uses the same path.
export async function writePageMarkdown({ pageId, token, markdown, timeoutMs = DEFAULT_TIMEOUT_MS, fetchFn = globalThis.fetch, usage }) {
  const patched = await notionRequest(fetchFn, token, 'PATCH', pageId, {
    type: 'replace_content',
    replace_content: { new_str: markdown },
    markdown_version: 'v2',
  }, timeoutMs);
  if (usage) { usage.requests++; usage.ms += patched.ms; }
  const after = patched.json;
  const hash = sha256(normalizedMarkdown(markdown));
  if (!after || after.object !== 'page_markdown' || typeof after.markdown !== 'string') {
    throw new ExportError('write_uncertain', 'PATCH 回應不是 page_markdown 物件，無法確認寫入結果，請人工檢視頁面',
      { pageId, sha256: hash });
  }
  const afterHash = sha256(normalizedMarkdown(after.markdown));
  if (afterHash !== hash) {
    throw new ExportError('write_uncertain', '寫入後頁面內容與送出的 markdown 不一致，請人工檢視頁面再決定是否重跑',
      { pageId, expected: hash, actual: afterHash, warnings: after.warnings });
  }
  return { hash: afterHash, warnings: after.warnings ?? [] };
}

// Data-transfer policy (data-policy.js, static import — the module must exist):
// exported mutable so tests can observe that the check runs before any network use.
import { assertDataTransfer as dataPolicyAssert } from './data-policy.js';
export let assertDataTransfer = dataPolicyAssert;
export function setAssertDataTransfer(fn) { assertDataTransfer = fn; } // test hook only


// Export one validated meeting to an existing Notion page. Options:
//   snapshotPath  required local meeting snapshot dir or meeting.json path (explicit evidence source)
//   pageId        required existing Notion page id; pages are never created
//   token         Notion integration token (NOTION_API_TOKEN)
//   allowReplace  operator opt-in: the target page's existing content will be destroyed
//   timeoutMs     per-request timeout covering headers and body, default 30000; no retries
//   allowFlagged  operator's deliberate manual-review confirmation for flagged summaries
//   dataDir       meetings data dir for transmission-policy.json (default: repo ./data)
// Returns a result object; throws ExportError for refused or failed exports.
export async function exportMeetingToNotion({
  snapshotPath, pageId, token, timeoutMs = DEFAULT_TIMEOUT_MS, dataDir,
  allowReplace = false, allowFlagged = false, fetchFn = globalThis.fetch,
}) {
  if (!allowReplace) {
    fail('replace_not_confirmed', 'replace_content 會整頁取代目標頁現有內容；確認後加 --replace 再執行');
  }
  if (!pageId) fail('missing_page', '需要提供既有 Notion page id（--page）；這支工具不會建立頁面');
  if (!token) fail('missing_token', '需要 NOTION_API_TOKEN');
  const { meeting } = loadMeetingSnapshot(snapshotPath);
  const check = validateMeeting(meeting, { allowFlagged });
  const markdown = renderExportMarkdown(meeting);
  const hash = sha256(normalizedMarkdown(markdown));
  const usage = { requests: 0, ms: 0 };

  // Policy gate precedes any network use of the token, writes included.
  await assertDataTransfer('notion', API_ORIGIN, dataDir ?? path.join(path.dirname(fileURLToPath(import.meta.url)), 'data'));

  // Pre-write read: skip as no-op when the page already carries exactly this content.
  const before = await readPageMarkdown({ pageId, token, timeoutMs, fetchFn, usage });
  if (before.hash === hash) {
    return { status: 'noop', meeting: meeting.id, pageId, sha256: hash, usage,
      message: '頁面內容已與摘要一致，未寫入' };
  }

  const written = await writePageMarkdown({ pageId, token, markdown, timeoutMs, fetchFn, usage });
  return {
    status: 'written', meeting: meeting.id, pageId, sha256: written.hash, usage,
    warnings: written.warnings,
    message: '已用 replace_content 整頁替換，並比對 SHA-256 確認寫入結果',
    flaggedButAllowed: check.flaggedButAllowed || undefined,
  };
}
