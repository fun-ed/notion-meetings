import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequirementKnowledge } from './requirement-knowledge.js';

const NOW = Date.UTC(2026, 0, 6, 12);
const SHA = 'a'.repeat(40);
const TOKEN = ['fixture', 'only', 'credential'].join('-');
const DATA_ID = '12345678-abcd-4abc-8def-abcdefabcdef';
const COVERAGE = { complete_parse: true, complete_history: true };

function indexFixture(t, { hours = 2, coverage = COVERAGE, failure = false, snapshots = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'requirement-index-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'snapshot.sqlite3');
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA user_version = 1;
    CREATE TABLE snapshots (repo TEXT, ref TEXT, sha TEXT, indexed_at INTEGER, coverage TEXT, PRIMARY KEY (repo, ref));
    CREATE TABLE attempts (repo TEXT, ref TEXT, status TEXT, PRIMARY KEY (repo, ref));
    CREATE TABLE facts (id INTEGER PRIMARY KEY, repo TEXT, ref TEXT, path TEXT, kind TEXT, name TEXT, target TEXT, detail TEXT, locator TEXT);
    CREATE VIRTUAL TABLE fact_search USING fts5(name, target, detail, content='facts', content_rowid='id');
    CREATE TRIGGER fact_insert AFTER INSERT ON facts BEGIN
        INSERT INTO fact_search(rowid, name, target, detail) VALUES (new.id, new.name, new.target, new.detail);
    END;
  `);
  if (snapshots) {
    db.prepare('INSERT INTO snapshots VALUES (?, ?, ?, ?, ?)').run('example-repo', 'refs/heads/main', SHA,
      NOW / 1000 - hours * 3600, JSON.stringify(coverage));
    const insert = db.prepare('INSERT INTO facts VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 7; i++) {
      insert.run('example-repo', 'refs/heads/main', `demo/values-${i}.yaml`, 'component', 'demo-worker',
        '測試元件', 'Synthetic configuration', `yaml:spec.workers[${i}]`);
    }
    insert.run('example-repo', 'refs/heads/main', 'demo/cache.yaml', 'component', 'demo-cache',
      'cache target', 'Other configuration', 'yaml:spec.cache');
    insert.run('example-repo', 'refs/heads/main', '../../unsafe.yaml', 'component', 'unsafe-source',
      'test fixture', 'Synthetic configuration', 'yaml:spec.unsafe');
  }
  db.prepare('INSERT INTO attempts VALUES (?, ?, ?)').run('example-repo', 'refs/heads/main', failure ? 'failed' : 'initial');
  db.close();
  chmodSync(path, 0o600);
  return { path, dir };
}

const indexReader = path => createRequirementKnowledge({ indexPath: path, now: () => NOW });
const wikiReader = records => createRequirementKnowledge({ cogneeToken: TOKEN, request: async () => Response.json(records) });

test('only configured sources are exposed and invalid keywords are rejected before retrieval', async () => {
  assert.deepEqual(createRequirementKnowledge().sources, []);
  let calls = 0;
  const knowledge = createRequirementKnowledge({ indexPath: '/synthetic/index', cogneeToken: TOKEN, request: () => { calls++; } });
  assert.deepEqual(knowledge.sources, ['tcp-infra', 'tcp-wiki']);
  const examples = [null, {}, ['demo'], '', 'a', 'a...', 'all', '全部', 'all services', 'list all pages', '*', 'demo\nworker', 'demo\u2028worker',
    'demo\tworker', 'z'.repeat(65), 'one two three four five six', TOKEN, 'api_key=example', 'Bearer fake-value',
    'github_pat_example123456', 'A'.repeat(32), 'demo OR *', 'https://example.test'];
  for (const term of examples) {
    for (const source of knowledge.sources) {
      const result = await knowledge.query(source, term);
      assert.equal(result.status, 'unavailable');
      assert.match(result.message, /手動輸入/);
      assert.deepEqual(result.items, []);
    }
  }
  assert.equal((await knowledge.query('all', 'demo worker')).status, 'unavailable');
  assert.equal((await createRequirementKnowledge().query('tcp-wiki', 'demo worker')).status, 'unavailable');
  assert.equal(calls, 0);
});

test('private SQLite snapshot uses bounded literal FTS and reports evidence without changing the database', async t => {
  const { path, dir } = indexFixture(t);
  const before = readFileSync(path);
  const knowledge = indexReader(path);
  assert.deepEqual(knowledge.sources, ['tcp-infra']);
  const result = await knowledge.query('tcp-infra', '  demo-worker  ');
  assert.equal(result.status, 'ok');
  assert.equal(result.items.length, 5);
  assert.match(result.message, /無法確認即時/);
  for (const { text, source } of result.items) {
    assert.match(text, /demo-worker.*Synthetic configuration/);
    assert.match(source, new RegExp(`example-repo · refs/heads/main · ${SHA} · demo/values-\\d.yaml · yaml:spec.workers`));
    assert.match(source, /快照年齡 2 小時.*解析完整/);
    assert.ok(!source.includes(path));
  }
  assert.deepEqual(readFileSync(path), before);
  assert.deepEqual(readdirSync(dir), ['snapshot.sqlite3']);
  assert.equal((await knowledge.query('tcp-infra', '測試元件')).items.length, 5);
  assert.equal((await knowledge.query('tcp-infra', 'demo OR cache')).items.length, 0);
});

test('SQLite distinguishes a clean miss, stale or failed indexing, and no usable snapshot', async t => {
  const current = indexFixture(t);
  const empty = await indexReader(current.path).query('tcp-infra', 'absent keyword');
  assert.equal(empty.status, 'ok');
  assert.deepEqual(empty.items, []);
  assert.match(empty.message, /查無符合.*快照年齡 2 小時/);
  const stale = indexFixture(t, { hours: 25, coverage: { complete_parse: false, complete_history: false }, failure: true });
  const knowledge = indexReader(stale.path);
  const old = await knowledge.query('tcp-infra', 'demo worker');
  assert.equal(old.status, 'partial');
  assert.match(old.items[0].source, /快照已過期.*25 小時.*上次索引失敗.*解析不完整.*歷史不完整/);
  const staleMiss = await knowledge.query('tcp-infra', 'absent keyword');
  assert.equal(staleMiss.status, 'partial');
  assert.deepEqual(staleMiss.items, []);
  assert.match(staleMiss.message, /查無符合.*快照已過期/);
  const missing = indexFixture(t, { snapshots: false });
  const result = await indexReader(missing.path).query('tcp-infra', 'demo worker');
  assert.equal(result.status, 'unavailable');
  assert.deepEqual(result.items, []);
});

test('SQLite reports missing coverage and refuses unsupported schema versions', async t => {
  const { path } = indexFixture(t, { coverage: {} });
  const db = new DatabaseSync(path);
  db.prepare('INSERT INTO attempts VALUES (?, ?, ?)').run('another-repo', 'refs/heads/main', 'failed');
  db.close();
  const knowledge = indexReader(path);
  const partial = await knowledge.query('tcp-infra', 'demo worker');
  assert.equal(partial.status, 'partial');
  assert.match(partial.items[0].source, /解析覆蓋範圍不明/);
  assert.match(partial.message, /缺少快照/);
  const versioned = new DatabaseSync(path);
  versioned.exec('PRAGMA user_version=2');
  versioned.close();
  const unavailable = await knowledge.query('tcp-infra', 'demo worker');
  assert.equal(unavailable.status, 'unavailable');
  assert.match(unavailable.message, /版本不相容/);
});

test('SQLite rejects public permissions, symlinks, sidecars and missing files without recovery', async t => {
  const { path, dir } = indexFixture(t);
  const alias = join(dir, 'alias.sqlite3');
  const missing = join(dir, 'missing.sqlite3');
  symlinkSync(path, alias);
  for (const filename of [missing, alias]) {
    const result = await indexReader(filename).query('tcp-infra', 'demo worker');
    assert.equal(result.status, 'unavailable');
    assert.ok(!JSON.stringify(result).includes(filename));
  }
  chmodSync(path, 0o644);
  assert.equal((await indexReader(path).query('tcp-infra', 'demo worker')).status, 'unavailable');
  chmodSync(path, 0o600);
  chmodSync(dir, 0o755);
  assert.equal((await indexReader(path).query('tcp-infra', 'demo worker')).status, 'unavailable');
  chmodSync(dir, 0o700);
  const journal = Buffer.from('synthetic journal marker');
  writeFileSync(`${path}-journal`, journal, { mode: 0o600 });
  assert.equal((await indexReader(path).query('tcp-infra', 'demo worker')).status, 'unavailable');
  assert.deepEqual(readFileSync(`${path}-journal`), journal);
  assert.deepEqual(readdirSync(dir).sort(), ['alias.sqlite3', 'snapshot.sqlite3', 'snapshot.sqlite3-journal']);
});

test('SQLite rejects WAL even when no sidecars are present, and ignores unsafe provenance', async t => {
  const { path, dir } = indexFixture(t);
  const unsafe = await indexReader(path).query('tcp-infra', 'unsafe-source');
  assert.equal(unsafe.status, 'partial');
  assert.deepEqual(unsafe.items, []);
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.close();
  assert.deepEqual(readdirSync(dir), ['snapshot.sqlite3']);
  assert.equal((await indexReader(path).query('tcp-infra', 'demo worker')).status, 'unavailable');
  assert.deepEqual(readdirSync(dir), ['snapshot.sqlite3']);
});

test('Wiki sends one fixed, bounded graph-only request and returns escaped-by-caller plain text and provenance', async () => {
  const calls = [];
  const records = [
    { type: 'system', text: 'System result' },
    { scope: 'session', text: 'Out of scope result' },
    { text: '<b>Synthetic result</b>\nnext line', references: [{ url: 'https://wiki.example.test/page?pageId=42', document_name: '42_example.md', data_id: DATA_ID }] },
  ];
  const request = async (url, options) => { calls.push({ url, options }); return Response.json(records); };
  const knowledge = createRequirementKnowledge({ cogneeToken: TOKEN, request });
  assert.deepEqual(knowledge.sources, ['tcp-wiki']);
  const result = await knowledge.query('tcp-wiki', ' demo worker ');
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, 'https://cognee.curl.rs/api/v1/recall');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers['X-Api-Key'], TOKEN);
  assert.ok(options.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(options.body), {
    query: 'demo worker', datasets: ['tcp-onboard-wiki-v2'], scope: ['graph'], onlyContext: true, includeReferences: true, topK: 5,
  });
  assert.deepEqual(result, { status: 'ok', items: [{ text: '<b>Synthetic result</b> next line',
    source: `https://wiki.example.test/page?pageId=42 · 42_example.md · data_id ${DATA_ID}` }] });
});

