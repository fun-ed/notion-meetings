import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { candidatesFromPaths, buildAlignments, alignCandidate, scanTcpGlossary, aggregateCounts, loadTcpGlossary, applyTcpGlossary, defaultDataDir } from './tcp-glossary.js';
// All fixture identifiers are synthetic and generic; nothing here comes from the real repos.

test('candidatesFromPaths extracts identifiers only from allowlisted layouts', () => {
  const files = [
    'mgcp/charts/demo-platform/Chart.yaml',
    'mgcp/charts/demo-platform/templates/deploy.yaml',
    'v1sae/charts/demo-platform/values.yaml',
    'mgcp/charts/another-tool/README.md',
    'docs/notes.md',
    'mgcp/config/demo-platform/values-prod.yaml', // config tree is not an allowlisted layout
    'scripts/deploy.sh',
  ];
  const { candidates, matchedFiles } = candidatesFromPaths('app-eks', files);
  const terms = candidates.map(c => c.term).sort();
  assert.deepEqual(terms, ['another-tool', 'demo-platform']);
  const demo = candidates.find(c => c.term === 'demo-platform');
  assert.deepEqual(demo.kinds, ['chart']);
  assert.equal(matchedFiles, 4);
});

test('candidatesFromPaths covers infra, helm charts and images; rejects bad identifiers', () => {
  const infra = candidatesFromPaths('infra', [
    'deploy/demo-gateway/main.tf',
    'service/global/demo-scope/terragrunt.hcl',
    'service/regional/demo-scope/regional.hcl',
    'deploy/UPPER/x.tf', // invalid identifier, excluded
    'service/other-scope/x.hcl', // layout not allowlisted
  ]);
  assert.deepEqual(infra.candidates.map(c => `${c.term}:${c.kinds.join('+')}`).sort(), ['demo-gateway:deploy-component', 'demo-scope:service-scope']);

  const chc = candidatesFromPaths('common-helm-charts', ['internal/demo-chart/Chart.yaml', 'external/repositories/index.yaml']);
  assert.deepEqual(chc.candidates.map(c => c.term), ['demo-chart']);

  const images = candidatesFromPaths('common-images', ['images/demo-org/demo-image/Dockerfile', 'images/other-org/demo-image/Dockerfile']);
  assert.deepEqual(images.candidates.map(c => c.term), ['demo-image']);
});

test('alignment is exact-only: no fuzzy, no prefix stripping, ambiguous aliases dropped', () => {
  const approved = [
    { term: 'DemoService', aliases: ['demo-svc', 'shared-alias'] },
    { term: 'OtherService', aliases: ['shared-alias'] },
  ];
  const a = buildAlignments(approved);
  assert.deepEqual(alignCandidate('DemoService', a), { approved: true, alignedTo: 'DemoService', via: 'term' });
  assert.deepEqual(alignCandidate('demoservice', a).alignedTo, 'DemoService', 'case-insensitive exact term match');
  assert.deepEqual(alignCandidate('demo-svc', a).alignedTo, 'DemoService', 'exact alias match');
  assert.equal(alignCandidate('shared-alias', a).approved, false, 'alias owned by two terms is ambiguous');
  assert.equal(alignCandidate('demo-svc-extra', a).approved, false, 'no prefix matching');
  assert.equal(alignCandidate('demo', a).approved, false, 'no substring matching');
  assert.equal(alignCandidate('DemoService2', a).approved, false, 'no fuzzy matching');
});

