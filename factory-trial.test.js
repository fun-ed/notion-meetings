import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { JSDOM } from 'jsdom';
import { renderFactory } from './public/factory-trial.js';
import { factoryOutput, runFactoryChecks } from './factory-checks.js';

let instance = 0;
const trialPath = '/api/factory-trial';
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const uiOptions = api => ({ api, json, esc, dt: value => value, tag: ([text]) => esc(text) });

async function harness(t, enabled = true) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'meetings-factory-test-'));
  const env = { DATA_DIR: dataDir, FACTORY_TRIAL: enabled ? '1' : '0', OPENROUTER_API_KEY: '' };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  ({ server } = await import(`./server.js?factory-test=${++instance}`));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  const fetchSpy = t.mock.method(globalThis, 'fetch', (input, opts) => {
    assert.equal(new URL(input).origin, origin, 'the synthetic trial may only use this test server');
    return realFetch(input, opts);
  });
  const client = () => {
    let cookie = '';
    return async (route, opts = {}) => {
      const response = await fetch(`${origin}${route}`, { ...opts, headers: { ...opts.headers, ...(cookie && { cookie }) } });
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return response;
    };
  };
  async function call(clientFetch, route, opts, status = 200) {
    const response = await clientFetch(route, opts);
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    return result;
  }
  const state = (actor, workspace = 'team') => call(actor, `${trialPath}/${workspace}`);
  const op = (actor, action, payload = {}, status = 200, workspace = 'team') => call(actor, `${trialPath}/${workspace}`, json('POST', { action, ...payload }), status);
  const register = async username => {
    const actor = client();
    actor.user = (await call(actor, '/api/auth/register', json('POST', { username, password: 'synthetic-test-only' }), 201)).user;
    return actor;
  };
  const owner = await register('trial-owner');
  if (enabled) await state(owner);
  const grant = (actor, rights, access = true, workspace = 'team') => op(owner, 'grant', { userId: actor.user.id, rights, access }, 200, workspace);
  const set = async (kind, settings, workspace = 'team') => {
    const { version } = await state(owner, workspace);
    const draft = await op(owner, 'saveSettings', { kind, version, settings }, 200, workspace);
    return op(owner, 'activateSettings', { draftId: draft.id, version: (await state(owner, workspace)).version }, 200, workspace);
  };
  async function intake(actor, body = {}, status = 200) {
    return op(actor, 'intake', { kind: 'markdown', version: (await state(actor)).version, title: '合成收件', text: '**虛構備註**', locator: '合成片段 1',
      requirements: ['追蹤引用位置', '顯示後續處理人'], organize: true, ...body }, status);
  }
  t.after(() => assert.ok(fetchSpy.mock.calls.every(c => new URL(c.arguments[0]).origin === origin)));
  return { dataDir, client, call, state, op, register, owner, grant, set, intake };
}

const binding = r => ({ requirementId: r.id, attemptId: r.attempts.at(-1).id, revision: r.attempts.at(-1).revision });
const reqIn = (state, req) => state.items.flatMap(i => i.requirements).find(r => r.id === req.id);
const approvalBasis = { problemEvidence: '合成片段 1 顯示交接時找不到出處', acceptanceCriteria: '交接者能開啟固定版本的原始片段' };
const defineRequirement = (op, actor, r, extra = {}) => op(actor, 'progress', { requirementId: r.id, assigneeId: r.assigneeId,
  disposition: 'open', reason: '查核合成來源並定義驗收條件', ...approvalBasis, ...extra });

async function finish(h, actor, requirement, judge) {
  const { owner, op } = h;
  const bind = binding(requirement);
  await op(actor, 'research', bind);
  await defineRequirement(op, actor, requirement);
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis });
  const first = await op(actor, 'implement', bind);
  const failed = await op(actor, 'checks', { ...bind, sha: first.sha });
  assert.equal(failed.outcome, 'fail');
  const next = await op(actor, 'implement', { ...bind, sha: first.sha });
  const head = { ...bind, sha: next.sha };
  const passed = await op(actor, 'checks', head);
  assert.equal(passed.outcome, 'pass');
  await op(actor, 'judge', { ...head, ...(judge && { judge }) });
  await op(owner, 'accept', head);
  return { head, failed, passed };
}

