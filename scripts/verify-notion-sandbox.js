#!/usr/bin/env node
// Rerunnable live validation of the Notion managed-region write path against ONE
// dedicated, explicitly authorized sandbox page. This is the only place real
// Notion write validation happens; automated tests stay fully simulated.
// The sandbox uses exactly the same journaled writer as the meeting export
// (writeManagedRegionJournaled): per-target journal, writer lock, preimage
// persistence, exact update_content replacement, reconciliation. There is no
// whole-page write anywhere in this codebase.
//
// Usage:
//   NOTION_API_TOKEN=ntn_... NOTION_SANDBOX_PAGE=<page-id> NOTION_SANDBOX_AUTHORIZE=yes \
//     mise exec -- node scripts/verify-notion-sandbox.js [--timeout-ms 30000]
//
// Authorization contract — all required, no writes happen without them:
//   1. NOTION_SANDBOX_AUTHORIZE=yes   explicit operator opt-in for destructive writes
//   2. NOTION_SANDBOX_PAGE            the dedicated sandbox page id
//   3. the page must carry the authorization marker as a standalone line OUTSIDE
//      the managed region:
//        授權：notion-meetings sandbox 驗證頁
//      AND exactly one provisioned region:
//        notion-meetings:export-begin sandbox-validation
//
//        notion-meetings:export-end sandbox-validation
//
// What a run proves (each step checked, any failure exits 1):
//   - reads reject truncated/unknown content
//   - backup: original region content + outside-page digest stored locally
//     (sandbox-backups/, mode 700; never commit it)
//   - write: validation content lands inside the region, read-back confirms the
//     exact interior hash; each write is chained with the exact predecessor hash
//     (precondition) so any drift refuses before a PATCH
//   - replay: identical content is a noop — no PATCH sent
//   - update: an intentional change lands and confirms
//   - outside content digest is identical after every step
//   - rollback: original region content restored hash-for-hash
//   - ANY uncertain write stops the run immediately: no further writes of any
//     kind (including rollback), because region state cannot be proven. The
//     journal keeps the pending entry across runs; resolution is the same
//     --resolve workflow as the meeting export.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readPageMarkdown, writeManagedRegionJournaled, readRegionHash, extractManagedRegion,
  assertDataTransfer, sha256, exactInner, API_ORIGIN, ExportError,
} from '../notion-export.js';

const MARKER = '授權：notion-meetings sandbox 驗證頁';
const REGION_ID = 'sandbox-validation';
const backupDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sandbox-backups');

const token = process.env.NOTION_API_TOKEN;
const pageId = process.env.NOTION_SANDBOX_PAGE;
const authorized = process.env.NOTION_SANDBOX_AUTHORIZE === 'yes';
const timeoutIdx = process.argv.indexOf('--timeout-ms');
const timeoutMs = timeoutIdx > -1 ? Number(process.argv[timeoutIdx + 1]) : undefined;

function die(message, extra = {}) {
  console.error(JSON.stringify({ status: 'error', message, ...extra }, null, 2));
  process.exit(1);
}
if (!authorized) die('需要 NOTION_SANDBOX_AUTHORIZE=yes 明確授權；未授權不寫入任何頁面');
if (!pageId) die('需要 NOTION_SANDBOX_PAGE 指定專用 sandbox 頁面');
if (!token) die('需要 NOTION_API_TOKEN');

const steps = [];
const step = (name, detail) => { steps.push({ name, detail, ok: true }); console.error(`✔ ${name}${detail ? ` — ${detail}` : ''}`); };

// The validation document is self-marking synthetic content — never meeting data.
const verificationDoc = tag => [
  '# notion-meetings sandbox 驗證', '',
  `這是授權 sandbox 頁的自動化寫入驗證內容（${tag}），不包含任何會議資料。`, '',
  '## 檢查項目', '',
  '- 範圍內精確替換，寫入後讀回比對 SHA-256',
  '- 重複寫入為 noop、不產生重複內容',
  '- 範圍外內容完全不變',
  '- 結束前回復原始範圍內容', '',
].join('\n');

// Digest of everything outside the managed region: proves writes never leak.
function outsideDigest(pageMarkdown) {
  const md = String(pageMarkdown).replace(/\r\n/g, '\n');
  const region = extractManagedRegion(md, REGION_ID);
  const idx = md.indexOf(region.exact);
  const outside = md.slice(0, idx) + md.slice(idx + region.exact.length);
  return { digest: sha256(outside), outside };
}