test('scanTcpGlossary merges across repos and keeps candidates private by default', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-scan-'));
  for (const repo of ['app-eks', 'infra', 'common-helm-charts', 'common-images']) {
    fs.mkdirSync(path.join(root, repo), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: path.join(root, repo) });
  }
  const write = (repo, rel) => {
    const p = path.join(root, repo, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'x');
    execFileSync('git', ['add', rel], { cwd: path.join(root, repo) });
  };
  write('app-eks', 'mgcp/charts/demo-alpha/Chart.yaml');
  write('infra', 'deploy/demo-beta/main.tf');
  write('common-helm-charts', 'internal/demo-alpha/Chart.yaml'); // same identifier, second repo
  write('common-images', 'images/demo-org/demo-gamma/Dockerfile');
  fs.writeFileSync(path.join(root, 'app-eks', 'untracked-should-not-appear'), 'x'); // untracked: not a candidate source

  const result = await scanTcpGlossary({ root, approved: [{ term: 'Demo-Alpha', aliases: ['demo-beta'] }] });
  const byTerm = Object.fromEntries(result.entries.map(e => [e.term, e]));
  assert.equal(Object.keys(byTerm).length, 3);
  assert.deepEqual(byTerm['demo-alpha'].repos, ['app-eks', 'common-helm-charts'], 'same identifier merges across repos');
  assert.equal(byTerm['demo-alpha'].approved, true);
  assert.equal(byTerm['demo-beta'].alignedTo, 'Demo-Alpha', 'exact alias alignment');
  assert.equal(byTerm['demo-beta'].via, 'alias');
  assert.equal(byTerm['demo-gamma'].approved, false, 'unapproved stays a local candidate');
  assert.equal(byTerm['demo-gamma'].aliases.length, 0, 'scanner never invents aliases');
  for (const repo of ['app-eks', 'infra', 'common-helm-charts', 'common-images']) assert.equal(result.repos[repo].ok, true);

  const counts = aggregateCounts(result);
  assert.equal(counts.candidatesTotal, 3);
  assert.equal(counts.candidatesApproved, 2);
  assert.equal(counts.candidatesUnapproved, 1);
  assert.equal(counts.alignedByAlias, 1);
  assert.equal(counts.reposScanned, 4);
  fs.rmSync(root, { recursive: true, force: true });
});

test('scanTcpGlossary tolerates missing repos and reports them as skipped', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-scan-empty-'));
  const result = await scanTcpGlossary({ root, approved: [] });
  assert.equal(result.entries.length, 0);
  const counts = aggregateCounts(result);
  assert.equal(counts.reposMissingOrUnreadable, 4);
  fs.rmSync(root, { recursive: true, force: true });
});

test('loadTcpGlossary: missing or broken file yields empty glossary, never throws', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-load-'));
  const missing = await loadTcpGlossary(path.join(dir, 'nope.json'));
  assert.deepEqual(missing, { version: 1, generatedAt: null, glossary: [] });

  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{not json');
  assert.deepEqual((await loadTcpGlossary(broken)).glossary, []);

  const good = path.join(dir, 'tcp-glossary.json');
  fs.writeFileSync(good, JSON.stringify({ version: 1, generatedAt: '2026-01-01T00:00:00+08:00', glossary: [{ term: 'demo-term', aliases: [], approved: true, alignedTo: 'demo-term', repos: ['infra'], kinds: ['deploy-component'] }] }));
  const loaded = await loadTcpGlossary(good);
  assert.equal(loaded.glossary.length, 1);
  assert.equal(loaded.glossary[0].approved, true);
  assert.equal(loaded.generatedAt, '2026-01-01T00:00:00+08:00');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sync script writes atomic 0600 private file and never touches knowledge.json', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-sync-root-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'tcp-sync-data-'));
  fs.mkdirSync(path.join(root, 'infra'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: path.join(root, 'infra') });
  const rel = 'deploy/demo-one/main.tf';
  fs.mkdirSync(path.dirname(path.join(root, 'infra', rel)), { recursive: true });
  fs.writeFileSync(path.join(root, 'infra', rel), 'x');
  execFileSync('git', ['add', rel], { cwd: path.join(root, 'infra') });

  const knowledgePath = path.join(data, 'knowledge.json');
  fs.writeFileSync(knowledgePath, JSON.stringify({ glossary: [{ term: 'Demo-One', aliases: ['demo-one'] }], notes: [] }));
  const before = fs.readFileSync(knowledgePath, 'utf8');

  const out = execFileSync(process.execPath, ['scripts/sync-tcp-glossary.js', '--root', root, '--data-dir', data], { cwd: path.dirname(new URL(import.meta.url).pathname), encoding: 'utf8' });
  assert.match(out, /已更新/, 'prints aggregate summary');
  assert.ok(!out.includes('demo-one'), 'stdout never contains candidate identifiers');

  const outFile = path.join(data, 'tcp-glossary.json');
  const stat = fs.statSync(outFile);
  assert.equal(stat.mode & 0o777, 0o600);
  const doc = JSON.parse(fs.readFileSync(outFile, 'utf8'));
  assert.equal(doc.version, 1);
  assert.equal(doc.glossary.length, 1);
  assert.equal(doc.glossary[0].approved, true, 'exact alias match approves the candidate');
  assert.ok(!fs.readdirSync(data).some(f => /\.tmp/.test(f)), 'no temp files left behind');
  assert.equal(fs.readFileSync(knowledgePath, 'utf8'), before, 'knowledge.json untouched');
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(data, { recursive: true, force: true });
});

