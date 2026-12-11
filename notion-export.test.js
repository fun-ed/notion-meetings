import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportMeetingToNotion, validateMeeting, validationFlags, normalizedMarkdown, sha256, renderExportMarkdown, loadMeetingSnapshot, readPageMarkdown, writePageMarkdown, NOTION_VERSION, API_ORIGIN } from './notion-export.js';

// All tests use a mock fetchFn simulating api.notion.com; no live Notion calls.

function mockNotion(initialMarkdown = '') {
  const state = { markdown: initialMarkdown, calls: [] };
  const pageMarkdown = () => ({ object: 'page_markdown', id: 'page-1', markdown: state.markdown, truncated: false, unknown_block_ids: [] });
  const fetchFn = async (url, init = {}) => {
    state.calls.push({ url, method: init.method, redirect: init.redirect, body: init.body ? JSON.parse(init.body) : null, headers: init.headers });
    if (init.method === 'GET') return { ok: true, status: 200, json: async () => pageMarkdown() };
    if (init.method === 'PATCH') {
      if (state.patchResponse === 'garbage') return { ok: true, status: 200, json: async () => ({ unexpected: true }) };
      // Server-side semantics of replace_content: the whole body is swapped atomically.
      state.markdown = init.body ? JSON.parse(init.body).replace_content.new_str : state.markdown;
      return { ok: true, status: 200, json: async () => pageMarkdown() };
    }
    throw new Error(`unexpected method ${init.method}`);
  };
  return { state, fetchFn };
}

const VALIDATION_PASS = { status: 'pass', findings: [], claims: [] };

function fixture(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notion-export-'));
  const meeting = {
    id: '521b0571-a0b9-4f75-b640-0db6ae3404ba', title: '測試會議', status: 'done', notes: '', speakers: {},
    summaryRunId: 'run-1', validation: VALIDATION_PASS,
    summary: '## 摘要\n\n內容\n\n## 重點\n\n- 重點 [1]\n\n## 決策\n\n- 決定 [2]\n\n## 待辦事項\n\n- [ ] 事項 — Amy [3]',
    ...overrides,
  };
  fs.writeFileSync(path.join(dir, 'meeting.json'), JSON.stringify(meeting));
  return { dir, meeting };
}

const base = { pageId: 'b55c9c91-384d-452b-81db-d1ef79372b75', token: 'secret', allowReplace: true };

test('mock API success: writes replace_content v2 with auth headers and opaque evidence reference', async () => {
  const { dir, meeting } = fixture();
  const mock = mockNotion('# 舊內容');
  const result = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(result.status, 'written');
  assert.equal(result.sha256, sha256(normalizedMarkdown(renderExportMarkdown(meeting))));
  assert.equal(mock.state.calls.length, 2, 'GET preflight then one PATCH, nothing else');
  const [get, patch] = mock.state.calls;
  assert.ok(get.url.startsWith(`${API_ORIGIN}/v1/pages/${base.pageId}/markdown`), 'only exact api.notion.com origin');
  assert.equal(get.headers['Notion-Version'], NOTION_VERSION);
  assert.equal(patch.headers.Authorization, `Bearer ${base.token}`);
  assert.equal(patch.redirect, 'error', 'redirects are never followed with the token');
  assert.equal(patch.body.type, 'replace_content');
  assert.equal(patch.body.markdown_version, 'v2');
  assert.ok(patch.body.replace_content.new_str.includes('## 摘要'), 'sends the already-rendered summary markdown');
  assert.ok(patch.body.replace_content.new_str.includes(`\`${meeting.id}\``), 'evidence reference carries the opaque meeting UUID');
  assert.ok(patch.body.replace_content.new_str.includes(`\`${meeting.summaryRunId}\``), 'evidence reference carries the run id');
  assert.ok(!patch.body.replace_content.new_str.includes(dir), 'never leaks local system paths');
  assert.ok(!patch.body.replace_content.new_str.includes(meeting.title), 'never leaks the meeting title');
  assert.ok(!Object.keys(patch.body).includes('parent'), 'never creates a page');
  assert.equal(result.usage.requests, 2);
});

test('replace requires explicit operator opt-in (--replace)', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  await assert.rejects(exportMeetingToNotion({ ...base, allowReplace: false, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'replace_not_confirmed');
  assert.equal(mock.state.calls.length, 0, 'refused before any network call');
});

test('replay: a repeated identical export is a noop and sends no write', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  const first = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(first.status, 'written');
  const second = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(second.status, 'noop');
  assert.equal(second.sha256, first.sha256, 'same content revision hash');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'the repeated request did not write again');
});

test('replace reconciliation: never appends or duplicates even after an uncertain write', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  // First PATCH applies server-side but the client sees a 500: reported uncertain, no retry.
  const realPatch = mock.fetchFn;
  let sawPatch = false;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH' && !sawPatch) {
      sawPatch = true;
      await realPatch(url, init); // apply, then report failure
      return { ok: false, status: 500, json: async () => ({ code: 'internal_server_error', message: 'boom' }) };
    }
    return realPatch(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'write_uncertain');
  mock.fetchFn = realPatch;
  const retry = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(retry.status, 'noop', 'manual re-run reconciles as noop instead of duplicating');
  assert.equal(mock.state.markdown.includes('## 摘要\n\n內容\n\n## 摘要'), false, 'content never duplicated');
});

