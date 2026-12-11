import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hashTranscript, decisionKey } from './meeting-audio-review.js';
import { exactInner } from './notion-export.js';
const innerHashOf = (markdown, regionId) => sha256(exactInner(extractManagedRegion(markdown, regionId).inner));
import {
  exportMeetingToNotion, validateMeeting, validationFlags, normalizedMarkdown, sha256,
  renderExportMarkdown, renderManagedRegion, extractManagedRegion, loadMeetingSnapshot,
  readPageMarkdown, writeManagedRegionJournaled, readRegionMarkdown, resolveNotionExport, adoptNotionRegion,
  computeAudioHashes, beginMarker, endMarker, NOTION_VERSION, API_ORIGIN,
} from './notion-export.js';

// All tests use a mock fetchFn simulating api.notion.com; no live Notion calls.
// The mock implements exact update_content semantics: old_str must match exactly
// once or the write fails with validation_error and changes nothing.
function mockNotion(initialMarkdown = '') {
  const state = { markdown: initialMarkdown, calls: [] };
  const pageMarkdown = () => ({ object: 'page_markdown', id: 'page-1', markdown: state.markdown, truncated: false, unknown_block_ids: [] });
  const fetchFn = async (url, init = {}) => {
    state.calls.push({ url, method: init.method, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (init.method === 'GET') return { ok: true, status: 200, json: async () => pageMarkdown() };
    if (init.method === 'PATCH') {
      if (state.patchResponse === 'garbage') return { ok: true, status: 200, json: async () => ({ unexpected: true }) };
      const op = JSON.parse(init.body).update_content.content_updates[0];
      const first = state.markdown.indexOf(op.old_str);
      if (first === -1 || state.markdown.indexOf(op.old_str, first + 1) !== -1) {
        return { ok: false, status: 400, json: async () => ({ code: 'validation_error', message: 'raw upstream body must not leak' }) };
      }
      state.markdown = state.markdown.slice(0, first) + op.new_str + state.markdown.slice(first + op.old_str.length);
      return { ok: true, status: 200, json: async () => pageMarkdown() };
    }
    throw new Error(`unexpected method ${init.method}`);
  };
  return { state, fetchFn };
}

const VALIDATION_PASS = { status: 'pass', findings: [], claims: [] };
const MEETING_ID = '521b0571-a0b9-4f75-b640-0db6ae3404ba';

function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-export-'));
  const meeting = {
    id: MEETING_ID, title: '測試會議', status: 'done', notes: '', speakers: {}, sections: [],
    summaryRunId: 'run-1', validation: VALIDATION_PASS,
    summary: '## 摘要\n\n內容\n\n## 重點\n\n- 重點 [1]\n\n## 決策\n\n- 決定 [2]\n\n## 待辦事項\n\n- [ ] 事項 — Amy [3]',
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify(meeting));
  return { dir, meeting };
}

// A page carrying the owner-provisioned empty region for the meeting id,
// surrounded by external content that must survive every write.
function provisionedPage(regionId = MEETING_ID, inner = '') {
  return [
    '# 外部標題', '', '外部內容，不屬於匯出範圍', '',
    beginMarker(regionId), '', inner, '', endMarker(regionId), '',
    '外部尾部內容',
  ].join('\n');
}

function journalDir(dataDir) {
  return path.join(dataDir, 'notion-export');
}
function journalFiles(dataDir) {
  try { return fs.readdirSync(journalDir(dataDir)).filter(n => n.endsWith('.json')); } catch { return []; }
}
function readJournal(dataDir) {
  const [name] = journalFiles(dataDir);
  assert.ok(name, 'a journal file exists');
  return JSON.parse(fs.readFileSync(path.join(journalDir(dataDir), name), 'utf8'));
}

const base = { pageId: 'b55c9c91-384d-452b-81db-d1ef79372b75', token: 'secret' };
const opts = (dir, extra = {}) => ({ ...base, snapshotPath: dir, dataDir: dir, ...extra });

test('mock API success: exact update_content v2 replaces only the managed region, journal persisted', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const result = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(result.status, 'written');
  assert.equal(result.sha256, sha256(normalizedMarkdown(renderExportMarkdown(meeting))));
  assert.equal(mock.state.calls.length, 2, 'GET preflight then one PATCH, nothing else');
  const [get, patch] = mock.state.calls;
  assert.ok(get.url.startsWith(`${API_ORIGIN}/v1/pages/${base.pageId}/markdown`), 'only exact api.notion.com origin');
  assert.equal(get.headers['Notion-Version'], NOTION_VERSION);
  assert.equal(patch.headers.Authorization, `Bearer ${base.token}`);
  assert.equal(patch.redirect, 'error', 'redirects are never followed with the token');
  assert.equal(patch.body.type, 'update_content');
  assert.equal(patch.body.markdown_version, 'v2');
  const [op] = patch.body.update_content.content_updates;
  assert.ok(op.old_str.includes(beginMarker(meeting.id)), 'old_str is the exact current region');
  assert.ok(op.new_str.includes('## 摘要'), 'sends the already-rendered summary markdown inside the region');
  assert.ok(op.new_str.includes(`\`${meeting.id}\``), 'evidence reference carries the opaque meeting UUID');
  assert.ok(op.new_str.includes(`\`${meeting.summaryRunId}\``), 'evidence reference carries the run id');
  assert.ok(!op.new_str.includes(dir), 'never leaks local system paths');
  assert.ok(!op.new_str.includes(meeting.title), 'never leaks the meeting title');
  assert.ok(!Object.keys(patch.body).includes('parent'), 'never creates a page');
  assert.equal(result.usage.requests, 2);
  // External content survives untouched.
  assert.ok(mock.state.markdown.includes('外部內容，不屬於匯出範圍'));
  assert.ok(mock.state.markdown.includes('外部尾部內容'));
  assert.ok(mock.state.markdown.includes('## 摘要'));
  // Journal recorded preimage and confirmed outcome with private permissions.
  const journal = readJournal(dir);
  assert.equal(journal.entries.length, 1);
  const [entry] = journal.entries;
  assert.equal(entry.status, 'applied');
  assert.equal(entry.intent, 'export');
  assert.ok(entry.preimage.markdown.includes('外部內容'), 'preimage markdown persisted');
  assert.equal(entry.hashes.desiredInner, result.sha256);
  assert.ok(entry.fingerprint, 'fingerprint recorded for manual resolution');
  assert.equal(journal.state.lastConfirmedInnerHash, result.sha256);
  assert.equal(fs.statSync(path.join(journalDir(dir), journalFiles(dir)[0])).mode & 0o777, 0o600, 'journal is private');
});