async function main() {
  const dataDir = process.env.DATA_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
  // Policy gate precedes any network use, same as the export path.
  await assertDataTransfer('notion', API_ORIGIN, dataDir);

  // Read + truncated/unknown rejection come from readPageMarkdown itself.
  const originalPage = await readPageMarkdown({ pageId, token, timeoutMs });
  step('read', `sha256 ${originalPage.hash.slice(0, 12)}…`);

  // Authorization marker must be a standalone line OUTSIDE the managed region —
  // inside the region it would be destroyed by the first write and prove nothing.
  const originalRegion = extractManagedRegion(originalPage.markdown, REGION_ID);
  const { digest: originalOutside, outside } = outsideDigest(originalPage.markdown);
  const markerLines = outside.split('\n').filter(l => l.trim() === MARKER);
  if (markerLines.length !== 1) {
    die('目標頁的範圍外必須恰好有一行 sandbox 授權標記，拒絕寫入。請在範圍外加上「' + MARKER + '」', { code: 'sandbox_not_authorized' });
  }
  step('authorization marker present outside the region');
  const original = await readRegionHash({ pageId, token, regionId: REGION_ID, timeoutMs });
  step('region located', `inner sha256 ${original.hash.slice(0, 12)}…`);

  // The sandbox region starts empty or already owned by a previous validation
  // run. Foreign content is never overwritten silently: adopt it explicitly
  // with the export CLI first, or empty the region by hand.
  if (original.inner.trim() !== '') {
    console.error(`注意：範圍內已有內容（hash ${original.hash.slice(0, 12)}…），會在驗證中被覆寫；若非歷次驗證內容請先備份。`);
  }

  // Local private backup before any write: region content + digests, mode 600.
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);
  const backupFile = path.join(backupDir, `${pageId}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  fs.writeFileSync(backupFile, [
    `# sandbox rollback backup — region ${REGION_ID}`, '',
    `pageInnerHash: ${original.hash}`,
    `outsideDigest: ${originalOutside}`, '',
    '---- 原始範圍內容 ----', '',
    original.inner,
  ].join('\n'), { mode: 0o600 });
  step('backup', backupFile);

  const runTag = new Date().toISOString();
  const first = verificationDoc(`write ${runTag}`);
  const second = verificationDoc(`update ${runTag}`);
  const expected = {
    original: original.hash,
    first: sha256(exactInner(first)),
    second: sha256(exactInner(second)),
  };
  const checkOutside = async label => {
    const now = await readPageMarkdown({ pageId, token, timeoutMs });
    if (outsideDigest(now.markdown).digest !== originalOutside) {
      throw new ExportError('write_uncertain', `${label}：範圍外內容改變，scoped write 邊界被破壞`);
    }
  };
  const stopUncertain = e => {
    if (!(e instanceof ExportError) || e.code !== 'write_uncertain') return false;
    // Uncertainty means the region state cannot be proven: NO further writes of
    // any kind — including rollback. The journal's pending entry persists for
    // the standard manual --resolve workflow.
    step('STOPPED on uncertain write — no further writes, no automatic rollback', e.message);
    die('寫入結果不確定，已停止一切後續寫入（包括 rollback）。請人工打開頁面確認；'
      + '用 export-notion.js --resolve 解除日誌鎖定後可重跑驗證。', {
      backup: backupFile, code: 'write_uncertain',
      ...(e.journalId ? { journalId: e.journalId, fingerprint: e.fingerprint } : {}),
    });
  };

  try {
    // Write: chained on the exact original content as predecessor.
    const written = await writeManagedRegionJournaled({
      pageId, token, regionId: REGION_ID, innerMarkdown: first,
      preconditionHash: expected.original, dataDir, timeoutMs });
    if (written.status === 'noop' && expected.original !== expected.first) {
      throw new ExportError('write_uncertain', '首次寫入被視為 noop 但內容不該一致');
    }
    const confirm = await readRegionHash({ pageId, token, regionId: REGION_ID, timeoutMs });
    if (confirm.hash !== expected.first) throw new ExportError('write_uncertain', '寫入後讀回內容與寫入摘要不一致');
    await checkOutside('寫入後');
    step('write + read-back confirmed, outside untouched');

    // Replay: identical content must be a noop — the journaled writer sends no PATCH.
    const replay = await writeManagedRegionJournaled({
      pageId, token, regionId: REGION_ID, innerMarkdown: first,
      preconditionHash: expected.first, dataDir, timeoutMs });
    if (replay.status !== 'noop') throw new ExportError('write_uncertain', '重複寫入不是 noop，冪等性不成立');
    const replayed = await readRegionHash({ pageId, token, regionId: REGION_ID, timeoutMs });
    if (replayed.hash !== expected.first) throw new ExportError('write_uncertain', '重複寫入後內容改變，冪等性不成立');
    step('replay is a noop, no duplicate write');

    // Intentional update: chained on the first revision as exact predecessor.
    await writeManagedRegionJournaled({
      pageId, token, regionId: REGION_ID, innerMarkdown: second,
      preconditionHash: expected.first, dataDir, timeoutMs });
    const confirmUpdate = await readRegionHash({ pageId, token, regionId: REGION_ID, timeoutMs });
    if (confirmUpdate.hash !== expected.second) throw new ExportError('write_uncertain', '有意更新未正確落地');
    if (confirmUpdate.inner.includes(`write ${runTag}`)) {
      throw new ExportError('write_uncertain', '更新後仍殘留前一版內容，update_content 未精確替換整個範圍');
    }
    await checkOutside('更新後');
    step('intentional update verified, outside untouched');

    // Verified rollback of the managed region only, chained on the update.
    await writeManagedRegionJournaled({
      pageId, token, regionId: REGION_ID, innerMarkdown: original.inner,
      preconditionHash: expected.second, dataDir, timeoutMs });
    const restored = await readRegionHash({ pageId, token, regionId: REGION_ID, timeoutMs });
    if (restored.hash !== original.hash) {
      step('rollback FAILED — manual restore needed', `backup at ${backupFile}, expected ${original.hash.slice(0, 12)}… got ${restored.hash.slice(0, 12)}…`);
      steps.at(-1).ok = false;
    } else {
      await checkOutside('rollback 後');
      step('rollback verified', 'original region content restored hash-for-hash');
    }
  } catch (e) {
    stopUncertain(e);
    die(e.message, { code: e.code ?? 'sandbox_failed', backup: backupFile });
  }
  if (steps.some(s => !s.ok)) die('驗證未完成：rollback 失敗，請用本機備份人工復原', { backup: backupFile });
  console.log(JSON.stringify({ status: 'ok', pageId, backup: backupFile, steps: steps.map(s => s.name) }, null, 2));
}

main().catch(e => {
  if (e instanceof ExportError) {
    die(`${e.code}: ${e.message}`, e.code === 'write_uncertain' ? { next: '寫入結果不確定，請人工打開頁面確認；本機備份可用於復原' } : {});
  }
  die(e.message);
});