test('Wiki retains Cognee evidence identifiers and reports missing usable links', async () => {
  const knowledge = wikiReader([
    { text: `Example context\nEvidence:\n- document_name: 42_example.md, data_id: ${DATA_ID}` },
    { text: 'Other context', references: [{ url: 'javascript:alert(1)' }, { url: 'https://member@wiki.example.test/page' },
      { url: 'https://wiki.example.test/page?token=example' }, { url: 'https://localhost/page' },
      { url: 'https://wiki.example.test/page%0A' }] },
  ]);
  const result = await knowledge.query('tcp-wiki', 'demo worker');
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.items, [
    { text: 'Example context', source: `42_example.md · data_id ${DATA_ID}` }, { text: 'Other context' },
  ]);
  assert.match(result.message, /缺少可用的來源連結/);
});

test('Wiki bounds result count and snippets, suppressing reflected config or token values', async () => {
  const indexPath = '/synthetic/private-index';
  const request = async () => Response.json([
    { text: `Reflection ${TOKEN}` }, { text: `Reflection ${indexPath}` },
    ...Array.from({ length: 8 }, (_, i) => ({ text: `Result ${i} ${'長'.repeat(600)}`, url: 'https://wiki.example.test/page' })),
  ]);
  const knowledge = createRequirementKnowledge({ cogneeToken: TOKEN, indexPath, request });
  const result = await knowledge.query('tcp-wiki', 'demo worker');
  assert.equal(result.status, 'partial');
  assert.equal(result.items.length, 5);
  assert.ok(result.items.every(item => item.text.length === 480));
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  assert.ok(!JSON.stringify(result).includes(indexPath));
});