test('missing region markers refuse before any network write; duplicated or inverted markers too', async () => {
  const { dir, meeting } = fixture();
  for (const [name, page] of [
    ['missing', '# 沒有標記的頁面'],
    ['duplicated begin', provisionedPage() + '\n' + beginMarker(meeting.id)],
    ['inverted', `${endMarker(meeting.id)}\n\n${beginMarker(meeting.id)}`],
    ['two regions same id', provisionedPage() + '\n\n' + `${beginMarker(meeting.id)}\n\n${endMarker(meeting.id)}`],
    ['nested foreign region inside', provisionedPage(meeting.id, `外層內容\n${beginMarker('other-region')}\n\n${endMarker('other-region')}`)],
  ]) {
    const mock = mockNotion(page);
    await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
      e => e.code === 'region_not_provisioned' || e.code === 'region_marker_ambiguous', name);
    assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 0, `${name}: no write attempted`);
  }
});

test('foreign content inside a fresh region is refused before overwrite; --adopt then allows it', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage(meeting.id, '手寫的既有內容'));
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'external_content');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 0, 'no overwrite of foreign content');
  const adoptHash = innerHashOf(mock.state.markdown, meeting.id);
  await assert.rejects(adoptNotionRegion({ pageId: base.pageId, regionId: meeting.id, dataDir: dir, readbackHash: '0'.repeat(64), token: base.token, fetchFn: mock.fetchFn }),
    e => e.code === 'readback_mismatch', 'a hash the operator did not truly read back refuses');
  const adopt = await adoptNotionRegion({ pageId: base.pageId, regionId: meeting.id, dataDir: dir, readbackHash: adoptHash, token: base.token, fetchFn: mock.fetchFn });
  assert.equal(adopt.status, 'adopted');
  const ok = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(ok.status, 'written', 'after adoption the same path writes');
  assert.ok(!mock.state.markdown.includes('手寫的既有內容'), 'foreign content replaced only after explicit adoption');
});

test('external edit after a confirmed write is detected and refused', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  // Simulate someone editing inside the region in Notion.
  mock.state.markdown = mock.state.markdown.replace('## 摘要', '## 摘要\n\n外部加寫');
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'external_content' && !!(e.expected && e.actual));
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'the refused retry never wrote');
});

test('replay: a repeated identical export is a noop and sends no write', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  const first = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(first.status, 'written');
  const second = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(second.status, 'noop');
  assert.equal(second.sha256, first.sha256, 'same content revision hash');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'the repeated request did not write again');
});