test('applyTcpGlossary rewrites only unambiguous alias-aligned scanned identifiers at token boundaries', () => {
  const approved = [
    { term: 'DemoService', aliases: ['demo-svc', 'shared-alias'] },
    { term: 'OtherService', aliases: ['shared-alias'] },
    { term: 'PlaneTool' },
  ];
  const scanned = [
    { term: 'demo-svc', approved: true, alignedTo: 'DemoService' },   // pre-aligned file entries; alignment is re-validated live
    { term: 'shared-alias', approved: true, alignedTo: 'DemoService' }, // ambiguous in knowledge: never rewritten
    { term: 'planetool', approved: true, alignedTo: 'PlaneTool', via: 'term' }, // exact term alignment: no rewrite needed
    { term: 'unrelated-tool', approved: false, alignedTo: null },
  ];
  const input = 'demo-svc 是重點，DEMO-SVC 也提過；但 demo-svc-extra、xdemo-svc、demo_svc、shared-alias、unrelated-tool 不動。';
  const out = applyTcpGlossary(input, approved, scanned);
  assert.equal(out.text, 'DemoService 是重點，DemoService 也提過；但 demo-svc-extra、xdemo-svc、demo_svc、shared-alias、unrelated-tool 不動。',
    'case-insensitive standalone tokens rewritten; hyphen/underscore-attached and ambiguous surfaces untouched');
  assert.deepEqual(out.replacements, [{ surface: 'demo-svc', approved: 'DemoService', count: 2 }]);

  const noCascade = applyTcpGlossary('demo-svc', approved, [{ term: 'demo-svc' }]);
  assert.equal(noCascade.text, 'DemoService', 'single pass rewrites once');
  assert.equal(applyTcpGlossary('demo-svc', approved, []).text, 'demo-svc', 'not in scanned entries: no rewrite');
  assert.equal(applyTcpGlossary('demo-svc', [], [{ term: 'demo-svc' }]).text, 'demo-svc', 'no approved knowledge: no rewrite');
  assert.deepEqual(applyTcpGlossary('', approved, scanned), { text: '', replacements: [] });
  assert.deepEqual(applyTcpGlossary(null, approved, scanned), { text: null, replacements: [] });
});

test('defaultDataDir follows server convention: repo data dir in source, DATA_DIR override wins', () => {
  const dir = defaultDataDir();
  const backup = process.env.DATA_DIR;
  delete process.env.DATA_DIR;
  try {
    assert.equal(defaultDataDir(), path.join(path.dirname(new URL(import.meta.url).pathname), 'data'));
    process.env.DATA_DIR = '/tmp/somewhere-else';
    assert.equal(defaultDataDir(), '/tmp/somewhere-else');
  } finally {
    if (backup === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = backup;
  }
  assert.equal(typeof dir, 'string');
});