test('Wiki distinguishes a valid empty result from transport, format and server errors', async () => {
  for (const records of [[], [{ search_type: 'SYSTEM', text: 'Status message' }], [{ text: 'No results found.' }]]) {
    const result = await wikiReader(records).query('tcp-wiki', 'demo worker');
    assert.equal(result.status, 'ok');
    assert.deepEqual(result.items, []);
    assert.match(result.message, /查無符合/);
  }
  const failureStubs = [
    async () => { throw new Error(`Synthetic transport error: ${TOKEN}`); },
    async () => Response.redirect('https://other.example.test/'),
    async () => Response.json({ error: TOKEN }, { status: 401 }),
    async () => Response.json({ unexpected: [] }),
    async () => Response.json([{ error: TOKEN }]),
    async () => Response.json([{ dataset_name: 'another-dataset', text: 'Out of scope result' }]),
    async () => new Response('not json'),
    async () => Response.json([{ text: 'x'.repeat(100_000) }]),
  ];
  for (const request of failureStubs) {
    const result = await createRequirementKnowledge({ cogneeToken: TOKEN, request }).query('tcp-wiki', 'demo worker');
    assert.equal(result.status, 'unavailable');
    assert.deepEqual(result.items, []);
    assert.ok(!JSON.stringify(result).includes(TOKEN));
  }
});

test('Wiki deadline aborts a stalled request without logging its error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let signal;
  const request = (_, options) => { signal = options.signal; return new Promise(() => {}); };
  const knowledge = createRequirementKnowledge({ cogneeToken: TOKEN, request });
  const pending = knowledge.query('tcp-wiki', 'demo worker');
  t.mock.timers.tick(5000);
  assert.deepEqual(await pending, { status: 'unavailable', items: [], message: 'Wiki 查詢逾時。' });
  assert.equal(signal.aborted, true);
});
