import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const reply = '## 摘要\n已查看紀錄 [1]\n## 重點\n- 已查看紀錄 [1]\n## 決策\n無\n## 待辦事項\n無';
const credentials = { username: 'recovery-fixture', password: 'synthetic-password' };

async function app(t, fault) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'meeting-recovery-'));
  const preload = path.join(data, 'fault.mjs');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    const fetchReal = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (!String(url).endsWith('/chat/completions')) return fetchReal(url, init);
      const prompt = JSON.parse(init.body).messages[1].content;
      if (!prompt.startsWith('結構：')) {
        if (process.env.TEST_FAULT === 'summary-checkpoint') { process.send?.('fault'); await new Promise(() => {}); }
        return Response.json({ choices: [{ message: { content: '{"hints":[]}' } }] });
      }
      await fs.appendFile(process.env.DATA_DIR + '/summary-calls', 'call\\n');
      if (process.env.TEST_FAULT === 'timeout') throw new DOMException('synthetic timeout', 'TimeoutError');
      return Response.json({ choices: [{ message: { content: ${JSON.stringify(reply)} } }] });
    };
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      if (process.env.TEST_FAULT === 'received' && to.includes('/runs/') && JSON.parse(await fs.readFile(from, 'utf8')).summaryResult) {
        process.send?.('fault'); await new Promise(() => {});
      }
      if (process.env.TEST_FAULT === 'saved' && to.endsWith('/meeting.json') && JSON.parse(await fs.readFile(from, 'utf8')).summaryRunId) {
        process.send?.('fault'); await new Promise(() => {});
      }
      if (process.env.TEST_FAULT === 'publish-error' && to.endsWith('/meeting.json') && JSON.parse(await fs.readFile(from, 'utf8')).status === 'done') {
        throw new Error('synthetic meeting snapshot publication failure');
      }
      return rename(from, to);
    };
  `);
  const portProbe = createServer();
  portProbe.listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  await new Promise(resolve => portProbe.close(resolve));
  const origin = `http://127.0.0.1:${port}/api`;
  let child, cookie = '';
  const stop = async (signal = 'SIGTERM') => {
    if (child && child.exitCode == null && child.signalCode == null) {
      const exited = once(child, 'exit');
      child.kill(signal);
      await exited;
    }
  };
  t.after(async () => { await stop(); await rm(data, { recursive: true, force: true }); });
  async function request(route, body, key) {
    const res = await fetch(origin + route, { signal: AbortSignal.timeout(3000), headers: { Cookie: cookie,
      ...(body && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      ...(body && { method: 'POST', body: JSON.stringify(body) }) });
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return { status: res.status, data: await res.json() };
  }
  async function start(mode) {
    child = spawn(process.execPath, ['--import', preload, 'server.js'], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], env: {
      ...process.env, TEST_FAULT: mode ?? '', DATA_DIR: data, PORT: String(port), OPENROUTER_API_KEY: '',
      LLM_PROVIDER: 'openai', OPENAI_BASE_URL: 'http://127.0.0.1:1/v1', OPENAI_API_KEY: 'synthetic',
    } });
    for (let i = 0; i < 100; i++) {
      try { if ((await request('/auth/me')).status === 200) return; } catch { /* address not bound yet */ }
      await delay(25);
    }
    throw new Error('synthetic instance did not start');
  }
  await start(fault);
  assert.equal((await request('/auth/register', credentials)).status, 201);
  const { data: meeting } = await request('/meetings', { title: 'Synthetic recovery' });
  const root = path.join(data, (await readdir(data)).find(name => /^\d{4}-/.test(name)), meeting.id);
  await writeFile(path.join(root, 'meeting.json'), JSON.stringify({ ...JSON.parse(await readFile(path.join(root, 'meeting.json'))),
    sections: [{ id: 'legacy', file: 'fixture.wav', transcribed: true }],
    participants: ['Synthetic participant'],
    segments: [{ start: 0, end: 2, speaker: 0, sectionId: 'legacy', raw: '已查看紀錄', text: '已查看紀錄' }],
  }));
  const route = `/meetings/${meeting.id}`;
  async function waitStatus(expected) {
    for (let i = 0; i < 100; i++) {
      const r = await request(route);
      if (r.data.status === expected) return r.data;
      await delay(25);
    }
    assert.fail(`meeting did not enter ${expected}`);
  }
  return { fault: () => once(child, 'message'), stop, restart: async () => { await start(); assert.equal((await request('/auth/login', credentials)).status, 200); },
    summarize: (key, body = {}) => request(route + '/summarize', body, key), waitStatus,
    calls: async () => (await readFile(path.join(data, 'summary-calls'), 'utf8')).trim().split('\n').length };
}

test('SIGKILL after summary response but before checkpoint requires explicit retry', { timeout: 12000 }, async t => {
  const a = await app(t, 'received'), first = randomUUID();
  const stoppedAt = a.fault();
  assert.equal((await a.summarize(first)).status, 202);
  await stoppedAt;
  await a.stop('SIGKILL');
  await a.restart();
  await a.waitStatus('recovery_required');
  assert.equal((await a.summarize(first)).status, 200);
  assert.equal((await a.summarize(randomUUID())).status, 409);
  assert.equal(await a.calls(), 1);
  const other = randomUUID();
  const results = await Promise.all([a.summarize(first, { confirmRecovery: true }), a.summarize(other, { confirmRecovery: true })]);
  assert.ok(results.every(r => [202, 409].includes(r.status)));
  await a.waitStatus('done');
  assert.equal(await a.calls(), 2);
});

test('SIGTERM after durable run save publishes on restart without another provider call', { timeout: 12000 }, async t => {
  const a = await app(t, 'saved'), key = randomUUID();
  const stoppedAt = a.fault();
  assert.equal((await a.summarize(key)).status, 202);
  await stoppedAt;
  await a.stop();
  await a.restart();
  const done = await a.waitStatus('done');
  assert.equal(done.summary, reply);
  assert.equal((await a.summarize(key)).status, 200);
  assert.equal(await a.calls(), 1);
});

test('failed meeting snapshot publication recovers the completed run on restart', { timeout: 12000 }, async t => {
  const a = await app(t, 'publish-error'), key = randomUUID();
  assert.equal((await a.summarize(key)).status, 202);
  await a.waitStatus('recovery_required');
  await a.stop();
  await a.restart();
  assert.equal((await a.waitStatus('done')).summary, reply);
  assert.equal(await a.calls(), 1);
});

test('summary timeout enters recovery without automatic provider retries', { timeout: 12000 }, async t => {
  const a = await app(t, 'timeout'), key = randomUUID();
  assert.equal((await a.summarize(key)).status, 202);
  await a.waitStatus('recovery_required');
  assert.equal((await a.summarize(key)).status, 200);
  assert.equal(await a.calls(), 1);
});

test('saved summary checkpoint survives interruption before optional hints and resumes with a new key', { timeout: 12000 }, async t => {
  const a = await app(t, 'summary-checkpoint');
  const stoppedAt = a.fault();
  assert.equal((await a.summarize(randomUUID())).status, 202);
  await stoppedAt;
  await a.stop();
  await a.restart();
  await a.waitStatus('recovery_required');
  assert.equal((await a.summarize(randomUUID(), { confirmRecovery: true })).status, 202);
  assert.equal((await a.waitStatus('done')).summary, reply);
  assert.equal(await a.calls(), 1);
});