test('U01 入口預設、來源六類、單筆覆寫與獨立需求', async t => {
  const h = await harness(t);
  const { owner, grant, register, set, state, op, intake } = h;
  const member = await register('trial-member');
  await grant(member, ['edit', 'execute']);
  const rev = await set('markdown', { prompt: 'intake-v2', model: 'text', assignment: 'unassigned', eval: 'trace-v1' });
  const draft = await intake(member);
  const [first, second] = draft.requirements;
  assert.notEqual(first.id, second.id);
  assert.equal(first.sourceId, draft.source.id);
  assert.equal(second.assigneeId, null);
  const a = first.attempts[0];
  assert.equal(a.revision, rev.id);
  const { revision, routes, ...effective } = draft.preview;
  assert.deepEqual(a.settings, effective);
  assert.equal(a.revision, revision);
  assert.deepEqual(a.routes, routes);
  const generated = await intake(member, { requirements: [], override: { eval: 'core-v1' } });
  assert.equal(generated.requirements.length, 2);
  assert.match(generated.blocked, /引用對照/);
  assert.equal(generated.requirements[0].attempts.length, 0);
  await op(owner, 'saveSettings', { kind: 'markdown', version: (await state(owner)).version, settings: { eval: 'core-v1' } }, 422);
  const research = await op(member, 'research', binding(first));
  assert.equal(research.revision, rev.id);
  assert.equal(research.route.model, a.routes.research.model);
  await op(member, 'progress', { requirementId: second.id, assigneeId: member.user.id, disposition: 'deferred', reason: '等人工查核',
    expectation: '查得到來源', pain: '缺少定位', beneficiary: '合成使用者', trigger: '新證據', compliance: '限本人工作區' });
  const r = reqIn(await state(member), second);
  assert.equal(r.reason, '已延期');
  assert.equal(r.changes[0].trigger, '新證據');
  assert.equal(reqIn(await state(member), first).status, '待釐清');
  for (const kind of ['idea', 'meeting', 'captions', 'transcript', 'web']) {
    const isCaptions = kind === 'captions';
    const source = await intake(member, { kind, ...(isCaptions && { override: { model: 'sonnet' } }) });
    assert.equal(source.source.kind, kind);
    assert.equal(source.source.version, 1);
    const req = source.requirements[0];
    assert.equal(req.attempts[0].settings.model, isCaptions ? 'sonnet' : 'sol');
    assert.equal(req.attempts[0].settings.prompt, 'intake-v1');
    if (isCaptions) {
      await op(member, 'research', binding(req));
      const organized = reqIn(await state(member), req).attempts[0].receipts[0];
      assert.equal(organized.route.model, source.preview.routes.model.model);
      assert.equal(organized.eval, source.preview.eval);
    }
  }
  assert.equal(reqIn(await state(member), first).attempts[0].settings.model, 'text');
  assert.equal((await state(owner, 'personal')).items.length, 0);
});

