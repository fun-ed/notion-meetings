#!/usr/bin/env node
// Explicit, manual export of one meeting's summary to an existing Notion page.
// Nothing here runs automatically and no page is ever created.
//
// Usage:
//   NOTION_API_TOKEN=ntn_... mise exec -- node scripts/export-notion.js \
//     --snapshot data/2026-11-18/<meeting-id> --page <notion-page-id> --replace [--reviewed] [--timeout-ms 30000]
//
//   --snapshot   本機會議 snapshot 目錄或 meeting.json 路徑（必填，證據來源）
//   --page       既有 Notion page id（必填；不會建立頁面）
//   --replace    必填的明確確認：replace_content 會「整頁取代」目標頁現有內容，
//                包括手寫內容與 markdown 無法呈現的區塊；子頁面/資料庫不會被刪除
//                （Notion 會拒絕），但其他內容無法復原
//   --reviewed   摘要檢查有標記時，表示已人工檢視內容無誤，仍要匯出
//   --timeout-ms 每次 API 請求逾時（預設 30000）；寫入失敗不自動重試
//
// Exit codes: 0 written/noop, 1 refused or failed. Result JSON goes to stdout,
// errors to stderr; re-running the same command after a successful write is a noop.
import { exportMeetingToNotion } from '../notion-export.js';

function parseArgs(argv) {
  const args = { timeoutMs: undefined, allowFlagged: false, allowReplace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--snapshot') args.snapshotPath = argv[++i];
    else if (a === '--page') args.pageId = argv[++i];
    else if (a === '--replace') args.allowReplace = true;
    else if (a === '--reviewed') args.allowFlagged = true;
    else if (a === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
    else if (a === '--help' || a === '-h') args.help = true;
    else {
      console.error(`未知參數：${a}`);
      args.help = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.snapshotPath || !args.pageId) {
  console.error('用法：NOTION_API_TOKEN=... node scripts/export-notion.js --snapshot <會議目錄或 meeting.json> --page <notion-page-id> --replace [--reviewed] [--timeout-ms 30000]');
  process.exit(args.help ? 0 : 1);
}

try {
  const result = await exportMeetingToNotion({
    snapshotPath: args.snapshotPath,
    pageId: args.pageId,
    token: process.env.NOTION_API_TOKEN,
    timeoutMs: Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined,
    dataDir: process.env.DATA_DIR, // undefined falls back to the repo ./data policy
    allowReplace: args.allowReplace,
    allowFlagged: args.allowFlagged,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  const out = { status: 'error', code: e.code ?? 'unexpected', message: e.message };
  if (e.flags) out.flags = e.flags;
  if (e.code === 'write_uncertain') {
    out.next = '寫入結果不確定：請人工打開頁面確認。若內容已是這次摘要，重跑同一指令會是 noop，不會重複寫入。';
  }
  console.error(JSON.stringify(out, null, 2));
  process.exit(1);
}
