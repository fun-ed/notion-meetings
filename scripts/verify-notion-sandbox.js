#!/usr/bin/env node
// Rerunnable live validation of the Notion markdown write path against ONE
// dedicated, explicitly authorized sandbox page. This is the only place real
// Notion write validation happens; automated tests stay fully simulated.
//
// Usage:
//   NOTION_API_TOKEN=ntn_... NOTION_SANDBOX_PAGE=<page-id> NOTION_SANDBOX_AUTHORIZE=yes \
//     mise exec -- node scripts/verify-notion-sandbox.js [--timeout-ms 30000]
//
// Authorization contract — all three are required, no writes happen without them:
//   1. NOTION_SANDBOX_AUTHORIZE=yes   explicit operator opt-in for destructive writes
//   2. NOTION_SANDBOX_PAGE            the dedicated sandbox page id
//   3. the page itself must carry the authorization marker line verbatim:
//        授權：notion-meetings sandbox 驗證頁
//      so a page id typo or an integration with the wrong access fails closed.
//
// What a run proves (each step is checked, any failure exits 1):
//   - reads reject truncated/unknown content (readPageMarkdown semantics)
//   - backup: the original page markdown is stored locally before any write
//     (sandbox-backups/, mode 700; it may contain real content, never commit it)
//   - write: a clearly-marked validation document lands and read-back confirms it
//   - replay: re-writing identical content is a noop — no duplicate write
//   - update: an intentional content change is written and confirmed
//   - rollback: in `finally`, the original markdown is restored and verified
//     hash-for-hash against the backup — even when an earlier step failed
//
// Rerunnable: the pre-restore content is always some validation revision or the
// original content; both are safe to back up, overwrite and roll back.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readPageMarkdown, writePageMarkdown, assertDataTransfer,
  normalizedMarkdown, sha256, API_ORIGIN, ExportError,
} from '../notion-export.js';

const MARKER = '授權：notion-meetings sandbox 驗證頁';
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
  MARKER, '',
  `這是授權 sandbox 頁的自動化寫入驗證內容（${tag}），不包含任何會議資料。`, '',
  '## 檢查項目', '',
  '- 寫入後讀回比對 SHA-256',
  '- 重複寫入為 noop、不產生重複內容',
  '- 結束前回復原始內容', '',
].join('\n');

async function main() {
  // Policy gate precedes any network use, same as the export path.
  await assertDataTransfer('notion', API_ORIGIN, process.env.DATA_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data'));

  // Read + authorization marker + truncated/unknown rejection all come from
  // readPageMarkdown itself: a truncated or unknown page throws page_too_large here.
  const original = await readPageMarkdown({ pageId, token, timeoutMs });
  step('read', `sha256 ${original.hash.slice(0, 12)}…`);
  if (!original.markdown.includes(MARKER)) {
    die('目標頁缺少 sandbox 授權標記，拒絕寫入。請在專用驗證頁第一行加上「' + MARKER + '」', { code: 'sandbox_not_authorized' });
  }
  step('authorization marker present');

  // Local private backup before any write.
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDir, 0o700);
  const backupFile = path.join(backupDir, `${pageId}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  fs.writeFileSync(backupFile, original.markdown, { mode: 0o600 });
  step('backup', backupFile);

  const runTag = new Date().toISOString();
  const first = verificationDoc(`write ${runTag}`);
  const second = verificationDoc(`update ${runTag}`);
  try {
    const written = await writePageMarkdown({ pageId, token, markdown: first, timeoutMs });
    const confirm = await readPageMarkdown({ pageId, token, timeoutMs });
    if (confirm.hash !== written.hash) throw new ExportError('write_uncertain', '寫入後讀回內容與寫入摘要不一致');
    step('write + read-back confirmed');

    // Replay: identical content must already be there — replace_content converges,
    // so a second write of the same markdown lands the same content exactly once.
    await writePageMarkdown({ pageId, token, markdown: first, timeoutMs });
    const replayed = await readPageMarkdown({ pageId, token, timeoutMs });
    if (replayed.hash !== written.hash) throw new ExportError('write_uncertain', '重複寫入後內容改變，冪等性不成立');
    if ((replayed.markdown.match(/# notion-meetings sandbox 驗證/g) ?? []).length !== 1) {
      throw new ExportError('write_uncertain', '重複寫入產生了重複內容');
    }
    step('replay converges, no duplicate content');

    // Intentional update: different content must land as a full replacement.
    const updated = await writePageMarkdown({ pageId, token, markdown: second, timeoutMs });
    const confirmUpdate = await readPageMarkdown({ pageId, token, timeoutMs });
    if (confirmUpdate.hash !== updated.hash || confirmUpdate.hash === written.hash) {
      throw new ExportError('write_uncertain', '有意更新未正確落地');
    }
    if (confirmUpdate.markdown.includes(`write ${runTag}`)) {
      throw new ExportError('write_uncertain', '更新後仍殘留前一版內容，replace_content 未整頁替換');
    }
    step('intentional update verified');
  } finally {
    // Verified rollback to the original markdown, whatever happened above. The
    // backup markdown is byte-identical to what the GET returned, and Notion's
    // round-trip is idempotent for already-normalized content.
    try {
      await writePageMarkdown({ pageId, token, markdown: original.markdown, timeoutMs });
      const restored = await readPageMarkdown({ pageId, token, timeoutMs });
      if (restored.hash !== original.hash) {
        step('rollback FAILED — manual restore needed', `backup at ${backupFile}, expected ${original.hash.slice(0, 12)}… got ${restored.hash.slice(0, 12)}…`);
        steps.at(-1).ok = false;
      } else {
        step('rollback verified', 'original markdown restored hash-for-hash');
      }
    } catch (e) {
      step('rollback FAILED — manual restore needed', `backup at ${backupFile}: ${e.message}`);
      steps.at(-1).ok = false;
    }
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