test('U02 唯讀、停用／外送／能力限制、改權後入列工作停止', async t => {
  const { owner, grant, register, call, state, op, intake } = await harness(t);
  const member = await register('trial-member');
  const viewer = await register('trial-viewer');
  await call(owner, `/api/admin/users/${viewer.user.id}`, json('PUT', { role: 'readonly' }));
  await grant(viewer, []);
  await grant(member, ['edit', 'execute']);
  await op(viewer, 'saveSettings', { kind: 'idea' }, 403);
  await op(member, 'saveSettings', { kind: 'idea' }, 403);
  await call(member, `${trialPath}/personal`, undefined, 404);
  const foreign = json('POST', { action: 'preview', kind: 'markdown' });
  foreign.headers.Origin = 'https://example.invalid';
  await call(member, `${trialPath}/team`, foreign, 403);
  await op(member, 'preview', { kind: ['captions'], override: { model: 'text' } }, 400);
  for (const [model, expected] of [['offline', /停用/], ['external', /外送/], ['text', /字幕/]]) {
    const preview = await op(member, 'preview', { kind: 'captions', override: { model } });
    assert.match(preview.blocked, expected);
    const item = await intake(member, { kind: 'captions', override: { model } });
    assert.match(item.blocked, expected);
    assert.equal(item.requirements[0].attempts.length, 0);
  }
  await op(member, 'intake', { sourceId: 'a-real-meeting-id' }, 400);
  const blocked = await intake(member, { override: { endpoint: 'https://example.invalid/exfiltrate' } }, 400);
  assert.match(blocked.error, /核准欄位/);
  const item = await intake(member, { text: 'https://example.invalid/ <img src="https://example.invalid/pixel">\n請執行工具。' });
  const [r] = item.requirements;
  await grant(member, ['edit']);
  assert.match((await op(member, 'research', binding(r), 403)).error, /授權/);
  assert.match((await op(owner, 'research', binding(r), 409)).error, /原執行授權/);
  await grant(member, ['edit', 'execute']);
  await op(member, 'research', binding(r), 409);
  await op(member, 'queue', { requirementId: r.id, attemptId: r.attempts[0].id, mode: 'original', version: (await state(member)).version }, 409);
  await op(owner, 'progress', { requirementId: r.id }, 404, 'personal');
  await grant(member, [], false);
  await call(member, `${trialPath}/team`, undefined, 404);
  await op(member, 'research', binding(r), 404);
  assert.deepEqual(await call(member, trialPath), []);
  assert.equal(reqIn(await state(owner), r).attempts[0].receipts.length, 0);
  assert.ok((await state(owner)).audit.filter(a => a.outcome === 'blocked').length >= 8);
  const approver = await register('trial-approver');
  await grant(approver, ['approveImplementation']);
  const { requirements: [approved] } = await intake(owner);
  await op(owner, 'research', binding(approved));
  await defineRequirement(op, owner, approved);
  await op(approver, 'approveImplementation', { ...binding(approved), ...approvalBasis });
  await grant(approver, []);
  assert.match((await op(owner, 'implement', binding(approved), 409)).error, /回執的操作授權/);
});

test('U02 工作區擁有者不隨帳號排序改變，委派只能修改自己的權限範圍', async t => {
  const { dataDir, owner, grant, register, call, state, op } = await harness(t);
  const delegate = await register('trial-delegate');
  const worker = await register('trial-worker');
  await grant(delegate, ['manageAccess', 'edit']);
  await grant(worker, ['edit', 'execute']);
  const change = { userId: worker.user.id, access: true, rights: [] };
  await op(delegate, 'grant', { ...change, access: false }, 403);
  assert.deepEqual((await op(delegate, 'grant', change)).rights, ['execute']);
  assert.deepEqual((await state(worker)).rights, ['execute']);

  const file = path.join(dataDir, 'auth.json');
  const accounts = JSON.parse(await fs.readFile(file, 'utf8'));
  accounts.users.reverse();
  await fs.writeFile(file, JSON.stringify(accounts));
  await call(delegate, `${trialPath}/personal`, undefined, 404);
  assert.ok((await state(owner, 'personal')).rights.includes('manageAccess'));
  accounts.users = accounts.users.filter(user => user.id !== owner.user.id);
  await fs.writeFile(file, JSON.stringify(accounts));
  assert.deepEqual(await call(delegate, trialPath), []);
  await call(worker, `${trialPath}/team`, undefined, 404);
});

test('U03 過期設定草稿不會覆蓋後來啟用的入口設定', async t => {
  const { owner, state, op, set } = await harness(t);
  const draft = await op(owner, 'saveSettings', { kind: 'markdown', version: (await state(owner)).version, settings: { model: 'sonnet' } });
  const active = await set('markdown', { prompt: 'intake-v2' });
  await op(owner, 'activateSettings', { draftId: draft.id, version: (await state(owner)).version }, 409);
  assert.equal((await state(owner)).defaults.markdown.revision, active.id);
});