test('update reconciliation: never duplicates even after an uncertain write that landed', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  const realPatch = mock.fetchFn;
  let sawPatch = false;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && !sawPatch) {
      sawPatch = true;
      await realPatch(url, init); // apply server-side, then report failure
      return { ok: false, status: 500, json: async () => ({ code: 'internal_server_error', message: 'boom' }) };
    }
    return realPatch(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'write_uncertain' && e.reconciliation === 'applied');
  const journal = readJournal(dir);
  assert.equal(journal.entries[0].status, 'applied', 'readback reconciliation settled the write without manual work');
  mock.fetchFn = realPatch;
  const retry = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(retry.status, 'noop', 'manual re-run reconciles as noop instead of duplicating');
  assert.equal((mock.state.markdown.match(/## 摘要/g) ?? []).length, 1, 'content never duplicated');
});

test('uncertain write that never landed still stays pending — preimage readback is not proof, no not_applied escape', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const inner = mock.fetchFn;
  let failOnce = true;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && failOnce) { failOnce = false; throw new Error('socket hangup'); }
    return inner(url, init);
  };
  // The write truly never lands, yet reconciliation cannot prove that: pending, locked.
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'write_uncertain' && e.reconciliation === 'pending');
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'export_pending', 'no automatic retry even when the preimage is still there');
  const entry = readJournal(dir).entries[0];
  const currentHash = innerHashOf(mock.state.markdown, meeting.id);
  assert.equal(currentHash, entry.hashes.preimageInner, 'readback is objectively the preimage here');
  // not_applied no longer exists: an unchanged preimage cannot rule out a late write.
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash: currentHash, outcome: 'not_applied', token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'missing_outcome', 'the not_applied shortcut is gone');
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash: currentHash, outcome: 'external', token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'outcome_inconsistent', 'external resolution cannot bypass a still-valid preimage');
  // The supported path: operator edits the region manually (invalidating any late
  // write), then resolves as external with the new exact readback hash.
  mock.state.markdown = mock.state.markdown.replace(endMarker(meeting.id), `人工作廢舊寫入\n\n${endMarker(meeting.id)}`);
  const invalidatedHash = innerHashOf(mock.state.markdown, meeting.id);
  const resolved = await resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash: invalidatedHash, outcome: 'external', token: base.token, dataDir: dir, fetchFn: mock.fetchFn });
  assert.equal(resolved.resolution, 'external');
  assert.equal(resolved.consistent.preimage, false, 'operator invalidated the preimage before resolving');
  const retry = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(retry.status, 'written', 'after invalidation + external resolution the retry writes cleanly');
  await assert.rejects(writeManagedRegionJournaled({ ...base, dataDir: dir, regionId: meeting.id, innerMarkdown: '', fetchFn: mock.fetchFn }),
    e => e.code === 'preimage_reuse', 'rollback cannot revive the unresolved request’s exact match');
});

test('unknown readback stays pending, blocks all writes, and requires fingerprinted manual resolution', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const real = mock.fetchFn;
  let sawPatch = false;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && !sawPatch) {
      sawPatch = true;
      await real(url, init); // lands server-side
      // ...then an external edit races in before any readback.
      mock.state.markdown = mock.state.markdown.replace('## 摘要', '## 摘要\n\n外部編輯');
      return { ok: false, status: 500, json: async () => ({ code: 'internal_server_error', message: 'boom' }) };
    }
    return real(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'write_uncertain' && e.reconciliation === 'pending' && !!(e.journalId && e.fingerprint));
  mock.fetchFn = real;
  // Target is locked: even reading reconciles to pending and refuses.
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'export_pending' && !!e.journalId);
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'no further writes while pending');
  // --adopt cannot skip a pending write.
  await assert.rejects(adoptNotionRegion({ pageId: base.pageId, regionId: meeting.id, dataDir: dir, readbackHash: '0'.repeat(64), token: base.token, fetchFn: mock.fetchFn }),
    e => e.code === 'export_pending');
  const journal = readJournal(dir);
  const entry = journal.entries[0];
  // Resolution requires outcome + readback hash; missing pieces refuse.
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'missing_readback');
  const current = extractManagedRegion(mock.state.markdown, meeting.id);
  const readbackHash = sha256(normalizedMarkdown(current.inner));
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash, token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'missing_outcome');
  // Wrong fingerprint refuses.
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: 'deadbeefdeadbeef', readbackHash, outcome: 'external', token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'fingerprint_mismatch');
  // Correct fingerprint + readback + judgment resolves read-only; neither desired nor preimage matches.
  const resolved = await resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash, outcome: 'external', token: base.token, dataDir: dir, fetchFn: mock.fetchFn });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.consistent.desired, false);
  assert.equal(resolved.consistent.preimage, false);
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'resolution never writes');
  // The manual judgment is the operator's ownership statement: the export path is
  // usable again and writes the managed region without requiring a second adopt.
  const recovered = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(recovered.status, 'written');
});

test('manual resolution records applied judgment corroborated by objective hashes', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const real = mock.fetchFn;
  let sawPatch = false;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && !sawPatch) {
      sawPatch = true;
      await real(url, init); // lands, then the response is lost
      return { ok: false, status: 500, json: async () => ({ code: 'internal_server_error', message: 'boom' }) };
    }
    return real(url, init);
  };
  // Force the automatic reconciliation GET to fail so the entry stays pending.
  let getFails = true;
  const flaky = async (url, init) => {
    if (init.method === 'GET' && getFails && sawPatch) return { ok: false, status: 503, json: async () => ({}) };
    return mock.fetchFn(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: flaky })),
    e => e.code === 'write_uncertain' && e.reconciliation === 'pending');
  getFails = false;
  const entry = readJournal(dir).entries[0];
  const readbackHash = sha256(normalizedMarkdown(extractManagedRegion(mock.state.markdown, meeting.id).inner));
  assert.equal(readbackHash, entry.hashes.desiredInner, 'the write did land');
  const resolved = await resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash, outcome: 'applied', token: base.token, dataDir: dir, fetchFn: mock.fetchFn });
  assert.equal(resolved.resolution, 'applied');
  assert.equal(resolved.consistent.desired, true, 'operator judgment matches the objective desired hash');
  // Resolving a non-pending entry refuses.
  await assert.rejects(resolveNotionExport({ journalId: entry.id, fingerprint: entry.fingerprint, readbackHash, outcome: 'applied', token: base.token, dataDir: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'not_pending');
  // Follow-up export is a clean noop.
  const retry = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(retry.status, 'noop');
});

