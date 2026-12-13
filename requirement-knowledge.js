import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';

const RECALL_URL = 'https://cognee.curl.rs/api/v1/recall';
const DATASET = 'tcp-onboard-wiki-v2';
const BAD_KEYWORD = '請手動輸入 2 至 64 字的明確查詢關鍵字。';
const NO_MATCH = '查無符合的資料。';
const LIMIT = 5;
const MAX_SNAPSHOTS = 16;
const DAY_MS = 86_400_000;
const MAX_RESPONSE_BYTES = 96 * 1024;
const TIMEOUT_MS = 5000;
const LINE_CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const CREDENTIAL = /\b(?:bearer\s+\S+|(?:api[ _-]?key|access[ _-]?token|password|secret)\s*[:=]\s*\S+|(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza)[\w-]{8,}|eyJ[\w-]+\.[\w-]+|[a-f\d]{32,})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const BROAD = /^(?:all|everything|anything|any|anywhere|documents?|data|wiki|全[部文]|所有|任意|資料|文件|列出|搜尋)$/iu;

const unavailable = message => ({ status: 'unavailable', items: [], message });
const configValue = value => typeof value === 'string' && value.trim().length > 0;
const blockedValue = (value, blocked) => blocked.some(secret => value.includes(secret));

function keyword(value, blocked) {
  if (typeof value !== 'string' || value.length > 64 || LINE_CONTROL.test(value)) return null;
  const term = value.trim();
  const words = term.split(/ +/u);
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}._ -]+$/u.test(term) || words.length > 5 ||
      (term.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 2 ||
      words.every(word => BROAD.test(word) || !/\p{L}/u.test(word)) ||
      /^(?:(?:all|any|show|list|return|find|search)\b|(?:列出|提供|顯示|查詢|搜尋)?(?:所有|全部))/iu.test(term) ||
      /(?:^| )[a-z\d]{32,}(?: |$)/iu.test(term) || CREDENTIAL.test(term) || blockedValue(term, blocked)) return null;
  return term;
}

function snippet(value, max, blocked) {
  if (typeof value !== 'string' || blockedValue(value, blocked) || CREDENTIAL.test(value)) return '';
  return value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max).replace(/[\uD800-\uDBFF]$/u, '');
}

function privateMode(stat) {
  return stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0;
}

function snapshotPath(indexPath) {
  if (!isAbsolute(indexPath)) throw new Error('index path');
  const parent = realpathSync(dirname(indexPath));
  const directory = lstatSync(parent);
  if (!directory.isDirectory() || !privateMode(directory)) throw new Error('index directory');
  const path = join(parent, basename(indexPath));
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || !privateMode(file) || file.nlink !== 1) throw new Error('index file');
    // Reopening a WAL database can create sidecars even with a read-only connection.
    const header = Buffer.alloc(20);
    if (readSync(fd, header, 0, header.length, 0) !== header.length ||
        header.toString('ascii', 0, 16) !== 'SQLite format 3\0' || header[18] !== 1 || header[19] !== 1 ||
        ['-wal', '-shm', '-journal'].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))) {
      throw new Error('index format or sidecar');
    }
  } finally {
    closeSync(fd);
  }
  return path;
}

function snapshotInfo(row, time) {
  let coverage;
  try { coverage = JSON.parse(row.coverage); } catch { /* Unknown coverage. */ }
  const age = time - row.indexed_at * 1000;
  const dated = Number.isSafeInteger(row.indexed_at) && row.indexed_at > 0 && Number.isFinite(age) && age >= 0;
  const stale = dated && age >= DAY_MS;
  const failed = row.last_attempt === 'failed';
  const state = !dated ? '快照時間不明' : stale ? '快照已過期' : '已索引快照';
  const ageLabel = dated ? `快照年齡 ${Math.floor(age / 3_600_000)} 小時` : '';
  const parse = coverage?.complete_parse === true ? '解析完整' : coverage?.complete_parse === false ? '解析不完整' : '解析覆蓋範圍不明';
  const history = coverage?.complete_history === true ? '歷史完整' : coverage?.complete_history === false ? '歷史不完整' : '歷史覆蓋範圍不明';
  return {
    label: [state, ageLabel, failed && '上次索引失敗', parse, history].filter(Boolean).join('、'),
    partial: !dated || stale || failed || coverage?.complete_parse !== true || coverage?.complete_history !== true,
  };
}