test('failure: validation errors are rejected writes, never retried', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') return { ok: false, status: 400, json: async () => ({ code: 'validation_error', message: 'raw upstream body must not leak' }) };
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'write_rejected' && e.status === 400 && e.notionCode === 'validation_error'
      && !e.message.includes('raw upstream body'), 'upstream message text is sanitized out');
  assert.equal(mock.state.markdown, '', 'rejected write changed nothing');
});

test('failure: PATCH network failure is uncertain and never retried automatically', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') throw new Error('socket hangup');
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'write_uncertain');
});

test('failure: PATCH timeout counts the body read, not just headers', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'PATCH') {
      // Headers arrive fast but the body never does; the timeout must still fire.
      return { ok: true, status: 200, json: () => new Promise(() => {}) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn, timeoutMs: 30 }),
    e => e.code === 'write_uncertain' && e.timeout === true);
});

test('failure: unexpected PATCH response schema is quarantined as uncertain', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  mock.state.patchResponse = 'garbage';
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'write_uncertain');
});

test('stale, missing, invalid and deleted summaries are refused before any API call', async () => {
  const mock = mockNotion('');
  const opts = { ...base, fetchFn: mock.fetchFn };
  const { dir: stale } = fixture({ summaryStale: true });
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: stale }), e => e.code === 'summary_stale');
  const { dir: empty } = fixture({ summary: '' });
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: empty }), e => e.code === 'invalid_schema');
  const { dir: noSections } = fixture({ summary: '只是一些文字，沒有段落' });
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: noSections }), e => e.code === 'invalid_schema');
  const { dir: notDone } = fixture({ status: 'processing' });
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: notDone }), e => e.code === 'not_done');
  const { dir: deleted } = fixture({ deletedAt: '2026-11-18T21:14:51.685+08:00' });
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: deleted }), e => e.code === 'meeting_deleted');
  await assert.rejects(exportMeetingToNotion({ ...opts, snapshotPath: '/nonexistent/path' }), e => e.code === 'snapshot_missing');
  assert.equal(mock.state.calls.length, 0, 'refusals happen before any network call');
});

test('unvalidated summaries are refused even with --reviewed', async () => {
  const mock = mockNotion('');
  const { dir: missing } = fixture({ validation: undefined });
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: missing, fetchFn: mock.fetchFn, allowFlagged: true }),
    e => e.code === 'unvalidated');
  const { dir: unavailable } = fixture({ validation: { status: 'unavailable', findings: [], claims: [] } });
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: unavailable, fetchFn: mock.fetchFn, allowFlagged: true }),
    e => e.code === 'unvalidated');
  const { dir: noRunId } = fixture({ summaryRunId: undefined });
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: noRunId, fetchFn: mock.fetchFn }),
    e => e.code === 'invalid_schema');
  assert.equal(mock.state.calls.length, 0);
});

test('flagged summary requires deliberate manual review (--reviewed)', async () => {
  const validation = { status: 'review', findings: ['重點 [1] 逐字稿沒有依據'], claims: [] };
  const { dir } = fixture({ validation });
  const mock = mockNotion('');
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'summary_flagged' && e.flags.length === 1);
  const ok = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn, allowFlagged: true });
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
  const mock = mockNotion('');
  await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn, baseUrl: 'http://evil.example' });
  assert.ok(mock.state.calls.every(c => c.url.startsWith('https://api.notion.com/')), 'no unofficial endpoint is ever used');
});

test('truncated pages, unknown blocks and read schema mismatches are refused', async () => {
  const { dir } = fixture();
  const mock = mockNotion('');
  const inner = mock.fetchFn;
  mock.fetchFn = async (url, init) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ object: 'page_markdown', id: 'x', markdown: '', truncated: true, unknown_block_ids: [] }) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'page_too_large');
  mock.fetchFn = async (url, init) => {
    if (init.method === 'GET') {
      return { ok: true, status: 200, json: async () => ({ object: 'page_markdown', id: 'x', markdown: '', truncated: false, unknown_block_ids: ['b'] }) };
    }
    return inner(url, init);
  };
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
    e => e.code === 'page_too_large', 'unknown blocks also refuse replacement');
  mock.fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ object: 'block' }) });
  await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn }),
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

// ---- Phase 3 audio review gate ----

const manualReview = {
  reviewedBy: 'user-1',
  reviewedAt: '2026-12-11T10:00:00.000+08:00',
  evidence: ['segment 3 / 講者 A / 00:12:40-00:13:05 逐字稿與音檔一致'],
};