test('failure: validation errors are rejected writes, journaled, and retryable', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') return { ok: false, status: 400, json: async () => ({ code: 'validation_error', message: 'raw upstream body must not leak' }) };
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'write_rejected' && e.status === 400 && e.notionCode === 'validation_error'
      && !e.message.includes('raw upstream body'), 'upstream message text is sanitized out');
  assert.equal(readJournal(dir).entries[0].status, 'rejected');
  // A definite rejection does not lock the target: fixing the cause and retrying works.
  mock.fetchFn = inner;
  const retry = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(retry.status, 'written');
});

test('failure: PATCH timeout counts the body read, not just headers', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') {
      // Headers arrive fast but the body never does; the timeout must still fire.
      return { ok: true, status: 200, json: () => new Promise(() => {}) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn, timeoutMs: 30 })),
    e => e.code === 'write_uncertain' && e.timeout === true);
});

test('failure: unexpected PATCH response schema is quarantined as uncertain', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  mock.state.patchResponse = 'garbage';
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'write_uncertain');
});

test('outside-region drift never blocks; inside-region drift invalidates the exact match and overwrites nothing', async () => {
  const { dir, meeting } = fixture();
  // External content outside the region changes between our GET and PATCH: old_str still matches.
  const mock = mockNotion(provisionedPage());
  const real = mock.fetchFn;
  let driftOutside = true;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && driftOutside) {
      driftOutside = false;
      mock.state.markdown = mock.state.markdown.replace('外部尾部內容', '外部尾部內容改過');
    }
    return real(url, init);
  };
  const first = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(first.status, 'written', 'outside-region drift does not block exact replacement');
  assert.ok(mock.state.markdown.includes('外部尾部內容改過'), 'outside edit preserved');

  // Inside-region drift between GET and PATCH: the exact old_str no longer matches,
  // Notion answers validation_error and nothing is overwritten.
  const { dir: dir2, meeting: meeting2 } = fixture();
  const mock2 = mockNotion(provisionedPage(meeting2.id));
  const real2 = mock2.fetchFn;
  mock2.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') {
      mock2.state.markdown = mock2.state.markdown.replace(endMarker(meeting2.id), `插入一行\n${endMarker(meeting2.id)}`);
    }
    return real2(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir2, { fetchFn: mock2.fetchFn })),
    e => e.code === 'write_rejected' && e.notionCode === 'validation_error');
  assert.ok(!mock2.state.markdown.includes('## 摘要'), 'the invalidated write changed nothing inside the region');
});

test('a closing marker edit between read and write refuses the replacement', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion(provisionedPage());
  const end = endMarker(meeting.id);
  const fetchFn = (url, init) => {
    if (init.method === 'PATCH') mock.state.markdown = mock.state.markdown.replace(end, `${end} changed`);
    return mock.fetchFn(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn })), e => e.code === 'write_rejected');
  assert.ok(!mock.state.markdown.includes('## 摘要'));
});

test('a closing marker at EOF without a line boundary refuses before PATCH', async () => {
  const { dir, meeting } = fixture();
  const end = endMarker(meeting.id);
  const page = provisionedPage();
  const mock = mockNotion(page.slice(0, page.indexOf(end) + end.length));
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })), e => e.code === 'region_unbounded');
  assert.ok(mock.state.calls.every(c => c.method === 'GET'));
});

test('summary containing region-marker text is refused before any network call', async () => {
  const { dir } = fixture({ summary: '## 摘要\n\nnotion-meetings:export-begin x\n\n## 重點\n\n- a\n\n## 決策\n\n- b\n\n## 待辦事項\n\n- [ ] c' });
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })), e => e.code === 'invalid_schema');
  assert.equal(mock.state.calls.length, 0);
});

test('stale, missing, invalid and deleted summaries are refused before any API call', async () => {
  const mock = mockNotion(provisionedPage());
  const mk = extra => opts(extra.dir, { fetchFn: mock.fetchFn });
  const { dir: stale } = fixture({ summaryStale: true });
  await assert.rejects(exportMeetingToNotion(mk({ dir: stale })), e => e.code === 'summary_stale');
  const { dir: empty } = fixture({ summary: '' });
  await assert.rejects(exportMeetingToNotion(mk({ dir: empty })), e => e.code === 'invalid_schema');
  const { dir: noSections } = fixture({ summary: '只是一些文字，沒有段落' });
  await assert.rejects(exportMeetingToNotion(mk({ dir: noSections })), e => e.code === 'invalid_schema');
  const { dir: notDone } = fixture({ status: 'processing' });
  await assert.rejects(exportMeetingToNotion(mk({ dir: notDone })), e => e.code === 'not_done');
  const { dir: deleted } = fixture({ deletedAt: '2026-11-18T21:14:51.685+08:00' });
  await assert.rejects(exportMeetingToNotion(mk({ dir: deleted })), e => e.code === 'meeting_deleted');
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: '/nonexistent/path', dataDir: stale, fetchFn: mock.fetchFn }), e => e.code === 'snapshot_missing');
  assert.equal(mock.state.calls.length, 0, 'refusals happen before any network call');
});