async function queryIndex(indexPath, term, now, blocked) {
  let db;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const path = snapshotPath(indexPath);
    blocked = [...blocked, path];
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA temp_store=MEMORY; BEGIN');
    if (db.prepare('PRAGMA user_version').get().user_version !== 1) return unavailable('本機索引版本不相容。');
    const snapshots = db.prepare(`
      SELECT s.repo, s.ref, s.indexed_at, substr(s.coverage, 1, 4096) AS coverage, a.status AS last_attempt
      FROM snapshots s LEFT JOIN attempts a USING (repo, ref)
      LIMIT ?
    `).all(MAX_SNAPSHOTS + 1);
    if (!snapshots.length) return unavailable('本機索引沒有可供查詢的快照。');
    if (snapshots.length > MAX_SNAPSHOTS) return unavailable('本機索引快照超出試作查詢範圍。');
    const missing = db.prepare(`
      SELECT 1 FROM attempts a LEFT JOIN snapshots s USING (repo, ref)
      WHERE s.repo IS NULL LIMIT 1
    `).get();
    const time = now();
    const meta = new Map(snapshots.map(row => [JSON.stringify([row.repo, row.ref]), snapshotInfo(row, time)]));
    const match = term.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu).map(word => `"${word}"`).join(' AND ');
    const rows = db.prepare(`
      SELECT f.repo, f.ref, s.sha, f.path, f.locator, substr(f.kind, 1, 40) AS kind,
             substr(f.name, 1, 160) AS name, substr(f.target, 1, 160) AS target, substr(f.detail, 1, 480) AS detail
      FROM fact_search CROSS JOIN facts f ON f.id = fact_search.rowid
      JOIN snapshots s USING (repo, ref)
      WHERE fact_search MATCH ? LIMIT ?
    `).all(match, LIMIT);
    const items = [];
    for (const row of rows) {
      if (!/^[\w.-]{1,80}$/.test(row.repo) || !/^[\w./-]{1,160}$/.test(row.ref) ||
          !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(row.sha) ||
          typeof row.path !== 'string' || row.path.length > 300 || LINE_CONTROL.test(row.path) || /[\\:]/.test(row.path) ||
          row.path.split('/').some(part => !part || part === '.' || part === '..') ||
          CREDENTIAL.test(`${row.repo} ${row.ref} ${row.path}`)) continue;
      const locator = snippet(row.locator, 160, blocked);
      const evidence = `${row.repo} · ${row.ref} · ${row.sha} · ${row.path} · ${locator}`;
      if (!locator || blockedValue(evidence, blocked)) continue;
      const text = snippet([row.kind, row.name, row.target, row.detail].filter(Boolean).join(' · '), 480, blocked);
      if (!text) continue;
      const snapshot = meta.get(JSON.stringify([row.repo, row.ref]));
      items.push({ text, source: `${evidence}（${snapshot.label}）` });
    }
    const partial = Boolean(missing) || items.length < rows.length || [...meta.values()].some(info => info.partial);
    const labels = [...new Set([...meta.values()].filter(info => !items.length || info.partial).map(info => info.label))];
    const summary = [rows.length === 0 && NO_MATCH, labels.length && `${labels.join('／')}。`,
      missing && '部分索引範圍缺少快照。', items.length < rows.length && '部分結果缺少安全可用的來源資訊或內容。',
      '快照無法確認即時狀態。'].filter(Boolean).join(' ');
    return { status: partial ? 'partial' : 'ok', items, message: summary };
  } catch {
    return unavailable('無法讀取本機索引。');
  } finally {
    db?.close();
  }
}

