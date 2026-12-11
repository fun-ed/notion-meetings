import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertDataTransfer, externalKnowledge, externalTerms } from './data-policy.js';

const openrouter = 'https://openrouter.ai/api/v1/audio/transcriptions';

test('review destination needs explicit permission, and channel allowlists are independent', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'data-policy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = process.env.MEETINGS_DATA_POLICY;
  delete process.env.MEETINGS_DATA_POLICY;
  t.after(() => { if (before !== undefined) process.env.MEETINGS_DATA_POLICY = before; });
  await assertDataTransfer('asr', openrouter, dir);
  await assert.rejects(assertDataTransfer('audioVerification', openrouter, dir), { status: 403 });
  const file = path.join(dir, 'transmission-policy.json');
  await writeFile(file, JSON.stringify({ asr: ['https://openrouter.ai'], audioVerification: ['https://openrouter.ai'],
    llm: ['http://127.0.0.1:3425'], magpie: [], notion: ['https://api.notion.com'] }), { mode: 0o600 });
  await assertDataTransfer('audioVerification', openrouter, dir);
  await assert.rejects(assertDataTransfer(['llm', 'magpie'], 'http://127.0.0.1:3425/v1', dir), { status: 403 });
  await assert.rejects(assertDataTransfer('asr', 'https://openrouter.ai.example.org', dir), { status: 403 });
  await assert.rejects(assertDataTransfer('audioVerification', 'https://api.notion.com', dir), { status: 403 });
  await assertDataTransfer('notion', 'https://api.notion.com/v1/pages', dir);
  await writeFile(file, '{');
  await assert.rejects(assertDataTransfer('asr', openrouter, dir), { status: 403 });
});

test('local and destination-ineligible glossary entries never contribute outbound hints or background', () => {
  const local = { term: 'Synthetic Private', scope: 'local-only', aliases: ['private-alias'] };
  const asr = { term: 'Synthetic ASR', scope: 'external-provider-approved', destinations: ['asr'] };
  const llm = { term: 'Synthetic LLM', scope: 'external-provider-approved', destinations: ['llm', 'magpie'] };
  const knowledge = { glossary: [local, asr, llm, { term: 'Unclassified' }], notes: ['unclassified', { text: 'summary only', scope: 'external-provider-approved', destinations: ['llm'] }] };
  assert.deepEqual(externalKnowledge(knowledge, ['llm', 'magpie']), { glossary: [llm], notes: [] });
  assert.deepEqual(externalKnowledge(knowledge, 'llm').notes, ['summary only']);
  assert.deepEqual(externalKnowledge(knowledge, 'asr').glossary, [asr]);
  assert.deepEqual(externalTerms(knowledge, 'asr', ['private-alias', 'Synthetic Private', 'Synthetic LLM', 'Unclassified', 'Synthetic ASR', 'Explicit meeting term']),
    ['Synthetic ASR', 'Explicit meeting term']);
});