test('unvalidated summaries are refused even with --reviewed', async () => {
  const mock = mockNotion(provisionedPage());
  const { dir: missing } = fixture({ validation: undefined });
  await assert.rejects(exportMeetingToNotion(opts(missing, { fetchFn: mock.fetchFn, allowFlagged: true })),
    e => e.code === 'unvalidated');
  const { dir: unavailable } = fixture({ validation: { status: 'unavailable', findings: [], claims: [] } });
  await assert.rejects(exportMeetingToNotion(opts(unavailable, { fetchFn: mock.fetchFn, allowFlagged: true })),
    e => e.code === 'unvalidated');
  const { dir: noRunId } = fixture({ summaryRunId: undefined });
  await assert.rejects(exportMeetingToNotion(opts(noRunId, { fetchFn: mock.fetchFn })),
    e => e.code === 'invalid_schema');
  assert.equal(mock.state.calls.length, 0);
});

test('flagged summary requires deliberate manual review (--reviewed)', async () => {
  const validation = { status: 'review', findings: ['重點 [1] 逐字稿沒有依據'], claims: [] };
  const { dir } = fixture({ validation });
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'summary_flagged' && e.flags.length === 1);
  const ok = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn, allowFlagged: true }));
  assert.equal(ok.status, 'written');
  assert.equal(ok.flaggedButAllowed, true);
});

test('validationFlags is the conservative fallback for pre-schema objects', () => {
  assert.deepEqual(validationFlags(null), []);
  assert.deepEqual(validationFlags({ unsupported: [] }), []);
  assert.equal(validationFlags({ flags: ['a'], details: { uncertain: ['b'] } }).length, 2);
  assert.deepEqual(validationFlags({ score: 0.9, total: 5 }), [], 'plain counts are not flags');
});

test('endpoint: production targets exact api.notion.com, no override or fallback', async () => {
  assert.equal(API_ORIGIN, 'https://api.notion.com');
  assert.equal(typeof exportMeetingToNotion.length, 'number');
  // There is no baseUrl parameter at all: a caller passing one is silently ignored,
  // and the mock still sees only api.notion.com URLs.
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn, baseUrl: 'http://evil.example' }));
  assert.ok(mock.state.calls.every(c => c.url.startsWith('https://api.notion.com/')), 'no unofficial endpoint is ever used');
});

test('truncated pages, unknown blocks and read schema mismatches are refused', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ object: 'page_markdown', id: 'x', markdown: '', truncated: true, unknown_block_ids: [] }) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'page_too_large');
  mock.fetchFn = async (url, init) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ object: 'page_markdown', id: 'x', markdown: '', truncated: false, unknown_block_ids: ['b'] }) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'page_too_large', 'unknown blocks also refuse replacement');
  mock.fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ object: 'block' }) });
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'schema_mismatch');
});

test('normalizedMarkdown ignores trailing whitespace and blank-run differences only', () => {
  assert.equal(sha256(normalizedMarkdown('a  \n\n\n\nb\n')), sha256(normalizedMarkdown('a\n\nb')));
  assert.notEqual(sha256(normalizedMarkdown('- a')), sha256(normalizedMarkdown('* a')), 'list marker style still counts');
});

test('loadMeetingSnapshot accepts a directory or a meeting.json file', () => {
  const { dir, meeting } = fixture();
  assert.equal(loadMeetingSnapshot(dir).meeting.id, meeting.id);
  assert.equal(loadMeetingSnapshot(path.join(dir, 'meeting.json')).meeting.id, meeting.id);
});

test('validateMeeting unit: done validated meeting passes, flags reported', () => {
  const { meeting } = fixture();
  assert.deepEqual(validateMeeting(meeting), { flags: [], flaggedButAllowed: false });
});

test('meaningful whitespace edits inside the region are detected (hard breaks, indentation, blank runs)', async () => {
  const { dir } = fixture();
  const mock = mockNotion(provisionedPage());
  await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  for (const [label, edit] of [
    ['indentation of the first line', s => s.replace('## 摘要', '  ## 摘要')],
    ['trailing two-space hard break', s => s.replace('內容\n', '內容  \n')],
    ['extra indentation', s => s.replace('- 重點', '  - 重點')],
    ['blank run inside content', s => s.replace('## 重點', '\n## 重點')],
  ]) {
    const before = mock.state.markdown;
    mock.state.markdown = edit(mock.state.markdown);
    await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
      e => e.code === 'external_content', `${label} must be detected as an external edit`);
    mock.state.markdown = before;
  }
  // A whitespace-preserving readback of identical content is still a clean noop.
  const noop = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(noop.status, 'noop');
});

test('extractManagedRegion scans exact markers and returns exact raw substring', () => {
  const page = provisionedPage(MEETING_ID, '內文');
  const region = extractManagedRegion(page, MEETING_ID);
  assert.equal(region.inner.trim(), '內文');
  assert.ok(page.includes(region.exact), 'exact is a verbatim substring usable as old_str');
  assert.ok(region.exact.startsWith(beginMarker(MEETING_ID)));
  assert.ok(region.exact.endsWith(endMarker(MEETING_ID)));
  const replaced = renderManagedRegion(MEETING_ID, '新內容');
  const round = extractManagedRegion(replaced, MEETING_ID);
  assert.equal(round.inner, '新內容');
});

// ---- Phase 4.1 audio review gate (shared meeting-audio-review.js helper) ----