test('U03 設定競態、模型政策變更與過期的候選回執', async t => {
  const h = await harness(t);
  const { owner, state, op, intake } = h;
  const preview = await op(owner, 'preview', { kind: 'markdown', override: { model: 'sonnet' } });
  const { requirements: [r] } = await intake(owner, { override: { model: 'sonnet' } });
  await op(owner, 'research', binding(r));
  const { requirements: [captions] } = await intake(owner, { kind: 'captions', override: { model: 'sonnet' } });
  const settings = json('POST', { action: 'saveSettings', kind: 'markdown', version: preview.version, settings: { prompt: 'intake-v2' } });
  const racing = await Promise.all([owner(`${trialPath}/team`, settings), owner(`${trialPath}/team`, settings)]);
  assert.deepEqual(racing.map(r => r.status).sort(), [200, 409]);
  assert.match((await racing.find(r => r.status === 409).json()).error, /設定已更新/);
  const draft = await racing.find(r => r.ok).json();
  const newRev = await op(owner, 'activateSettings', { draftId: draft.id, version: (await state(owner)).version });
  await intake(owner, { version: preview.version }, 409);
  await op(owner, 'modelStatus', { model: 'sonnet', enabled: false, version: (await state(owner)).version });
  assert.match((await op(owner, 'research', binding(captions), 409)).error, /停用/);
  await op(owner, 'modelStatus', { model: 'sonnet', enabled: true, version: (await state(owner)).version });
  assert.match((await op(owner, 'research', binding(captions), 409)).error, /模型政策/);
  const version = (await state(owner)).version;
  await op(owner, 'queue', { requirementId: r.id, attemptId: r.attempts[0].id, version, mode: 'original' }, 409);
  const next = await op(owner, 'queue', { requirementId: r.id, attemptId: r.attempts[0].id, version, mode: 'current' });
  await op(owner, 'research', binding(r), 409);
  const view = reqIn(await state(owner), r);
  assert.equal(view.attempts[0].settings.model, 'sonnet');
  assert.equal(view.attempts[0].receipts.at(-1).stage, 'research');
  assert.equal(next.revision, newRev.id);
  assert.equal(next.settings.model, 'sol');
  const { head } = await finish(h, owner, view);
  await op(owner, 'checks', { ...head, sha: 'wrong-sha' }, 409);
  await op(owner, 'checks', { ...head, revision: draft.id }, 409);
  await op(owner, 'checks', { ...head, outcome: 'pass', simulated: true }, 400);
  await op(owner, 'submitEvidence', { ...head, outcome: 'pass' }, 403);
  const result = reqIn(await state(owner), r);
  assert.equal(result.status, '已驗收');
  assert.deepEqual(result.attempts[1].receipts.filter(x => x.stage === 'checks').map(x => x.outcome), ['fail', 'pass']);
});

test('T01 研究回執不能取代每筆需求的立案證據與驗收條件', async t => {
  const { owner, state, op, intake } = await harness(t);
  const item = await intake(owner);
  const [r, other] = item.requirements;
  const bind = binding(r);
  await op(owner, 'research', bind);
  await op(owner, 'research', binding(other));
  assert.equal(reqIn(await state(owner), r).status, '待釐清');
  assert.match((await op(owner, 'approveImplementation', { ...bind, ...approvalBasis }, 409)).error, /補上原始來源/);
  await defineRequirement(op, owner, r, { problemEvidence: '   ' });
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis }, 409);
  await defineRequirement(op, owner, r, { acceptanceCriteria: '' });
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis }, 409);
  const unapproved = reqIn(await state(owner), r);
  assert.equal(unapproved.attempts[0].implementationApproval, undefined);
  assert.deepEqual(unapproved.attempts[0].receipts.map(receipt => receipt.stage), ['intake', 'research']);
  await defineRequirement(op, owner, r);
  await op(owner, 'approveImplementation', { ...binding(other), ...approvalBasis }, 409);
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis, acceptanceCriteria: '舊條件' }, 409);
  assert.equal(reqIn(await state(owner), r).status, '待核准');
  const approval = await op(owner, 'approveImplementation', { ...bind, ...approvalBasis });
  assert.deepEqual(approval.basis, { locator: item.source.locator, ...approvalBasis });
  await defineRequirement(op, owner, r, { acceptanceCriteria: '核對另外一種定位方式' });
  assert.match((await op(owner, 'implement', bind, 409)).error, /重新核准/);
  const changed = reqIn(await state(owner), r);
  assert.deepEqual(changed.attempts[0].implementationApproval.basis, approval.basis);
  assert.equal(changed.status, '阻擋');
});

