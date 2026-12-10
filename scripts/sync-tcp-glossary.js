#!/usr/bin/env node
// Local, opt-in regeneration of DATA_DIR/tcp-glossary.json from allowlisted tracked
// paths in the four TCP repos (app-eks, infra, common-helm-charts, common-images).
// Read-only against the repos; writes one private file (atomic, mode 0600).
// Never touches knowledge.json — approval stays manual there. Prints aggregate
// counts only; candidate terms never appear in stdout.
//
// Usage: mise exec -- node scripts/sync-tcp-glossary.js [--root DIR] [--data-dir DIR]
import fsp from 'node:fs/promises';
import path from 'node:path';
import { scanTcpGlossary, aggregateCounts, tcpGlossaryFile, defaultDataDir, defaultRepoRoot } from '../tcp-glossary.js';

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

const argv = process.argv.slice(2);
const root = argValue(argv, '--root') ?? defaultRepoRoot();
const dataDir = argValue(argv, '--data-dir') ?? defaultDataDir();
const outFile = tcpGlossaryFile(dataDir);
if (path.resolve(outFile) === path.resolve(path.join(dataDir, 'knowledge.json'))) {
  console.error('拒絕覆寫 knowledge.json');
  process.exit(1);
}

// Approved terms come only from the manually curated knowledge.json (read, never written).
let approved = [];
try {
  const k = JSON.parse(await fsp.readFile(path.join(dataDir, 'knowledge.json'), 'utf8'));
  approved = Array.isArray(k?.glossary) ? k.glossary : [];
} catch { /* no curated file: everything stays an unapproved local candidate */ }

const result = await scanTcpGlossary({ root, approved });
const now = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Taipei' }).replace(' ', 'T') + '+08:00';
const doc = {
  version: 1,
  generatedAt: now,
  source: 'tcp-glossary-scan',
  // Private by design: mode 0600, inside DATA_DIR, never committed, never sent anywhere.
  glossary: result.entries.map(e => ({
    term: e.term,
    aliases: e.aliases,
    approved: e.approved,
    alignedTo: e.alignedTo,
    repos: e.repos,
    kinds: e.kinds,
  })),
};

await fsp.mkdir(dataDir, { recursive: true });
const tmp = `${outFile}.tmp.${process.pid}.${Date.now()}`;
await fsp.writeFile(tmp, JSON.stringify(doc, null, 2), { mode: 0o600 });
await fsp.rename(tmp, outFile);
await fsp.chmod(outFile, 0o600).catch(() => {});

const counts = aggregateCounts(result);
console.log(`tcp-glossary.json 已更新（${counts.candidatesTotal} 個候選：已對齊核准術語 ${counts.candidatesApproved}、未核准 ${counts.candidatesUnapproved}；alias 對齊 ${counts.alignedByAlias}）`);
for (const [repo, info] of Object.entries(counts.repos)) {
  const state = info.present && info.ok ? `掃描 ${info.files} 個追蹤檔，命中 ${info.candidates} 個候選` : '略過（不存在或無法讀取追蹤檔清單）';
  console.log(`  ${repo}: ${state}`);
}
if (counts.candidatesUnapproved > 0) {
  console.log('未核准候選僅存於本機 tcp-glossary.json，不會進入任何遠端提示；核准方式是在 knowledge.json 手動加入術語或別名後重跑。');
}