const SHA = 'a'.repeat(64);
const boundVerification = (overrides = {}) => ({
  status: 'agreement', runId: 'run-1', meetingId: MEETING_ID,
  audioHashes: { sec1: SHA }, targets: [], ...overrides,
});
const audioSection = { id: 'sec1', file: 'audio.m4a', transcribed: true };
const approvedReview = (hash, transcriptHash, runId = 'run-1') => ({
  version: 1, consent: {}, targets: {}, decisions: {}, history: [],
  sections: {
    sec1: {
      audioHash: hash ?? SHA, runId, transcriptHash,
      approvedBy: 'user-1', approvedAt: '2026-12-11T10:00:00.000+08:00',
    },
  },
});

const fixtureSegments = [{ sectionId: 'sec1', start: 0, end: 1, speaker: 1, text: '一段逐字稿' }];

function audioFixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-export-audio-'));
  const meeting = {
    id: MEETING_ID, title: '測試會議', status: 'done', notes: '', speakers: {}, segments: fixtureSegments,
    sections: [audioSection],
    summaryRunId: 'run-1', validation: VALIDATION_PASS,
    summary: '## 摘要\n\n內容\n\n## 重點\n\n- 重點 [1]\n\n## 決策\n\n- 決定 [2]\n\n## 待辦事項\n\n- [ ] 事項 — Amy [3]',
    ...overrides,
  };
  // The exporter hashes the real file; approvals and verification bind to that live hash.
  fs.writeFileSync(path.join(dir, 'audio.m4a'), Buffer.from('synthetic audio bytes'));
  const realHash = sha256(fs.readFileSync(path.join(dir, 'audio.m4a')));
  const transcriptHash = hashTranscript(meeting.segments);
  if (meeting.audioReview?.sections?.sec1) {
    meeting.audioReview.sections.sec1.audioHash = realHash;
    meeting.audioReview.sections.sec1.transcriptHash = transcriptHash;
    meeting.audioReview.sections.sec1.runId = meeting.audioVerification?.runId ?? null;
  }
  if (meeting.audioVerification?.audioHashes?.sec1) meeting.audioVerification.audioHashes.sec1 = realHash;
  if (meeting.audioVerification?.runId) meeting.audioVerification.transcriptHash = transcriptHash;
  if (meeting.audioReview?.decisions) {
    for (const d of Object.values(meeting.audioReview.decisions)) {
      if (d?.evidence) d.evidence.audioHash = realHash;
    }
  }
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify(meeting));
  return { dir, meeting, realHash, transcriptHash };
}

test('audio gate: unapproved recording blocks export; owner approval bound to live hash passes', async () => {
  const { dir } = audioFixture({ audioVerification: boundVerification() });
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required' && e.flags.some(f => f.includes('核准')));
  const approved = audioFixture({ audioVerification: boundVerification(), audioReview: approvedReview() });
  const ok = await exportMeetingToNotion(opts(approved.dir, { fetchFn: mockNotion(provisionedPage()).fetchFn }));
  assert.equal(ok.status, 'written');
});