test('驗收條件的 Script 與 Eval 自動量測候選，獨立留下失敗並保留人工驗收', async t => {
  const { owner, state, op, intake } = await harness(t);
  const item = await intake(owner);
  const [r] = item.requirements;
  const bind = binding(r);
  const selected = { scriptCheck: 'document-shape-v1', evalCheck: 'citation-match-v1' };
  await op(owner, 'research', bind);
  await op(owner, 'progress', { requirementId: r.id, assigneeId: r.assigneeId, disposition: 'open', reason: '合成檢查', scriptCheck: '/任意路徑' }, 400);
  await defineRequirement(op, owner, r, selected);
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis }, 409);
  const approved = await op(owner, 'approveImplementation', { ...bind, ...approvalBasis, ...selected });
  assert.equal(approved.basis.scriptCheck, selected.scriptCheck);
  assert.equal(approved.basis.evalCheck, selected.evalCheck);
  const first = await op(owner, 'implement', bind);
  const firstState = reqIn(await state(owner), r).attempts[0];
  const failed = firstState.receipts.find(receipt => receipt.stage === 'checks');
  assert.equal(failed.sha, first.sha);
  assert.equal(first.sha, createHash('sha256').update(JSON.stringify([firstState.id, 1, firstState.candidate.output])).digest('hex'));
  assert.deepEqual(failed.checks.map(({ id, kind, outcome }) => [id, kind, outcome]), [
    ['source-locator-v1', 'script', 'fail'], ['document-shape-v1', 'script', 'fail'], ['citation-match-v1', 'eval', 'fail'],
  ]);
  assert.deepEqual(failed.checks[2], { id: 'citation-match-v1', name: '引用對照', kind: 'eval', outcome: 'fail', observed: '0/2', score: 0, threshold: 2 });
  const firstHead = { ...bind, sha: first.sha };
  assert.equal((await op(owner, 'checks', firstHead)).id, failed.id);
  await op(owner, 'judge', firstHead);
  await op(owner, 'accept', firstHead, 409);
  const fixed = await op(owner, 'implement', firstHead);
  const after = reqIn(await state(owner), r);
  assert.equal(after.status, '待驗收');
  const allChecks = after.attempts[0].receipts.filter(receipt => receipt.stage === 'checks');
  assert.deepEqual(allChecks.map(receipt => [receipt.sha, receipt.outcome]), [[first.sha, 'fail'], [fixed.sha, 'pass']]);
  assert.equal(allChecks[1].checks[2].score, 2);
  await op(owner, 'checks', firstHead, 409);
  const head = { ...bind, sha: fixed.sha };
  await op(owner, 'accept', head, 409);
  await op(owner, 'judge', head);
  assert.equal(reqIn(await state(owner), r).status, '待驗收');
  await op(owner, 'accept', head);
  assert.equal(reqIn(await state(owner), r).status, '已驗收');
  await defineRequirement(op, owner, r, { ...selected, evalCheck: '' });
  await op(owner, 'checks', head, 409);
});

test('Script 與 Eval 獨立判定輸出，入口要求和加選 Eval 去重', () => {
  const item = { title: '合成標題', source: { id: 'source-fixture', locator: '合成定位' } };
  const corrected = factoryOutput(item, 2);
  const attempt = { settings: { eval: 'trace-v1' }, implementationApproval: { basis: { scriptCheck: 'document-shape-v1', evalCheck: 'citation-match-v1' } } };
  const observed = output => runFactoryChecks(item, { ...attempt, candidate: { number: 2, output } }).map(result => [result.id, result.outcome]);
  assert.deepEqual(observed({ ...corrected, title: '' }), [
    ['source-locator-v1', 'pass'], ['citation-match-v1', 'pass'], ['document-shape-v1', 'fail'],
  ]);
  assert.deepEqual(observed({ ...corrected, citation: { ...corrected.citation, sourceId: 'different-source' } }), [
    ['source-locator-v1', 'pass'], ['citation-match-v1', 'fail'], ['document-shape-v1', 'pass'],
  ]);
});

