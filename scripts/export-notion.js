#!/usr/bin/env node
// Explicit, manual export of one meeting's summary into the owner-provisioned
// managed region of an existing Notion page. Nothing here runs automatically,
// no page is ever created, and content outside the managed region is never
// read for replacement — the write is a single exact update_content match of
// the region itself.
//
// The target page must carry exactly one provisioned region per export target:
//   notion-meetings:export-begin <region-id>
//
//   notion-meetings:export-end <region-id>
// (region id defaults to the meeting id; markers are plain paragraph lines)
//
// Usage:
//   NOTION_API_TOKEN=ntn_... mise exec -- node scripts/export-notion.js \
//     --snapshot data/2026-11-18/<meeting-id> --page <notion-page-id> [--region <region-id>] [--reviewed] [--timeout-ms 30000]
//
//   --snapshot    本機會議 snapshot 目錄或 meeting.json 路徑（必填，證據來源）
//   --page        既有 Notion page id（必填；不會建立頁面）
//   --region      匯出範圍 id（預設會議 id）
//   --reviewed    摘要檢查有標記時，表示已人工檢視內容無誤，仍要匯出
//   --timeout-ms  每次 API 請求逾時（預設 30000）；寫入失敗不自動重試
//
// 寫入結果不確定時目標會鎖定。人工開啟頁面確認實際內容後解除：
//   node scripts/export-notion.js --resolve <journal-id> --fingerprint <hex> \
//     --readback-hash <64hex> --outcome applied|external
//   fingerprint 在鎖定錯誤訊息或 data/notion-export/*.json 裡；readback hash
//   在鎖定錯誤訊息中（readbackHash）；outcome 是人工判定：
//     applied     頁面已是這次寫入的內容（雜湊必須吻合）
//     external    頁面與寫入結果不符或已被人工修改（之後以目前內容為受管基線）
//   注意：頁面仍是寫入前內容不代表寫入未生效；請先在頁面人工修改範圍內容
//   作廢可能的晚到寫入，再用 external 解除。
//
// 範圍內有非本工具寫入的內容時匯出會拒絕；確認可覆蓋後認領：
//   node scripts/export-notion.js --adopt --page <notion-page-id> --region <region-id> --readback-hash <64hex>
//
// Exit codes: 0 written/noop/resolved/adopted, 1 refused or failed. Result JSON
// goes to stdout, errors to stderr; re-running the same export after a
// successful write is a noop and never duplicates content.
import { exportMeetingToNotion, resolveNotionExport, adoptNotionRegion } from '../notion-export.js';

function parseArgs(argv) {
  const args = { timeoutMs: undefined, allowFlagged: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--snapshot') args.snapshotPath = argv[++i];
    else if (a === '--page') args.pageId = argv[++i];
    else if (a === '--region') args.regionId = argv[++i];
    else if (a === '--reviewed') args.allowFlagged = true;
    else if (a === '--timeout-ms') args.timeoutMs = Number(argv[++i]);
    else if (a === '--resolve') args.resolve = argv[++i];
    else if (a === '--fingerprint') args.fingerprint = argv[++i];
    else if (a === '--readback-hash') args.readbackHash = argv[++i];
    else if (a === '--outcome') args.outcome = argv[++i];
    else if (a === '--adopt') args.adopt = true;
    else if (a === '--replace') {
      console.error('--replace 已移除：匯出現在只精確替換擁有者預留的範圍，不再整頁取代。請在頁面加入匯出範圍標記。');
      args.help = true;
    }
    else if (a === '--help' || a === '-h') args.help = true;
    else {
      console.error(`未知參數：${a}`);
      args.help = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const dataDir = process.env.DATA_DIR; // undefined falls back to the repo ./data policy + journal

const usage = '用法：\n'
  + '  NOTION_API_TOKEN=... node scripts/export-notion.js --snapshot <會議目錄或 meeting.json> --page <notion-page-id> [--region <id>] [--reviewed] [--timeout-ms 30000]\n'
  + '  node scripts/export-notion.js --resolve <journal-id> --fingerprint <hex> --readback-hash <64hex> --outcome applied|external [--timeout-ms 30000]\n'
  + '  node scripts/export-notion.js --adopt --page <notion-page-id> --region <region-id> --readback-hash <64hex>';

function failOut(e) {
  const out = { status: 'error', code: e.code ?? 'unexpected', message: e.message };
  if (e.flags) out.flags = e.flags;
  if (e.journalId) out.journalId = e.journalId;
  if (e.fingerprint) out.fingerprint = e.fingerprint;
  if (e.readbackHash) out.readbackHash = e.readbackHash;
  if (e.readback) out.readback = e.readback;
  if (e.code === 'write_uncertain') {
    out.next = '寫入結果無法客觀確認，這個目標已鎖定。請人工開啟頁面確認實際內容，然後用 --resolve 加上 fingerprint、readback hash 與人工判定解除；系統不會自動重試。';
  } else if (e.code === 'export_pending') {
    out.next = '請比對頁面及寫前紀錄，再用 --resolve <journal-id> --fingerprint <hex> --readback-hash <hex> --outcome applied|external。若舊比對內容仍在，先由擁有者修改該範圍，再以 external 結案。';
  } else if (e.code === 'external_content') {
    out.next = '確認範圍可覆蓋後，用 --adopt --page <page> --region <region-id> --readback-hash <hex> 認領。';
  }
  console.error(JSON.stringify(out, null, 2));
  process.exit(1);
}

if (args.help) {
  console.error(usage);
  process.exit(0);
}

try {
  if (args.resolve) {
    if (!args.fingerprint || !args.readbackHash || !args.outcome) {
      console.error('--resolve 需要同時提供 --fingerprint、--readback-hash 與 --outcome\n' + usage);
      process.exit(1);
    }
    const result = await resolveNotionExport({
      journalId: args.resolve, fingerprint: args.fingerprint, readbackHash: args.readbackHash,
      outcome: args.outcome, token: process.env.NOTION_API_TOKEN, dataDir,
      timeoutMs: Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined,
    });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }
  if (args.adopt) {
    if (!args.pageId || !args.regionId || !args.readbackHash) {
      console.error('--adopt 需要 --page、--region 與 --readback-hash（人工讀回範圍內容的 SHA-256）\n' + usage);
      process.exit(1);
    }
    const result = await adoptNotionRegion({ pageId: args.pageId, regionId: args.regionId, dataDir, readbackHash: args.readbackHash, token: process.env.NOTION_API_TOKEN, timeoutMs: Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined });
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }
  if (!args.snapshotPath || !args.pageId) {
    console.error(usage);
    process.exit(1);
  }
  const result = await exportMeetingToNotion({
    snapshotPath: args.snapshotPath,
    pageId: args.pageId,
    token: process.env.NOTION_API_TOKEN,
    regionId: args.regionId,
    timeoutMs: Number.isFinite(args.timeoutMs) ? args.timeoutMs : undefined,
    dataDir,
    allowFlagged: args.allowFlagged,
  });
  console.log(JSON.stringify(result, null, 2));
} catch (e) {
  failOut(e);
}