test('audio gate: changed or missing audio file invalidates the approval', async () => {
  const { dir, meeting, realHash } = audioFixture({ audioVerification: boundVerification(), audioReview: approvedReview() });
  fs.writeFileSync(path.join(dir, 'audio.m4a'), Buffer.from('tampered audio'));
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required' && e.flags.some(f => f.includes('變更')));
  const missing = audioFixture({ audioVerification: boundVerification(), audioReview: approvedReview(realHash) });
  fs.rmSync(path.join(missing.dir, 'audio.m4a'));
  await assert.rejects(exportMeetingToNotion(opts(missing.dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required');
});

test('audio gate: verification bound to another run or meeting is refused', async () => {
  const wrongRun = audioFixture({ audioVerification: boundVerification({ runId: 'run-old' }), audioReview: approvedReview() });
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(wrongRun.dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required' && e.flags.some(f => f.includes('run')));
  const wrongMeeting = audioFixture({ audioVerification: boundVerification({ meetingId: 'other' }), audioReview: approvedReview() });
  await assert.rejects(exportMeetingToNotion(opts(wrongMeeting.dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required');
});

test('audio gate: open verification targets block until decided for this run and transcript', async () => {
  const targets = [{ index: 0, status: 'needs_review', sectionId: 'sec1', evidence: { primary: '一段逐字稿' } }];
  const base2 = { audioVerification: boundVerification({ targets }), audioReview: approvedReview() };
  const undecided = audioFixture(base2);
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(undecided.dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'audio_review_required' && e.flags.some(f => f.includes('複核')));
  // A decision bound to the same run, transcript and audio passes the gate.
  const key = decisionKey('run-1', 0, '2026-12-11T10:00:00.000+08:00');
  const decided = audioFixture({
    audioVerification: boundVerification({ targets }),
    audioReview: {
      ...approvedReview(),
      targets: { 0: { key, status: 'confirmed', decidedAt: '2026-12-11T10:00:00.000+08:00', decisionBy: 'user-1' } },
      decisions: {
        [key]: {
          key, status: 'confirmed', decisionBy: 'user-1', decidedAt: '2026-12-11T10:00:00.000+08:00',
          runId: 'run-1', transcriptHash: hashTranscript(fixtureSegments),
          evidence: { audioHash: 'rebound-by-fixture' },
        },
      },
    },
  });
  const ok = await exportMeetingToNotion(opts(decided.dir, { fetchFn: mockNotion(provisionedPage()).fetchFn }));
  assert.equal(ok.status, 'written');
});

test('audio gate: legacy explicit unresolved statuses block; arbitrary manualReview is not trusted', async () => {
  const mock = mockNotion(provisionedPage());
  const legacyReview = {
    reviewedBy: 'user-1', reviewedAt: '2026-12-11T10:00:00.000+08:00',
    evidence: ['segment 3 / 講者 A / 00:12:40-00:13:05 逐字稿與音檔一致'],
  };
  for (const audioVerification of [
    { status: 'needs_review', manualReview: legacyReview },
    { status: 'pending' },
    { status: 'something-new' },
    'not-an-object',
    { status: 'agreement', uncertainties: ['講者歸屬不一致'] },
  ]) {
    const { dir } = fixture({ audioVerification });
    await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn, allowFlagged: true })),
      e => e.code === 'audio_review_required', `${JSON.stringify(audioVerification)} must refuse even with a manualReview blob`);
  }
  assert.equal(mock.state.calls.length, 0, 'refusals happen before any network call');
});

test('audio gate: legacy agreement and not_required without binding keep the existing workflow', async () => {
  for (const status of ['agreement', 'not_required']) {
    const { dir } = fixture({ audioVerification: { status } });
    const mock = mockNotion(provisionedPage());
    const result = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
    assert.equal(result.status, 'written', `${status} without binding keeps the Phase 2 workflow`);
  }
  const { dir } = fixture(); // no audioVerification key at all
  const mock = mockNotion(provisionedPage());
  const result = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(result.status, 'written');
});

test('computeAudioHashes hashes only basename regular files, never symlinks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-hashes-'));
  fs.writeFileSync(path.join(dir, 'a.m4a'), 'aaa');
  fs.symlinkSync(path.join(dir, 'a.m4a'), path.join(dir, 'link.m4a'));
  const hashes = computeAudioHashes({
    sections: [
      { id: 'ok', file: 'a.m4a' },
      { id: 'link', file: 'link.m4a' },
      { id: 'missing', file: 'gone.m4a' },
      { id: 'tricky', file: '../a.m4a' },
    ],
  }, dir);
  assert.equal(hashes.ok, sha256('aaa'));
  assert.equal(hashes.link, undefined, 'symlinks are never followed');
  assert.equal(hashes.missing, undefined);
  assert.equal(hashes.tricky, sha256('aaa'), 'basename-only resolution stays inside the snapshot dir');
});

test('sandbox journal: exact scoped update, replay-noop readback and confirmed content', async () => {
  const mock = mockNotion(provisionedPage('sandbox-validation'));
  const options = { ...base, regionId: 'sandbox-validation', fetchFn: mock.fetchFn, dataDir: fixture().dir };
  const written = await writeManagedRegionJournaled({ ...options, innerMarkdown: '# 驗證內容', preconditionHash: sha256('') });
  assert.equal(written.sha256, sha256('# 驗證內容'));
  const after = await readRegionMarkdown(options);
  assert.equal(after.hash, written.sha256, 'read-back confirms the update');
  assert.ok(mock.state.markdown.includes('外部內容'), 'content outside the region untouched');
  const replay = await writeManagedRegionJournaled({ ...options, innerMarkdown: '# 驗證內容', preconditionHash: after.hash });
  assert.equal(replay.status, 'noop', 'identical content is a noop');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'one write, no duplicates');
});

test('sandbox journal: rollback restores the original inner content hash-for-hash', async () => {
  const originalInner = '  原始內容  \n\n- 第一項';
  const mock = mockNotion(provisionedPage('sandbox-validation', originalInner));
  const options = { ...base, regionId: 'sandbox-validation', fetchFn: mock.fetchFn, dataDir: fixture().dir };
  const originalRead = await readRegionMarkdown(options);
  await adoptNotionRegion({ ...options, readbackHash: originalRead.hash });
  const written = await writeManagedRegionJournaled({ ...options, innerMarkdown: '# 驗證內容', preconditionHash: originalRead.hash });
  await assert.rejects(writeManagedRegionJournaled({ ...options, innerMarkdown: originalRead.inner, preconditionHash: originalRead.hash }),
    e => e.code === 'precondition_mismatch');
  const rolledBack = await writeManagedRegionJournaled({ ...options, innerMarkdown: originalRead.inner, preconditionHash: written.sha256 });
  assert.equal(rolledBack.sha256, originalRead.hash, 'rollback hash matches the original backup hash');
  assert.equal((await readRegionMarkdown(options)).inner, originalInner, 'original region content restored');
  assert.ok(mock.state.markdown.includes('外部尾部內容'), 'rollback never touched outside content');
});

test('sandbox journal refuses when the region is missing or the content carries markers', async () => {
  const mock = mockNotion('# 沒有範圍');
  const dataDir = fixture().dir;
  await assert.rejects(writeManagedRegionJournaled({ ...base, dataDir, regionId: 'sandbox-validation', innerMarkdown: 'x', fetchFn: mock.fetchFn }),
    e => e.code === 'region_not_provisioned');
  const ok = mockNotion(provisionedPage('sandbox-validation'));
  await assert.rejects(writeManagedRegionJournaled({ ...base, dataDir, regionId: 'sandbox-validation', innerMarkdown: 'notion-meetings:export-end x', fetchFn: ok.fetchFn }),
    e => e.code === 'invalid_schema');
});