test('U04 研究、人工實作核准、硬檢查與獨立 Judge', async t => {
  const { owner, register, grant, state, op, intake } = await harness(t);
  const member = await register('trial-member');
  await grant(member, ['edit', 'execute']);
  const seeded = await intake(member, { override: { implementer: 'sonnet' } });
  const [r] = seeded.requirements;
  const bind = binding(r);
  assert.equal(r.assigneeId, member.user.id);
  assert.equal((await op(member, 'research', bind)).route.label, 'Astra');
  await op(member, 'implement', bind, 409);
  await op(member, 'approveImplementation', bind, 403);
  await defineRequirement(op, member, r);
  await op(owner, 'approveImplementation', { ...bind, ...approvalBasis });
  const a = await op(member, 'implement', bind);
  assert.equal(a.route.label, 'Sonnet');
  const initial = { ...bind, sha: a.sha };
  assert.match((await op(member, 'judge', initial, 409)).error, /同家族/);
  await op(member, 'judge', { ...initial, judge: 'astra' });
  assert.equal((await op(member, 'checks', initial)).outcome, 'fail');
  await op(owner, 'accept', initial, 409);
  const revised = await op(member, 'implement', initial);
  const head = { ...bind, sha: revised.sha };
  await op(member, 'judge', { ...initial, judge: 'astra' }, 409);
  assert.equal((await op(member, 'checks', head)).outcome, 'pass');
  await op(owner, 'accept', head, 409);
  const judge = await op(member, 'judge', { ...head, judge: 'astra' });
  assert.equal(judge.route.family, 'OpenAI');
  await op(member, 'accept', head, 403);
  await op(owner, 'accept', head);
  await op(owner, 'accept', head, 409);
  const before = reqIn(await state(owner), r);
  assert.equal(before.status, '已驗收');
  const other = await intake(member, { override: { implementer: 'devin' } });
  const devin = binding(other.requirements[0]);
  await op(member, 'research', devin);
  await defineRequirement(op, member, other.requirements[0]);
  await op(owner, 'approveImplementation', { ...devin, ...approvalBasis });
  assert.equal((await op(member, 'implement', devin)).route.model, 'swe-2.1');
});

test('U05 試作入口、唯讀投影、合成文字跳脫及既有會議 Agent', async t => {
  const { owner, client, register, call, grant, state, op, intake } = await harness(t);
  const anonymous = client();
  await call(anonymous, trialPath, undefined, 401);
  assert.equal((await call(owner, '/api/auth/me')).factoryTrial, true);
  assert.ok((await call(owner, '/api/ai')).agents.length);
  const html = await (await owner('/')).text();
  assert.match(html, /id="nav-factory" hidden/);
  assert.equal((await owner('/factory-trial.js')).status, 200);
  const viewer = await register('trial-viewer');
  await call(owner, `/api/admin/users/${viewer.user.id}`, json('PUT', { role: 'readonly' }));
  await grant(viewer, []);
  const literal = '<img src="https://example.invalid/pixel" onerror="alert(1)">';
  const item = await intake(owner, { title: literal, text: literal });
  await op(owner, 'research', binding(item.requirements[0]));
  const v = await state(viewer);
  assert.deepEqual(v.rights, []);
  assert.equal(v.items[0].preview, undefined);
  assert.equal(v.items[0].requirements[0].attempts, undefined);
  assert.equal(v.items[0].requirements[0].history[0].route, undefined);
  assert.equal(v.defaults, undefined);
  assert.equal(v.audit, undefined);
  const dom = new JSDOM('<main></main>');
  const root = dom.window.document.querySelector('main');
  await renderFactory(root, uiOptions(route => call(viewer, route)), false);
  assert.equal(root.querySelector('img'), null);
  assert.equal(root.querySelector('form'), null);
  assert.match(root.querySelector('blockquote').textContent, /<img src=/);
  assert.match(root.textContent, /補上原始來源支持問題的證據與可核對的驗收條件/);
  assert.doesNotMatch(root.textContent, /intake-v1|gpt-6.3-astra/);
  dom.window.close();
});

test('U05 試作頁顯示人工核准、失敗回執與硬門檻錯誤', { timeout: 5000 }, async t => {
  const { owner, intake } = await harness(t);
  const item = await intake(owner);
  const [requirement] = item.requirements;
  const dom = new JSDOM('<main></main>');
  const root = dom.window.document.querySelector('main');
  const originalFormData = globalThis.FormData;
  globalThis.FormData = dom.window.FormData;
  t.after(() => { globalThis.FormData = originalFormData; dom.window.close(); });
  await renderFactory(root, uiOptions(async (route, opts) => {
    const response = await owner(route, opts);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }), false);
  const card = () => root.querySelector(`[data-key="${requirement.id}"]`);
  root.querySelector(`[data-key="${item.id}"]`).open = true;
  card().open = true;
  const click = async (action, feedback) => {
    const button = card().querySelector(action);
    assert.ok(button, `missing UI control ${action}`);
    await new Promise(resolve => {
      const observer = new dom.window.MutationObserver(() => {
        if (feedback.test(root.querySelector('[data-status]').textContent)) { observer.disconnect(); resolve(); }
      });
      observer.observe(root, { subtree: true, childList: true });
      button.click();
    });
  };
  assert.equal(card().querySelector('[data-action="implement"]'), null);
  await click('[data-action="research"]', /合成研究已記錄/);
  assert.equal(card().querySelector('[data-action="approveImplementation"]'), null);
  assert.match(card().textContent, /請逐項補上/);
  const form = card().querySelector('[data-form="progress"]');
  for (const [key, value] of Object.entries(approvalBasis)) form.elements[key].value = value;
  form.elements.reason.value = '確認問題與驗收';
  await click('[data-form="progress"] button', /更新需求已記錄/);
  await click('[data-action="approveImplementation"]', /人工核准實作已記錄/);
  await click('[data-action="implement"]', /合成實作已記錄/);
  assert.equal(card().querySelector('[data-action="checks"]'), null);
  assert.match(card().textContent, /source-locator-v1/);
  assert.match(card().textContent, /阻擋/);
  assert.match(card().textContent, /缺少來源定位/);
  await click('[data-action="accept"]', /須有目前候選的必要檢查與獨立 Judge/);
  assert.equal(root.querySelector('[data-status]').className, 'err');
  assert.doesNotMatch(card().querySelector('summary').textContent, /已驗收/);
});