test('audio review: unresolved needs_review/pending/unknown statuses are refused even with --reviewed', async () => {
  const mock = mockNotion('');
  for (const audioVerification of [
    { status: 'needs_review' },
    { status: 'pending' },
    { status: 'something-new' },
    'not-an-object',
    { status: 'agreement', uncertainties: ['講者歸屬不一致'] },
  ]) {
    const { dir } = fixture({ audioVerification });
    await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn, allowFlagged: true }),
      e => e.code === 'audio_review_required', `${JSON.stringify(audioVerification)} must refuse`);
  }
  assert.equal(mock.state.calls.length, 0, 'refusals happen before any network call');
});

test('audio review: agreement and not_required pass only without uncertainties', async () => {
  for (const status of ['agreement', 'not_required']) {
    const { dir } = fixture({ audioVerification: { status } });
    const mock = mockNotion('');
    const result = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
    assert.equal(result.status, 'written', `${status} without uncertainties passes`);
  }
});

test('audio review: evidence-backed manual review overrides unresolved review; thin evidence does not', async () => {
  const { dir } = fixture({ audioVerification: { status: 'needs_review', manualReview } });
  const mock = mockNotion('');
  const ok = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(ok.status, 'written');
  for (const thin of [
    { status: 'needs_review', manualReview: { ...manualReview, evidence: [] } },
    { status: 'needs_review', manualReview: { ...manualReview, evidence: ['  '] } },
    { status: 'needs_review', manualReview: { ...manualReview, reviewedBy: '' } },
    { status: 'needs_review', manualReview: { ...manualReview, reviewedBy: undefined } },
    { status: 'needs_review', manualReview: { ...manualReview, reviewedAt: 'not-a-date' } },
    { status: 'needs_review', manualReview: null },
  ]) {
    const { dir: d } = fixture({ audioVerification: thin });
    await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: d, fetchFn: mock.fetchFn, allowFlagged: true }),
      e => e.code === 'audio_review_required', 'thin or unbound manual review never unlocks export');
  }
});

test('audio review: legacy Phase 2 snapshots without the field keep the existing workflow', async () => {
  const { dir } = fixture(); // no audioVerification key at all
  const mock = mockNotion('');
  const result = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
  assert.equal(result.status, 'written');
});

// ---- readPageMarkdown / writePageMarkdown semantics ----

test('writePageMarkdown: update, replay-noop readback and confirmed content', async () => {
  const mock = mockNotion('# 原始內容');
  const usage = { requests: 0, ms: 0 };
  const written = await writePageMarkdown({ ...base, markdown: '# 驗證內容', fetchFn: mock.fetchFn, usage });
  assert.equal(written.hash, sha256(normalizedMarkdown('# 驗證內容')));
  const after = await readPageMarkdown({ ...base, fetchFn: mock.fetchFn, usage });
  assert.equal(after.hash, written.hash, 'read-back confirms the update');
  assert.equal(mock.state.calls.filter(c => c.method === 'PATCH').length, 1, 'one write, no duplicates');
});

test('writePageMarkdown: rollback restores the original markdown byte-for-byte after normalization', async () => {
  const original = '# 原始內容\n\n- 第一項\n\n> 引用';
  const mock = mockNotion(original);
  const originalRead = await readPageMarkdown({ ...base, fetchFn: mock.fetchFn });
  await writePageMarkdown({ ...base, markdown: '# 驗證內容', fetchFn: mock.fetchFn });
  const rolledBack = await writePageMarkdown({ ...base, markdown: originalRead.markdown, fetchFn: mock.fetchFn });
  assert.equal(rolledBack.hash, originalRead.hash, 'rollback hash matches the original backup hash');
  assert.equal(mock.state.markdown, original, 'original content restored verbatim');
});

test('permissions: GET 403 fails before any write; PATCH 403 rejects without mutating', async () => {
  const mock = mockNotion('');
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
  await assert.rejects(writePageMarkdown({ ...base, markdown: '# x', fetchFn: mock.fetchFn }),
    e => e.code === 'write_rejected' && e.status === 403, '403 on PATCH is a rejected write, not uncertain — it was never applied');
  assert.equal(mock.state.markdown, '', 'rejected write changed nothing');
});

test('readPageMarkdown refuses truncated pages and unknown blocks; writes never proceed', async () => {
  const mock = mockNotion('');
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
    const mock = mockNotion('');
    const { dir } = fixture();
    const ok = await exportMeetingToNotion({ ...base, snapshotPath: dir, fetchFn: mock.fetchFn });
    assert.equal(ok.status, 'written');
    assert.equal(calls.length, 1, 'policy checked once per export');
    assert.deepEqual(calls[0].slice(0, 2), ['notion', API_ORIGIN]);
    setAssertDataTransfer(async () => { throw new Error('資料傳輸政策未核准'); });
    const mock2 = mockNotion('');
    const { dir: dir2 } = fixture();
    await assert.rejects(exportMeetingToNotion({ ...base, snapshotPath: dir2, fetchFn: mock2.fetchFn }),
      e => e.message.includes('資料傳輸政策'));
    assert.equal(mock2.state.calls.length, 0, 'a blocked policy prevents even the pre-write read');
  } finally {
    setAssertDataTransfer(original);
  }
});