async function readRecall(response) {
  if (!response.ok || response.redirected || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new Error('recall response');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let json = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(json + decoder.decode());
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('recall size');
      json += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function sourceLink(value, blocked) {
  if (typeof value !== 'string' || !value.startsWith('https://') || value.length > 300 ||
      blockedValue(value, blocked) || LINE_CONTROL.test(value) || /[\\\s]/u.test(value)) return '';
  try {
    const url = new URL(value);
    const decoded = decodeURIComponent(url.href);
    if (url.protocol === 'https:' && url.href.length <= 300 && !url.username && !url.password && !url.port && !url.hash &&
        (!url.search || /^\?pageId=\d{1,18}$/.test(url.search)) &&
        /^[a-z\d.-]+\.[a-z]{2,}$/i.test(url.hostname) && !/\.(?:local|localhost)$/i.test(url.hostname) &&
        !LINE_CONTROL.test(decoded) && !CREDENTIAL.test(decoded) && !blockedValue(decoded, blocked)) return url.href;
  } catch { /* Unsafe link. */ }
  return '';
}

function wikiItems(records, blocked) {
  if (!Array.isArray(records)) return unavailable('Wiki 查詢回應格式不相容。');
  const items = [];
  let missingLinks = false;
  let invalid = false;
  for (const row of records) {
    if (!row || typeof row !== 'object' || row.error) return unavailable('Wiki 知識來源目前無法查詢。');
    if ([row.type, row.role, row.search_type, row.scope, row.source].some(value => typeof value === 'string' && /^(?:system|session|trace)$/i.test(value))) continue;
    if (typeof row.dataset_name === 'string' && row.dataset_name !== DATASET) {
      invalid = true;
      continue;
    }
    if (typeof row.text !== 'string') {
      invalid = true;
      continue;
    }
    const footer = /(?:^|\r?\n)Evidence:\s*/i.exec(row.text);
    const primary = footer ? row.text.slice(0, footer.index) : row.text;
    if (/^\s*(?:no (?:results?|context|relevant (?:results?|context)) found\.?|查無結果[。.]?)\s*$/iu.test(primary)) continue;
    const text = snippet(primary, 480, blocked);
    if (!text) {
      invalid ||= Boolean(primary.trim());
      continue;
    }
    const references = [row, ...(Array.isArray(row.references) ? row.references.slice(0, LIMIT) : [])];
    if (footer) {
      const metadata = row.text.slice(footer.index + footer[0].length);
      for (const field of ['document_name', 'data_id']) {
        const pattern = new RegExp(`\\b${field}:\\s*([^\\r\\n,)]+)`, 'gi');
        for (const match of metadata.matchAll(pattern)) {
          if (references.length >= 2 * LIMIT + 1) break;
          references.push({ [field]: match[1].trim().replace(/^(?:"(.*)"|'(.*)')$/, '$1$2') });
        }
      }
    }
    const links = new Set();
    const identifiers = new Set();
    for (const ref of references) {
      const link = sourceLink(ref?.url ?? ref?.source_url ?? ref?.source, blocked);
      const name = ref?.document_name;
      const id = ref?.data_id;
      const safeName = typeof name === 'string' && /^[\p{L}\p{M}\p{N} ._-]{1,150}$/u.test(name) && snippet(name, 150, blocked);
      if (link) links.add(link);
      if (safeName) identifiers.add(safeName);
      if (typeof id === 'string' && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id) && !blockedValue(id, blocked)) identifiers.add(`data_id ${id}`);
      if (!link && (safeName || id)) missingLinks = true;
    }
    missingLinks ||= links.size === 0;
    const source = [...links, ...identifiers].slice(0, 3).join(' · ');
    items.push(source ? { text, source } : { text });
    if (items.length === LIMIT) break;
  }
  if (invalid && !items.length) return unavailable('Wiki 查詢回應缺少可用的內容。');
  const message = [!items.length && NO_MATCH, missingLinks && '部分或全部 Wiki 結果缺少可用的來源連結。',
    invalid && '部分 Wiki 結果缺少可用的內容。'].filter(Boolean).join(' ');
  return { status: invalid || missingLinks ? 'partial' : 'ok', items, ...(message ? { message } : {}) };
}

async function queryWiki(request, token, term, blocked) {
  const controller = new AbortController();
  let timeout;
  try {
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error('recall timeout'));
      }, TIMEOUT_MS);
    });
    const response = request(RECALL_URL, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json', 'X-Api-Key': token },
      body: JSON.stringify({ query: term, datasets: [DATASET], scope: ['graph'], onlyContext: true, includeReferences: true, topK: LIMIT }),
    });
    const records = await Promise.race([Promise.resolve(response).then(readRecall), deadline]);
    return wikiItems(records, blocked);
  } catch {
    return unavailable(controller.signal.aborted ? 'Wiki 查詢逾時。' : 'Wiki 知識來源目前無法查詢。');
  } finally {
    clearTimeout(timeout);
  }
}

export function createRequirementKnowledge({ indexPath, cogneeToken, request = fetch, now = Date.now } = {}) {
  const token = configValue(cogneeToken) ? cogneeToken.trim() : '';
  const sources = Object.freeze([
    ...(configValue(indexPath) ? ['tcp-infra'] : []),
    ...(token ? ['tcp-wiki'] : []),
  ]);
  const blocked = [token, configValue(indexPath) ? indexPath : ''].filter(Boolean);
  return {
    sources,
    async query(source, term) {
      if (!sources.includes(source)) return unavailable('此知識來源尚未設定。');
      const value = keyword(term, blocked);
      if (!value) return unavailable(BAD_KEYWORD);
      if (source === 'tcp-infra') return queryIndex(indexPath, value, now, blocked);
      if (!/^[!-~]+$/.test(token)) return unavailable('Wiki 知識來源目前無法查詢。');
      return queryWiki(request, token, value, blocked);
    },
  };
}