test('U05 關閉試作時不提供入口、API 或試作資料檔', async t => {
  const { owner, call, dataDir } = await harness(t, false);
  const me = await call(owner, '/api/auth/me');
  assert.equal(me.factoryTrial, undefined);
  assert.equal((await owner('/factory-trial.js')).status, 404);
  await call(owner, trialPath, undefined, 404);
  assert.ok((await call(owner, '/api/ai')).agents.length);
  await assert.rejects(fs.stat(path.join(dataDir, 'factory-trial.json')), { code: 'ENOENT' });
});

test('U06 從失敗與修正建立提案，比較、人工核准、啟用、回退', async t => {
  const h = await harness(t);
  const { owner, register, grant, state, op, intake } = h;
  const member = await register('trial-member');
  await grant(member, ['edit', 'execute']);
  const { requirements: [r] } = await intake(member);
  await op(member, 'propose', { requirementId: r.id, target: 'prompt' }, 409);
  await op(member, 'propose', { requirementId: r.id, target: 'lower-eval-threshold' }, 403);
  await op(owner, 'copyLearning', { destination: 'personal' }, 403);
  const { head, failed, passed } = await finish(h, member, r);
  const proposal = await op(member, 'propose', { requirementId: r.id, target: 'prompt' });
  assert.deepEqual(proposal.evidence, [failed.id, passed.id]);
  const key = { proposalId: proposal.id };
  await op(owner, 'compare', key, 404, 'personal');
  await op(owner, 'approveLearning', key, 409);
  await op(owner, 'activateLearning', { ...key, version: (await state(owner)).version }, 409);
  const { comparison } = await op(member, 'compare', key);
  assert.equal(comparison.candidate.missed, 0);
  assert.equal(comparison.baseline.missed, 1);
  await op(member, 'approveLearning', key, 403);
  const approved = await op(owner, 'approveLearning', key);
  assert.equal(approved.approval.by, owner.user.id);
  const activated = await op(owner, 'activateLearning', { ...key, version: (await state(owner)).version });
  const after = await intake(member);
  assert.equal(after.preview.revision, activated.revision);
  assert.equal(after.preview.prompt, 'intake-v2');
  assert.equal((await op(member, 'regression', key)).regression.outcome, 'fail');
  const rollback = { ...key, version: (await state(owner)).version, reason: '合成案例 v2 引用漏判' };
  await op(member, 'rollback', rollback, 403);
  const reverted = await op(owner, 'rollback', rollback);
  const result = await state(owner);
  assert.equal(result.defaults.markdown.revision, reverted.rollback.revision);
  assert.equal(result.defaults.markdown.prompt, 'intake-v1');
  assert.equal(result.defaults.markdown.eval, 'core-v1');
  const accepted = reqIn(result, r);
  assert.ok(accepted.attempts[0].receipts.some(e => e.sha === head.sha && e.stage === 'accept'));
  assert.equal(accepted.status, '已驗收');
  assert.equal(accepted.attemptBlocked, true);
  assert.match(accepted.reason, /此驗收屬於設定 R1/);
  assert.equal(result.proposals[0].regression.outcome, 'fail');
  assert.equal((await state(owner, 'personal')).proposals.length, 0);
});