test('permissions: GET 403 fails before any write; PATCH 403 rejects without mutating', async () => {
  const mock = mockNotion(provisionedPage('sandbox-validation'));
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'GET') return { ok: false, status: 403, json: async () => ({ code: 'unauthorized', message: 'hidden' }) };
    return inner(url, init);
  };
  await assert.rejects(readPageMarkdown({ ...base, fetchFn: mock.fetchFn }),
    e => e.code === 'read_failed' && e.status === 403 && !e.message.includes('hidden'));
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') return { ok: false, status: 403, json: async () => ({ code: 'restricted_resource', message: 'hidden' }) };
    return inner(url, init);
  };
  await assert.rejects(writeManagedRegionJournaled({ ...base, dataDir: fixture().dir, regionId: 'sandbox-validation', innerMarkdown: '# x', fetchFn: mock.fetchFn }),
    e => e.code === 'write_rejected' && e.status === 403, '403 on PATCH is a rejected write, not uncertain — it was never applied');
  assert.ok(!mock.state.markdown.includes('# x'), 'rejected write changed nothing');
});

test('readPageMarkdown refuses truncated pages and unknown blocks; writes never proceed', async () => {
  const mock = mockNotion(provisionedPage('sandbox-validation'));
  const inner = mock.fetchFn;
  for (const broken of [
    { truncated: true, unknown_block_ids: [] },
    { truncated: false, unknown_block_ids: ['blk-1'] },
  ]) {
    mock.fetchFn = async (url, init) => {
      if (init.method === 'GET') return { ok: true, status: 200, json: async () => ({ object: 'page_markdown', markdown: '', ...broken }) };
      return inner(url, init);
    };
    await assert.rejects(readPageMarkdown({ ...base, fetchFn: mock.fetchFn }), e => e.code === 'page_too_large');
  }
});

test('data policy: assertDataTransfer runs before any network use and blocks the export', async () => {
  const { setAssertDataTransfer } = await import('./notion-export.js');
  const module = await import('./notion-export.js');
  const original = module.assertDataTransfer;
  const calls = [];
  try {
    setAssertDataTransfer(async (...args) => { calls.push(args); });
    const mock = mockNotion(provisionedPage());
    const { dir } = fixture();
    const ok = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
    assert.equal(ok.status, 'written');
    assert.equal(calls.length, 1, 'policy checked once per export');
    assert.deepEqual(calls[0].slice(0, 2), ['notion', API_ORIGIN]);
    setAssertDataTransfer(async () => { throw new Error('資料傳輸政策未核准'); });
    const mock2 = mockNotion(provisionedPage());
    const { dir: dir2 } = fixture();
    await assert.rejects(exportMeetingToNotion(opts(dir2, { fetchFn: mock2.fetchFn })),
      e => e.message.includes('資料傳輸政策'));
    assert.equal(mock2.state.calls.length, 0, 'a blocked policy prevents even the pre-write read');
  } finally {
    setAssertDataTransfer(original);
  }
});

test('journal writer lock: a concurrent writer is refused and the lock releases after export', async () => {
  const { dir, meeting } = fixture();
  const journalName = `${sha256(`${base.pageId}:${meeting.id}`)}.json`;
  fs.mkdirSync(journalDir(dir), { recursive: true });
  const lockFile = path.join(journalDir(dir), `${journalName}.lock`);
  fs.writeFileSync(lockFile, JSON.stringify({ pid: 99999, at: new Date().toISOString() }), { flag: 'wx' });
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })),
    e => e.code === 'export_locked');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 0, 'locked writer never touches the network');
  // No automatic stealing: even a stale lock (dead pid) requires manual removal.
  fs.rmSync(lockFile); // operator manual recovery
  const ok = await exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn }));
  assert.equal(ok.status, 'written');
  assert.equal(fs.existsSync(lockFile), false, 'lock released after export');
  // A failed export also releases the lock for the next operator action.
  const inner = mock.fetchFn;
  let rejectPatch = true;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && rejectPatch) return { ok: false, status: 400, json: async () => ({ code: 'validation_error', message: 'x' }) };
    return inner(url, init);
  };
  // Change the desired content so a write is attempted (same region, new summary).
  const meeting2 = JSON.parse(fs.readFileSync(path.join(dir, 'meeting.json'), 'utf8'));
  meeting2.summary = meeting2.summary.replace('內容', '更新後內容');
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify(meeting2));
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })), e => e.code === 'write_rejected');
  assert.equal(fs.existsSync(lockFile), false, 'lock released after failure');
  mock.fetchFn = inner;
});

test('journal corruption refuses writes fail-closed', async () => {
  const { dir } = fixture();
  fs.mkdirSync(journalDir(dir), { recursive: true });
  const { sha256: sh } = await import('./notion-export.js');
  const name = `${sh(`${base.pageId}:${MEETING_ID}`)}.json`;
  fs.writeFileSync(path.join(journalDir(dir), name), 'not json{');
  const mock = mockNotion(provisionedPage());
  await assert.rejects(exportMeetingToNotion(opts(dir, { fetchFn: mock.fetchFn })), e => e.code === 'journal_corrupt');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 0);
});
