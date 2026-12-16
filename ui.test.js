import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import { loadMarkdownRuntime } from './ui-assets.js';

const html = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const script = scripts.at(-1);
const esc = html.match(/^const esc = .*;$/m)[0];
const markdownSource = script.slice(script.indexOf('function markdown('), script.indexOf('const pendingNotes'));

function markdownContext() {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  dom.window.eval(loadMarkdownRuntime());
  const context = dom.getInternalVMContext();
  vm.runInContext(`${esc}\n${markdownSource}\n${script.slice(script.indexOf('const cites ='), script.indexOf('function transcriptCopy('))}`, context);
  return context;
}

function fullUiContext(fetcher = async () => ({ ok: true, status: 200, statusText: 'OK', json: async () => ({}) }), play = () => Promise.resolve(), confirm = () => true) {
  const dom = new JSDOM(html, { url: 'http://localhost/', runScripts: 'outside-only' });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {} });
  dom.window.fetch = fetcher;
  dom.window.confirm = confirm;
  Object.defineProperty(dom.window.crypto, 'randomUUID', { configurable: true, value: () => 'new-review-prompt-id' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  const playCalls = [], pauseCalls = [];
  dom.window.HTMLMediaElement.prototype.play = function () { playCalls.push(this); return play(this); };
  dom.window.HTMLMediaElement.prototype.pause = function () { pauseCalls.push(this); };
  dom.window.eval(loadMarkdownRuntime());
  const context = dom.getInternalVMContext();
  const run = source => vm.runInContext(source, context);
  run(script.replace(/boot\(\);\s*$/, ''));
  for (const name of ['me', 'current', 'tab', 'reviewStates', 'reviewPromptsCache']) {
    Object.defineProperty(context, name, { configurable: true, get: () => run(name), set: value => {
      context.__uiValue = value;
      run(`${name} = __uiValue`);
    } });
  }
  const set = values => {
    const entries = Object.entries(values);
    entries.forEach(([, value], index) => { context[`__ui${index}`] = value; });
    run(entries.map(([name], index) => `${name} = __ui${index}`).join('\n'));
  };
  return { dom, context, run, set, playCalls, pauseCalls };
}

const meetingFixture = (overrides = {}) => ({
  id: '11111111-1111-4111-8111-111111111111', title: 'Synthetic meeting', createdAt: '2026-11-10T10:00:00+08:00',
  sections: [], segments: [], summary: '', summaryStale: false, notes: '', status: 'draft', template: 'auto',
  speakers: {}, actions: [], tags: [], location: '', brief: '', scheduledAt: '', agentId: 'general', lang: 'zh-TW',
  language: '', glossary: '', outputLang: '', instructions: '', people: [], participants: [], teams: [], usage: [],
  perm: 'edit', access: 'view', comments: [], speakerHints: [], ...overrides,
});
const apiResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300, status, statusText: status === 409 ? 'Conflict' : 'OK', json: async () => body,
});
const flushUi = () => new Promise(resolve => setImmediate(resolve));

test('UI scripts parse and full Markdown renders with safe links and literal HTML', () => {
  for (const source of scripts) new vm.Script(source);
  const context = markdownContext(), box = context.document.createElement('div');
  box.innerHTML = context.markdown('# 議程\n\n**重點** 和 *說明*\n\n- [x] 完成\n1. 下一步\n\n> 引言\n\n```js\n<script>alert(1)</script>\n```\n[文件](https://example.com)');
  assert.equal(box.querySelector('h1').textContent, '議程');
  assert.equal(box.querySelector('strong').textContent, '重點');
  assert.equal(box.querySelector('em').textContent, '說明');
  assert.equal(box.querySelector('input').disabled, true);
  assert.equal(box.querySelector('input').checked, true);
  assert.ok(box.querySelector('ol'));
  assert.equal(box.querySelector('blockquote').textContent.trim(), '引言');
  assert.equal(box.querySelector('pre code').textContent.trim(), '<script>alert(1)</script>');
  assert.equal(box.querySelector('a').href, 'https://example.com/');
  for (const value of ['[執行](javascript:alert)', '[內容](data:text/html,bad)', '[編碼](javascript&#58;alert)', '<img src=x onerror=alert(1)>', '<svg onload=alert(1)>', '<input id=notes name=current>']) {
    box.innerHTML = context.markdown(value);
    assert.equal(box.querySelector('script, img, svg, input, [onclick], [onerror], [onload], [id], [name], [href]'), null, value);
  }
  assert.equal(context.markdown('`**literal**`').trim(), '<p><code>**literal**</code></p>');
  box.innerHTML = context.markdown('```\n未結束的程式碼');
  assert.equal(box.querySelector('pre code').textContent.trim(), '未結束的程式碼');
  assert.doesNotMatch(context.markdown('[引號](https://example.com/"onclick="x)'), /href="[^"]*"onclick=/);
});

test('shared Markdown supports GFM tables, nested lists, references and images', () => {
  const context = markdownContext(), box = context.document.createElement('div');
  box.innerHTML = context.markdown('標題\n===\n\n| 項目 | 狀態 |\n| :--- | ---: |\n| **API** | ~~舊版~~ |\n\n1. 父項\n   - 子項\n     - 孫項\n\n[文件][doc] 與 https://example.com\n\n[doc]: https://example.com/docs "參考"\n\n![示意圖](https://example.com/image.png)\n\n---');
  assert.equal(box.querySelector('h1').textContent, '標題');
  assert.equal(box.querySelector('thead th').textContent, '項目');
  assert.equal(box.querySelector('tbody td strong').textContent, 'API');
  assert.equal(box.querySelector('tbody td del').textContent, '舊版');
  assert.equal(box.querySelector('ol > li > ul > li > ul > li').textContent.trim(), '孫項');
  assert.equal(box.querySelector('a[title="參考"]').href, 'https://example.com/docs');
  assert.equal(box.querySelectorAll('a').length, 2);
  assert.equal(box.querySelector('img').alt, '示意圖');
  assert.ok(box.querySelector('hr'));
  assert.match(html, /class="summary markdown"/);
  assert.match(html, /class="markdown">\$\{markdown\(c.text\)\}/);
  assert.equal(context.markdown('**API** 與 `code`', true), '<strong>API</strong> 與 <code>code</code>');
  assert.match(html, /markdown\(a.text, true\)/);
});

test('summary Markdown preserves action indexes, saved completion and citation targets', () => {
  const context = markdownContext(), box = context.document.createElement('div');
  const m = { id: 'meeting', summary: '```\n- [ ] 程式碼示例\n```\n\n- [ ] **測試** — _Amy_ [2]\n- [ ] 父項\n  - [x] 子項 — Bob [3]\n\n引用 [2] 與 [2-3]，程式碼 `[3]` 與 [文件](https://example.com/3)。', actions: [
    { text: '程式碼示例', owner: '未指定', done: false }, { text: '測試', owner: '_Amy_', done: true },
    { text: '父項', owner: '未指定', done: false }, { text: '子項', owner: 'Bob', done: false },
  ] };
  const before = JSON.stringify(m);
  box.innerHTML = context.renderSummary(m);
  const inputs = [...box.querySelectorAll('input')];
  assert.deepEqual(inputs.map(input => input.checked), [true, false, false]);
  assert.deepEqual(inputs.map(input => input.disabled), [false, false, false]);
  assert.deepEqual(inputs.map(input => input.getAttribute('onchange')), [1, 2, 3].map(i => `setDone("meeting", ${i}, this.checked)`));
  assert.ok(box.querySelector('label.todo.done'));
  assert.equal(box.querySelector('a.cite').getAttribute('onclick'), 'return seek(2)');
  assert.ok([...box.querySelectorAll('a.cite')].some(a => a.textContent === '[逐字稿 2-3]' && a.getAttribute('onclick') === 'return seek(2)'));
  assert.equal(box.querySelector('code a, pre a, a a'), null);
  assert.equal(box.querySelector('a[href="https://example.com/3"]').textContent, '文件');
  assert.equal(JSON.stringify(m), before, 'rendering must not mutate stored Markdown or actions');
});

test('notes autosave retains edits made while a previous save is in flight', async () => {
  let release;
  const saved = [], status = { dataset: { copyKind: 'notes' } };
  const context = vm.createContext({
    current: { id: 'draft', notes: '' },
    tab: 'notes',
    $: () => status,
    clearTimeout: () => {}, setTimeout: () => 1,
    invalidateReview: () => {},
    api: async (_url, opts) => {
      const { notes } = JSON.parse(opts.body);
      saved.push(notes);
      if (saved.length === 1) await new Promise(resolve => { release = resolve; });
      return { id: 'draft', notes };
    },
    json: (_method, body) => ({ body: JSON.stringify(body) }),
  });
  const source = script.slice(script.indexOf('const pendingNotes'), script.indexOf('function notesEditor'));
  vm.runInContext(source, context);
  context.editNotes('第一版');
  assert.equal(status.disabled, false, 'typing notes immediately enables copying');
  const first = context.saveNotes();
  await new Promise(resolve => setImmediate(resolve));
  context.editNotes('第二版');
  release();
  await first;
  assert.equal(context.current.notes, '第二版');
  await context.saveNotes();
  assert.deepEqual(saved, ['第一版', '第二版']);
  assert.equal(status.textContent, '已儲存');
  context.api = async () => { throw new Error('offline'); };
  context.editNotes('離線內容');
  await assert.rejects(context.saveNotes(), /offline/);
  assert.equal(context.current.notes, '離線內容');
  assert.match(status.textContent, /儲存失敗/);
  context.api = async (_url, opts) => ({ id: 'draft', notes: JSON.parse(opts.body).notes });
  await context.saveNotes();
  assert.equal(context.current.notes, '離線內容');
  assert.equal(status.textContent, '已儲存');
  vm.runInContext("pendingNotes.set('blocked', '# retained')", context);
  context.api = async (url, opts) => {
    if (url.endsWith('/blocked')) throw Error('permission revoked');
    return { id: 'draft', notes: JSON.parse(opts.body).notes };
  };
  context.editNotes('另一場會議仍可儲存');
  await context.saveNotes();
  assert.equal(context.current.notes, '另一場會議仍可儲存');
  assert.equal(vm.runInContext("pendingNotes.get('blocked')", context), '# retained');
  assert.equal(vm.runInContext("pendingNotes.has('draft')", context), false);
});

test('multiple uploads keep selection order, stop on failure and retain saved sections', async () => {
  const calls = [], alerts = [], sections = [];
  const context = vm.createContext({
    current: { id: 'meeting', notes: '# 筆記', sections: [] }, pendingNotes: new Map(), pollTimer: null,
    location: { hash: '#meeting' },
    URLSearchParams, clearTimeout: () => {}, render: () => {}, refreshList: () => {},
    saveNotes: async () => {}, $: () => ({}), alert: message => alerts.push(message),
    api: async (url, opts) => {
      calls.push(new URL(url, 'http://localhost').searchParams.get('filename'));
      if (calls.length === 3) throw new Error('連線中斷');
      sections.push({ id: String(calls.length), title: opts.body.name });
      return { id: 'meeting', notes: '# 筆記', sections: [...sections] };
    },
  });
  vm.runInContext(script.slice(script.indexOf('let uploading ='), script.indexOf('async function upload(blob')), context);
  await context.uploadFiles(['C.mp3', 'A.mp4', 'B.wav', 'D.mp3'].map(name => ({ name })));
  assert.deepEqual(calls, ['C.mp3', 'A.mp4', 'B.wav']);
  assert.deepEqual(context.current.sections.map(s => s.title), ['C.mp3', 'A.mp4']);
  assert.match(alerts[0], /已成功上傳的 section 仍然保留/);
});

test('upload completion does not replace another route or overwrite another meeting', async () => {
  for (const destination of ['#actions', '#search=test', '#other:notes']) {
    const rendered = [];
    let refreshed = 0;
    const context = vm.createContext({
      current: { id: 'meeting', notes: 'original' }, location: { hash: '#meeting' },
      pendingNotes: new Map(), pollTimer: null, URLSearchParams, clearTimeout: () => {},
      render: m => rendered.push(m.id), refreshList: () => refreshed++, saveNotes: async () => {},
      $: () => ({}), alert: () => {},
      api: async () => {
        context.location.hash = destination;
        if (destination.startsWith('#other')) context.current = { id: 'other', notes: 'other notes' };
        return { id: 'meeting', notes: 'server response' };
      },
    });
    vm.runInContext(script.slice(script.indexOf('let uploading ='), script.indexOf('async function upload(blob')), context);
    await context.uploadFiles([{ name: 'clip.wav' }]);
    assert.deepEqual(rendered, destination.startsWith('#other') ? ['meeting', 'other'] : ['meeting']);
    assert.equal(context.current.notes, destination.startsWith('#other') ? 'other notes' : 'original');
    assert.equal(refreshed, 1);
  }
});

test('transcript highlight keeps the latest segment within its section across gaps or missing end times', () => {
  const audio = { paused: false, currentTime: 4 };
  let active;
  const elements = new Map([1, 2, 3].map(n => {
    const el = { scrollIntoView() {}, classList: { add() { active = el; }, remove() { active = null; } } };
    return [`seg-${n}`, el];
  }));
  const context = vm.createContext({
    $: () => audio, selectedSection: 'a', activeSeg: 0,
    current: { segments: [{ sectionId: 'a', start: 0, end: 1 }, { sectionId: 'b', start: 3 }, { sectionId: 'a', start: 6 }] },
    document: { getElementById: id => elements.get(id), querySelector: () => active },
  });
  vm.runInContext(script.slice(script.indexOf('function syncTranscript()'), script.indexOf('async function addComment()')), context);
  context.syncTranscript();
  assert.equal(context.activeSeg, 1);
  audio.currentTime = 7;
  context.syncTranscript();
  assert.equal(context.activeSeg, 3);
});

test('failed note saves retain the pending draft and still allow navigation', async () => {
  let opened = 0;
  const warnings = [], pendingNotes = new Map([['meeting', '# unsaved']]);
  const context = vm.createContext({
    pendingNotes, saveNotes: async () => { throw Error('offline'); }, alert: text => warnings.push(text),
    rec: null, me: {}, authInfo: {}, draftId: null, uploading: false, location: { hash: '#actions' }, $: () => ({}),
    document: { querySelectorAll: () => [] }, showActions: () => { opened++; },
  });
  vm.runInContext(script.slice(script.indexOf('async function route()'), script.indexOf("window.addEventListener('hashchange'")), context);
  await context.route();
  assert.equal(opened, 1);
  assert.equal(pendingNotes.get('meeting'), '# unsaved');
  assert.match(warnings[0], /內容仍暫存在此分頁/);
});

test('leaving an untouched new meeting asks the server to discard it, once', async () => {
  const calls = [], context = vm.createContext({
    pendingNotes: new Map(), saveNotes: async () => {}, rec: null, me: {}, authInfo: {}, draftId: 'draft', uploading: false, location: { hash: '#actions' }, $: () => ({}),
    document: { querySelectorAll: () => [] }, showActions: () => {}, refreshList: () => {},
    api: async (url, opts) => { calls.push([url, opts.method]); return { ok: true, purged: true }; },
  });
  vm.runInContext(script.slice(script.indexOf('async function route()'), script.indexOf("window.addEventListener('hashchange'")), context);
  context.location.hash = '#draft:notes';
  await context.route();
  assert.deepEqual(calls, [], 'staying on the draft keeps it');
  context.location.hash = '#actions';
  await context.route();
  await context.route();
  assert.deepEqual(calls, [['/api/meetings/draft?ifEmpty=1', 'DELETE']]);
});

test('transcript copy follows section order, speaker names and visible text mode', () => {
  const definitions = ['fmt', 'spk', 'tidy'].map(name => html.match(new RegExp(`^const ${name} = .*;$`, 'm'))[0]).join('\n');
  const context = vm.createContext({});
  vm.runInContext(`${definitions}\nlet showRaw = false, tidyView = true;\n${script.slice(script.indexOf('function transcriptCopy('), script.indexOf('function renderedCopyText('))}`, context);
  const m = {
    sections: [{ id: 'b', title: 'B & 確認' }, { id: 'a', title: 'A' }], speakers: { 0: 'Amy', 1: 'Bob' },
    segments: [{ sectionId: 'b', start: 1, speaker: 0, text: '嗯，內容 & <tag>', raw: 'RAW B' },
      { sectionId: 'a', start: 3, speaker: 1, text: '其他', raw: 'RAW A' }, { sectionId: 'b', start: 4, speaker: 0, text: '嗯。', raw: 'RAW filler' }],
  };
  assert.equal(context.transcriptCopy(m, 'b'), 'Section 1：B & 確認\n[1] 00:01 Amy：內容 & <tag>');
  assert.equal(context.transcriptCopy(m, 'a'), 'Section 2：A\n[2] 00:03 Bob：其他');
  const all = context.transcriptCopy(m);
  assert.ok(all.indexOf('B & 確認') < all.indexOf('Section 2：A'));
  assert.equal(context.transcriptCopy(m, 'missing'), '');
  vm.runInContext('showRaw = true', context);
  assert.match(context.transcriptCopy(m, 'b'), /RAW B[\s\S]*RAW filler/);
  assert.doesNotMatch(context.transcriptCopy(m, 'b'), /RAW A/);
  vm.runInContext('showRaw = false; tidyView = false', context);
  assert.match(context.transcriptCopy(m, 'b'), /嗯。/);
  assert.match(context.transcriptCopy({ originalName: 'legacy.wav', segments: [{ start: 0, speaker: 0, text: '舊逐字稿' }] }), /Section 1：legacy.wav\n\[1\] 00:00 Speaker A：舊逐字稿/);
});

test('copy uses rendered plain text, scopes transcript sections and reports clipboard errors', async () => {
  const writes = [], rendered = [], status = {};
  const context = vm.createContext({
    current: { notes: '**重點** & <內容>' }, $: () => status,
    markdown: () => '<strong>重點</strong> &amp; &lt;內容&gt;', renderSummary: () => '<h3>摘要</h3>',
    renderedCopyText: html => { rendered.push(html); return html.startsWith('<h3>') ? '摘要' : '重點 & <內容>'; },
    transcriptCopy: (_m, id) => `Section ${id}`,
    navigator: { clipboard: { writeText: async text => writes.push(text) } },
  });
  vm.runInContext(script.slice(script.indexOf('async function copyContent('), script.indexOf('function seek(')), context);
  await context.copyContent('notes');
  assert.equal(writes[0], '重點 & <內容>');
  assert.match(rendered[0], /<strong>/);
  assert.equal(status.textContent, '已複製到剪貼簿');
  await context.copyContent('summary');
  assert.equal(writes[1], '摘要');
  await context.copyContent('transcript', 'b');
  assert.equal(writes[2], 'Section b');
  context.navigator.clipboard.writeText = async () => { throw Error('denied'); };
  await context.copyContent('summary');
  assert.match(status.textContent, /瀏覽器未允許複製/);
  context.navigator = {};
  await context.copyContent('summary');
  assert.match(status.textContent, /手動選取文字複製/);
  context.renderedCopyText = () => '';
  await context.copyContent('notes');
  assert.equal(status.textContent, '尚無可複製的內容');
  assert.equal(writes.length, 3);
});

test('saved diagrams embed PNG Markdown, reopen in the zoom dialog and copy in their own scope', async () => {
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xW0cAAAAASUVORK5CYII=';
  const src = `data:image/png;base64,${data}`, writes = [];
  const m = meetingFixture({
    summary: '# Shared summary', summaryDiagram: data, perm: 'view',
    sections: [{ id: 'legacy', title: 'Fixture section', transcribed: true }],
  });
  const turn = { id: 'turn-1', question: 'Synthetic question', answer: 'Private answer', diagram: { data } };
  const { dom, context, run, set } = fullUiContext();
  const { document, navigator } = dom.window;
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => writes.push(text) } });
  const dialog = document.querySelector('#diagram-dialog');
  dialog.showModal = () => { dialog.open = true; };
  set({ me: { id: 'viewer', role: 'readonly' }, current: m, tab: 'summary' });
  run('render(current)');
  let thumbnail = document.querySelector('.summary .diagram-thumbnail');
  assert.equal(thumbnail.querySelector('img').src, src);
  assert.equal(thumbnail.getAttribute('aria-label'), '放大會議摘要圖');
  await context.copyDiagramMarkdown(thumbnail.nextElementSibling);
  assert.equal(writes.at(-1), `![會議摘要圖](${src})\n\n${m.summary}`);
  assert.equal(document.querySelector('.review-answer .diagram-thumbnail'), null);

  run("tab = 'review'; reviewState(current.id).loaded = true");
  context.reviewState(m.id).messages = [turn];
  run('render(current)');
  thumbnail = document.querySelector('.review-answer .diagram-thumbnail');
  assert.equal(thumbnail.querySelector('img').src, src);
  await context.copyDiagramMarkdown(thumbnail.nextElementSibling);
  assert.equal(writes.at(-1), `![會議檢討圖](${src})\n\n${turn.answer}`);
  context.openSavedDiagram(thumbnail);
  assert.equal(dialog.open, true);
  assert.equal(document.querySelector('#diagram-preview').src, src);
  const zoom = document.querySelector('#diagram-zoom'), viewport = document.querySelector('#diagram-viewport');
  context.setDiagramZoom(true);
  assert.equal(zoom.getAttribute('aria-pressed'), 'true');
  assert.ok(viewport.classList.contains('zoomed'));
  const download = document.querySelector('#diagram-download');
  assert.equal(download.hidden, false);
  assert.equal(download.href, src);
  assert.equal(download.download, '會議檢討圖.png');
  context.resetMeetingDiagram(dialog);
  assert.equal(zoom.getAttribute('aria-pressed'), 'false');
  assert.equal(viewport.hidden, true);
  assert.equal(download.hasAttribute('href'), false);
  assert.equal(context.savedDiagram('data:image/svg+xml;base64,PHN2Zy8+'), '');
  dom.window.close();
});

test('processing actions distinguish pending audio, fresh summaries and stale summaries', () => {
  const context = vm.createContext({});
  vm.runInContext(script.slice(script.indexOf('function processingAction('), script.indexOf('function render(')), context);
  const action = m => JSON.parse(JSON.stringify(context.processingAction(m)));
  assert.equal(context.processingAction({ sections: [] }), null);
  assert.deepEqual(action({ sections: [{ transcribed: false }], summary: '' }), { label: '轉錄並產生摘要', primary: true, retranscribe: false });
  assert.deepEqual(action({ sections: [{ transcribed: true }], summary: '' }), { label: '產生摘要', primary: true, retranscribe: true });
  assert.deepEqual(action({ sections: [{ transcribed: true }], summary: '摘要', summaryStale: true }), { label: '更新摘要', primary: true, retranscribe: true });
  assert.deepEqual(action({ sections: [{ transcribed: true }], summary: '摘要' }), { label: '重新產生摘要', primary: false, retranscribe: true });
  assert.equal(action({ sections: [{ transcribed: true }, { transcribed: false }], summary: '舊摘要' }).label, '轉錄並產生摘要');
});

test('mobile sidebar starts closed, closes after navigation and preserves desktop preference', () => {
  const classes = new Set(), stored = new Map(), writes = [];
  let changed, navigate, focused;
  const media = { matches: true, addEventListener: (_event, callback) => { changed = callback; } };
  const context = vm.createContext({
    matchMedia: () => media, setSideWidth: () => {},
    document: { body: { classList: { contains: name => classes.has(name), toggle: (name, value) => value ? classes.add(name) : classes.delete(name) } } },
    localStorage: { getItem: name => stored.get(name), setItem: (name, value) => { writes.push([name, value]); stored.set(name, value); } },
    $: selector => selector === 'aside' ? { addEventListener: (_event, callback) => { navigate = callback; } } : { focus: () => { focused = selector; } },
  });
  vm.runInContext(script.slice(script.indexOf('const narrowScreen ='), script.indexOf("$('#resizer').addEventListener")), context);
  assert.equal(classes.has('side-collapsed'), true);
  assert.equal(writes.length, 0);
  context.toggleSide(false);
  assert.equal(focused, 'aside a:not([hidden])');
  navigate({ target: { closest: () => ({}) } });
  assert.equal(classes.has('side-collapsed'), true);
  assert.equal(focused, '#side-open');
  media.matches = false; changed();
  assert.equal(classes.has('side-collapsed'), false);
  context.toggleSide(true);
  assert.equal(stored.get('sideCollapsed'), '1');
  media.matches = true; changed(); context.toggleSide(false);
  assert.equal(stored.get('sideCollapsed'), '1', 'opening the mobile overlay must not change desktop preference');
  media.matches = false; changed();
  assert.equal(classes.has('side-collapsed'), true);
});

test('section play buttons autoplay, seek stays paused, and the shared player follows A-B-A', () => {
  const { dom, context, playCalls, pauseCalls } = fullUiContext();
  const meeting = meetingFixture({ status: 'done', sections: [
    { id: 'a', title: 'First <section>', originalName: 'first.mp3', transcribed: true },
    { id: 'b', title: 'Second', originalName: 'second.mp3', transcribed: true },
  ], segments: [{ sectionId: 'b', start: 4, end: 5, speaker: 0, text: '對照音訊', raw: '對照音訊' }] });
  context.me = { id: 'reviewer', role: 'member', displayName: 'Tester' };
  context.current = meeting;
  context.render(meeting);
  let audio = dom.window.document.querySelector('#audio');
  assert.equal(audio.getAttribute('src'), `/api/meetings/${meeting.id}/audio?section=a`);
  assert.equal(dom.window.document.querySelector('.current-section').textContent, '目前選取：第 1 部分 · First <section>');
  const firstButton = dom.window.document.querySelector('.media-section button[data-keep]');
  assert.equal(firstButton.textContent, '已選取');
  assert.equal(firstButton.getAttribute('aria-pressed'), 'true');
  assert.match(firstButton.getAttribute('aria-label'), /播放第 1 部分：First/);
  assert.doesNotMatch(firstButton.textContent, /目前播放/);
  context.setRate(1.5);
  context.render(meeting);
  assert.equal(dom.window.document.querySelector('#audio'), audio, 'same-section renders retain the shared audio element');
  assert.equal(audio.playbackRate, 1.5);

  const buttons = () => [...dom.window.document.querySelectorAll('.media-section button[data-keep]')];
  vm.runInContext(buttons()[1].getAttribute('onclick'), context);
  let audioB = dom.window.document.querySelector('#audio');
  assert.equal(audioB.getAttribute('src'), `/api/meetings/${meeting.id}/audio?section=b`);
  assert.equal(playCalls.at(-1), audioB);
  assert.equal(pauseCalls.at(-1), audio);
  vm.runInContext(buttons()[0].getAttribute('onclick'), context);
  const audioA = dom.window.document.querySelector('#audio');
  assert.equal(audioA.getAttribute('src'), `/api/meetings/${meeting.id}/audio?section=a`);
  assert.equal(playCalls.at(-1), audioA);
  assert.notEqual(audioA, audioB);
  const playsBeforeSeek = playCalls.length;
  assert.equal(context.seek(1), false);
  assert.equal(dom.window.document.querySelector('#audio').getAttribute('src'), `/api/meetings/${meeting.id}/audio?section=b`);
  assert.equal(playCalls.length, playsBeforeSeek, 'citation seeking selects and jumps without autoplay');
  context.playSection('a');

  meeting.perm = 'view';
  meeting.sections = [meeting.sections[1], { ...meeting.sections[0], title: 'Renamed <section>' }];
  context.render(meeting);
  assert.equal(dom.window.document.querySelector('.current-section').textContent, '目前選取：第 2 部分 · Renamed <section>');
  const readonlyPlay = buttons()[1];
  assert.equal(readonlyPlay.disabled, false);
  vm.runInContext(readonlyPlay.getAttribute('onclick'), context);
  assert.equal(playCalls.at(-1), dom.window.document.querySelector('#audio'), 'readonly users can still play sections');
});

test('section playback errors are visible and expected AbortError is ignored', async () => {
  let failure = Error('unsupported codec');
  const { dom, context, playCalls } = fullUiContext(undefined, () => Promise.reject(failure));
  const meeting = meetingFixture({ status: 'done', sections: [
    { id: 'a', title: 'First', originalName: 'first.mp3', transcribed: true },
    { id: 'b', title: 'Second', originalName: 'second.mp3', transcribed: true },
  ] });
  context.me = { id: 'reviewer', role: 'member' };
  context.current = meeting;
  context.render(meeting);
  context.playSection('a', true);
  await flushUi();
  assert.match(dom.window.document.querySelector('#player-status').textContent, /unsupported codec/);
  failure = Object.assign(Error('source changed'), { name: 'AbortError' });
  context.playSection('b', true);
  await flushUi();
  assert.equal(dom.window.document.querySelector('#player-status').textContent, '');
  assert.equal(playCalls.length, 2);
});

test('note-only drafts expose private review, save personal prompts, and never load answer images', async () => {
  const prompts = { presets: [
    { id: 'question', title: '會議問題', prompt: '請依會議內容回答。', sources: [
      { title: '參考指南', url: 'https://example.com/guide' }, { title: '不安全連結', url: 'javascript:alert(1)' },
    ] },
  ], custom: [{ id: 'existing', title: '既有提示', prompt: '保留這個提示。' }] };
  const writes = [];
  const fetcher = async (path, options = {}) => {
    if (path === '/api/review-prompts' && options.method === 'PUT') {
      const body = JSON.parse(options.body); writes.push(body.custom);
      return apiResponse({ presets: prompts.presets, custom: body.custom });
    }
    if (path === '/api/review-prompts') return apiResponse(prompts);
    if (path.endsWith('/review')) return apiResponse({ contextHash: 'same', messages: [{
      id: 'saved', question: '舊問題', answer: '參考 [1]。\n\n![遠端圖片](https://example.com/private.png)',
      createdAt: '2026-11-10T10:00:00+08:00', model: 'synthetic-model', effort: 'low', contextHash: 'same',
    }] });
    return apiResponse({});
  };
  const { dom, context } = fullUiContext(fetcher);
  const meeting = meetingFixture({ notes: '# 草稿筆記' });
  context.me = { id: 'reviewer', role: 'member' };
  context.current = meeting;
  context.render(meeting);
  assert.ok(dom.window.document.querySelector('#notes'), 'note-only drafts keep the notes editor available');
  assert.ok([...dom.window.document.querySelectorAll('[role=tab]')].some(tab => tab.textContent === '會議檢討'));
  context.setTab('review');
  await flushUi();
  await flushUi();
  assert.match(dom.window.document.querySelector('.review').textContent, /只有目前帳號能在此 app 查看對話；對話不隨會議分享/);
  assert.equal(dom.window.document.querySelectorAll('.review-sources a').length, 1);
  assert.ok(dom.window.document.querySelector('.review-message .cite'));
  const answer = dom.window.document.querySelector('.review-message .review-answer');
  assert.equal(answer.querySelector('img'), null, 'private answers must not trigger remote image requests');
  assert.match(answer.textContent, /遠端圖片/);

  dom.window.document.querySelector('#review-title').value = '我的回顧';
  dom.window.document.querySelector('#review-prompt').value = '先區分事實與推測。';
  await context.saveReviewPrompt();
  assert.equal(writes[0].length, 2, 'saving a built-in prompt preserves the other personal prompts');
  const saved = writes[0].find(prompt => prompt.id === 'new-review-prompt-id');
  assert.deepEqual({ title: saved.title, prompt: saved.prompt }, { title: '我的回顧', prompt: '先區分事實與推測。' });
  dom.window.document.querySelector('#review-prompt').value = '更新後的個人提示。';
  await context.saveReviewPrompt();
  assert.equal(writes[1].length, 2);
  assert.equal(writes[1].find(prompt => prompt.id === saved.id).prompt, '更新後的個人提示。');
  const other = context.reviewState('22222222-2222-4222-8222-222222222222');
  context.reviewState(meeting.id).question = '目前草稿';
  other.question = '另一場草稿';
  assert.notEqual(context.reviewState(meeting.id).question, other.question);
  context.resetReviewData();
  context.me = { id: 'different-account', role: 'member' };
  assert.equal(context.reviewStates.size, 0, 'logout/account switch clears private review drafts and history');
  assert.equal(context.reviewPromptsCache, null);
});

test('review asks save latest notes first, reject oversized combined input, and retain drafts on 409', async () => {
  const calls = [], meeting = meetingFixture({ notes: '舊筆記' });
  const prompts = { presets: [{ id: 'question', title: '一般提問', prompt: '請依目前會議內容回答。' }], custom: [] };
  const fetcher = async (path, options = {}) => {
    const method = options.method ?? 'GET';
    calls.push({ path, method, body: options.body ? JSON.parse(options.body) : null });
    if (path === '/api/review-prompts') return apiResponse(prompts);
    if (path.endsWith('/review') && method === 'GET') return apiResponse({ contextHash: 'current', messages: [] });
    if (path.endsWith('/review') && method === 'POST') return apiResponse({ error: '會議內容已變更，請重試。' }, 409);
    if (method === 'PATCH') return apiResponse({ ...meeting, notes: JSON.parse(options.body).notes });
    return apiResponse({});
  };
  const { dom, context } = fullUiContext(fetcher);
  context.me = { id: 'reviewer', role: 'member' };
  context.current = meeting;
  context.tab = 'review';
  context.render(meeting);
  await flushUi();
  await flushUi();
  context.setReviewField('prompt', 'p'.repeat(10000));
  dom.window.document.querySelector('#review-question').value = '問題';
  context.setReviewField('question', '問題');
  await context.askReview();
  assert.match(dom.window.document.querySelector('[role=alert]').textContent, /提示詞與問題合計超過 10,000 字元/);
  assert.equal(calls.some(call => call.method === 'POST'), false);

  context.setReviewField('prompt', '依目前會議內容回答。');
  dom.window.document.querySelector('#review-question').value = '依最新筆記，我下一步要做什麼？';
  context.setReviewField('question', dom.window.document.querySelector('#review-question').value);
  vm.runInContext("pendingNotes.set(current.id, '最新筆記')", context);
  await context.askReview();
  const patchAt = calls.findIndex(call => call.method === 'PATCH');
  const postAt = calls.findIndex(call => call.method === 'POST');
  assert.ok(patchAt >= 0 && patchAt < postAt, 'the newest draft notes are saved before the review request');
  assert.equal(calls[patchAt].body.notes, '最新筆記');
  assert.match(calls[postAt].body.question, /依最新筆記，我下一步要做什麼？/);
  assert.match(dom.window.document.querySelector('#review-question').value, /依最新筆記/);
  assert.match(dom.window.document.querySelector('[role=alert]').textContent, /會議內容已變更/);
  assert.equal(context.reviewStates.get(meeting.id).needsRefresh, true);
});

test('in-flight review GET and POST responses cannot reactivate citations after section reordering', async () => {
  const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
  const gets = [deferred(), deferred(), deferred()];
  const post = deferred();
  let getCount = 0;
  const prompts = { presets: [{ id: 'question', title: '一般提問', prompt: '請回答。' }], custom: [] };
  const oldMessage = { id: 'old', question: '舊問題', answer: '舊引用 [2]', model: 'model', contextHash: 'before' };
  const fetcher = async (path, options = {}) => {
    if (path === '/api/review-prompts') return apiResponse(prompts);
    if (path.endsWith('/review') && options.method === 'POST') return post.promise;
    if (path.endsWith('/review')) return ++getCount <= gets.length ? gets[getCount - 1].promise : apiResponse({
      contextHash: 'after', messages: [oldMessage],
    });
    return apiResponse({});
  };
  const { dom, context } = fullUiContext(fetcher);
  const meeting = meetingFixture({ status: 'done', sections: [
    { id: 'a', title: 'First', originalName: 'first.mp3', transcribed: true },
    { id: 'b', title: 'Second', originalName: 'second.mp3', transcribed: true },
  ] });
  context.me = { id: 'reviewer', role: 'member' };
  context.current = meeting;
  context.tab = 'review';
  const state = context.reviewState(meeting.id);
  state.loaded = true;
  state.contextHash = 'before';
  state.messages = [oldMessage];
  context.invalidateReview(meeting.id);
  context.render(meeting);
  meeting.sections = [meeting.sections[1], meeting.sections[0]];
  context.invalidateReview(meeting.id);
  context.render(meeting);
  gets[0].resolve(apiResponse({ contextHash: 'before', messages: [oldMessage] }));
  await flushUi();
  await flushUi();
  assert.equal(getCount, 2, 'an obsolete GET automatically triggers a fresh context read');
  assert.equal(state.contextHash, 'before', 'the obsolete response does not replace the last known hash');
  assert.equal(dom.window.document.querySelector('.review-message .cite'), null);
  gets[1].resolve(apiResponse({ contextHash: 'after', messages: [oldMessage] }));
  await flushUi();
  await flushUi();
  assert.equal(state.contextHash, 'after');
  assert.equal(dom.window.document.querySelector('.review-message .cite'), null);

  dom.window.document.querySelector('#review-question').value = '新問題';
  context.setReviewField('question', '新問題');
  const asking = context.askReview();
  await flushUi();
  meeting.sections = [meeting.sections[1], meeting.sections[0]];
  context.invalidateReview(meeting.id);
  context.render(meeting);
  assert.equal(dom.window.document.querySelector('.review-message .cite'), null);
  post.resolve(apiResponse({ contextHash: 'before', messages: [{ ...oldMessage, id: 'late' }] }));
  await asking;
  assert.equal(state.needsRefresh, true);
  assert.equal(dom.window.document.querySelector('.review-message .cite'), null);
  gets[2].resolve(apiResponse({ contextHash: 'after', messages: [{ ...oldMessage, id: 'late' }] }));
  await flushUi();
  await flushUi();
  await flushUi();
  assert.equal(state.contextHash, 'after');
  assert.equal(dom.window.document.querySelector('.review-message .cite'), null, 'stale citations stay plain until the response hash matches');
  assert.match(dom.window.document.querySelector('.review-history').textContent, /會議內容已有變更/);
  assert.equal(getCount, 4, 'the pending GET is discarded and followed by another current-context read');
});

test('view, comment and readonly users can ask and clear private reviews without saving shared notes', async () => {
  for (const [perm, role] of [['view', 'member'], ['comment', 'member'], ['view', 'readonly']]) {
    const calls = [];
    const { dom, context } = fullUiContext(async (path, options = {}) => {
      const method = options.method ?? 'GET';
      calls.push({ path, method });
      if (path === '/api/review-prompts') return apiResponse({ presets: [{ id: 'question', title: '一般提問', prompt: '請回答。' }], custom: [] });
      return apiResponse({ contextHash: 'same', messages: method === 'DELETE' ? [] : [{ question: '我的問題', answer: '私人回答', contextHash: 'same' }] });
    });
    const meeting = meetingFixture({ perm, notes: '共享筆記' });
    context.me = { id: 'viewer', role };
    context.current = meeting;
    context.tab = 'review';
    context.render(meeting);
    await flushUi();
    await flushUi();
    assert.equal(dom.window.document.querySelector('[onclick="askReview()"]').disabled, false);
    assert.equal(dom.window.document.querySelector('[onclick="clearReviewHistory()"]').disabled, false);
    vm.runInContext("pendingNotes.set(current.id, '不得儲存的舊草稿')", context);
    dom.window.document.querySelector('#review-question').value = '我的問題';
    await context.askReview();
    assert.ok(calls.some(call => call.method === 'POST' && call.path.endsWith('/review')));
    assert.equal(calls.some(call => call.method === 'PATCH'), false);
    await context.clearReviewHistory();
    assert.ok(calls.some(call => call.method === 'DELETE' && call.path.endsWith('/review')));
    assert.equal(context.reviewState(meeting.id).messages.length, 0);
  }
});

test('admin sections collapse, preserve open state and keep hidden settings in saves', async () => {
  let saved;
  const source = `meeting:${meetingFixture().id}`;
  const learned = { terms: [{ term: 'SyntheticTerm', source, addedAt: '2026-11-10T10:00:00+08:00', enabled: true },
    { term: 'SecondTerm', source, addedAt: '2026-11-10T10:00:00+08:00', enabled: false }],
  transcription: { candidates: 1, limit: 200 }, bench: { cases: [], runs: [] } };
  const { dom, context, set } = fullUiContext(async (path, options = {}) => {
    if (path === '/api/learned') return apiResponse(learned);
    if (path === '/api/admin/ai') { saved = JSON.parse(options.body); return apiResponse(saved); }
    throw Error(`Unexpected admin request: ${path}`);
  });
  dom.window.document.querySelector('main').innerHTML = '<div id="learn-admin"></div><div id="ai-admin"></div>';
  set({ meetings: [meetingFixture()], aiCfg: {
    models: [{ id: 'test-model', label: 'Test model', enabled: true, default: true, provider: 'anthropic', model: 'test-model', effort: 'low' }],
    agents: [{ id: 'test-agent', name: 'Test agent', enabled: true, model: '', effort: '', skills: [], builtin: false }], uses: {},
  } });
  await context.renderLearnAdmin();
  assert.match(dom.window.document.querySelector('#admin-terms summary').textContent, /1 組來源，1 個共用辨識術語/);
  assert.equal(dom.window.document.querySelectorAll('#admin-terms tbody th[scope="rowgroup"]').length, 1);
  assert.equal(dom.window.document.querySelector('#admin-terms tbody th').rowSpan, 2);
  context.renderAIAdmin();
  for (const id of ['admin-terms', 'admin-bench', 'admin-models', 'admin-agents']) {
    const details = dom.window.document.getElementById(id);
    assert.equal(details.tagName, 'DETAILS');
    assert.equal(details.open, false);
    details.open = true;
  }
  await context.renderLearnAdmin('已更新');
  assert.equal(dom.window.document.getElementById('admin-terms').open, true);
  assert.equal(dom.window.document.getElementById('admin-bench').open, true);
  dom.window.document.querySelector('[data-model] [data-f="label"]').value = 'Edited model';
  context.addAgent();
  assert.equal(dom.window.document.getElementById('admin-agents').open, true);
  assert.equal(dom.window.document.getElementById('admin-models').open, true);
  dom.window.document.getElementById('admin-models').open = false;
  dom.window.document.getElementById('admin-agents').open = false;
  assert.equal(dom.window.document.querySelector('[onclick="saveAI()"]').closest('details'), null);
  await context.saveAI();
  assert.equal(saved.models[0].label, 'Edited model');
  assert.equal(saved.agents.length, 2);
  assert.equal(dom.window.document.getElementById('admin-models').open, false);
  assert.equal(dom.window.document.getElementById('admin-agents').open, false);
});

test('review disclosures render Markdown questions safely and retain user expansion choices', async () => {
  const messages = [
    { id: 'old', question: '# 長問題\n\n- **步驟一**\n- 步驟二\n\n![圖片](https://example.com/private)', answer: '舊回答 [1]', contextHash: 'same' },
    { id: 'latest', question: '最新問題', answer: '## 回覆\n\n- **下一步** [1]', contextHash: 'same' },
  ];
  const { dom, context } = fullUiContext(async path => apiResponse(path === '/api/review-prompts'
    ? { presets: [{ id: 'question', title: '一般提問', prompt: '請回答。' }], custom: [] } : { messages, contextHash: 'same' }));
  const meeting = meetingFixture();
  context.me = { id: 'reviewer', role: 'member' };
  context.current = meeting;
  context.tab = 'review';
  context.render(meeting);
  await flushUi(); await flushUi();
  const turns = [...dom.window.document.querySelectorAll('.review-message > details')];
  assert.equal(turns[0].open, false);
  assert.equal(turns[1].open, true);
  context.toggleReviewDisclosure(turns[1]);
  assert.equal(Object.hasOwn(context.reviewState(meeting.id).disclosures, 'turn:latest'), false, 'automatic expansion is not a permanent user choice');
  assert.equal(dom.window.document.querySelector('.review-settings').open, false);
  assert.equal(dom.window.document.querySelector('.review-question').open, false);
  assert.equal(dom.window.document.querySelector('.review-question h1').textContent, '長問題');
  assert.equal(dom.window.document.querySelectorAll('.review-question li').length, 2);
  assert.equal(dom.window.document.querySelector('.review-question strong').textContent, '步驟一');
  assert.equal(dom.window.document.querySelector('.review img'), null);
  assert.ok(dom.window.document.querySelector('.review-answer .cite'));
  turns[1].open = false;
  context.toggleReviewDisclosure(turns[1]);
  const question = dom.window.document.querySelector('.review-question');
  question.open = true;
  context.toggleReviewDisclosure(question);
  context.render(meeting);
  assert.equal(dom.window.document.querySelectorAll('.review-message > details')[1].open, false);
  assert.equal(dom.window.document.querySelector('.review-question').open, true);
});

test('meeting todos group by existing fields and save drag priority without losing completion or citations', async () => {
  const initial = [{ text: '**確認方案**', owner: 'Alex', done: false, cite: 2 }, { text: '提供回饋', owner: 'Bea', done: true, cite: 3 }, { text: '安排試行', owner: 'Alex', done: false, cite: null }];
  let stored = meetingFixture({ actions: initial }), writes = 0;
  const { dom, context } = fullUiContext(async (path, options = {}) => {
    if (options.method === 'PATCH') { writes++; stored = { ...stored, ...JSON.parse(options.body) }; return apiResponse(stored); }
    return apiResponse([stored]);
  });
  context.me = { id: 'editor', role: 'member' };
  context.current = stored;
  context.render(stored);
  assert.equal(dom.window.document.querySelector('.meeting-todos').open, false);
  context.setMeetingActionGroup('owner');
  assert.equal(dom.window.document.querySelectorAll('.meeting-todos > details').length, 2);
  context.setMeetingActionGroup('status');
  assert.equal(dom.window.document.querySelectorAll('.meeting-todos > details').length, 2);
  await context.moveMeetingAction(0, 99);
  assert.equal(writes, 0);
  await context.moveMeetingAction(0, 2);
  assert.deepEqual(stored.actions, [initial[1], initial[2], initial[0]]);
  assert.deepEqual(Array.from(context.current.actions, a => a.text), [initial[1].text, initial[2].text, initial[0].text]);
  const transfer = { values: {}, setData(type, value) { this.values[type] = value; }, getData(type) { return this.values[type]; } };
  context.startMeetingActionDrag({ dataTransfer: transfer, preventDefault() {} }, 0);
  await context.dropMeetingAction({ dataTransfer: transfer, currentTarget: { dataset: { actionIndex: '1' } }, preventDefault() {} });
  assert.deepEqual(stored.actions, [initial[2], initial[1], initial[0]]);
  assert.equal(stored.actions[1].done, true);
  assert.equal(stored.actions[1].cite, 3);
  assert.equal(writes, 2);
  transfer.values['application/x-meeting-action'] = JSON.stringify({ id: 'other', index: 0, userId: 'editor', epoch: 0 });
  await context.dropMeetingAction({ dataTransfer: transfer, currentTarget: { dataset: { actionIndex: '1' } }, preventDefault() {} });
  assert.equal(writes, 2, 'a drop from another meeting is ignored');
  context.current = { ...stored, perm: 'view' };
  context.render(context.current);
  assert.equal(dom.window.document.querySelector('.todo-order'), null);
  assert.ok([...dom.window.document.querySelectorAll('.meeting-todos input')].every(el => el.disabled));
  assert.equal(dom.window.document.querySelector('[aria-label="待辦分類"]').disabled, false);
  await context.moveMeetingAction(0, 1);
  assert.equal(writes, 2, 'readonly priority changes never issue requests');
});

test('failed meeting todo saves retain the original order and release the controls', async () => {
  const messages = [], meeting = meetingFixture({ actions: [{ text: 'A', owner: 'Alex' }, { text: 'B', owner: 'Bea' }] });
  const { dom, context } = fullUiContext(async () => apiResponse({ error: '權限已撤銷' }, 403));
  dom.window.alert = message => messages.push(message);
  context.me = { id: 'editor', role: 'member' };
  context.current = meeting;
  context.render(meeting);
  await context.moveMeetingAction(0, 1);
  assert.deepEqual(Array.from(context.current.actions, a => a.text), ['A', 'B']);
  assert.match(messages[0], /待辦排序未儲存.*權限已撤銷/);
  assert.equal(dom.window.document.querySelector('[aria-label="下移待辦 1"]').disabled, false);
});

test('meeting tabs expose selected panels and support arrow-key navigation', () => {
  const { dom, context } = fullUiContext();
  context.me = { id: 'editor', role: 'member' };
  context.current = meetingFixture({ sections: [{ id: 'a', title: '合成音檔', originalName: 'test.mp3', transcribed: true }] });
  context.tab = 'summary';
  context.render(context.current);
  const list = dom.window.document.querySelector('[role="tablist"]');
  context.meetingTabKey({ key: 'ArrowRight', target: dom.window.document.querySelector('#meeting-tab-summary'), currentTarget: list, preventDefault() {} });
  assert.equal(dom.window.document.querySelector('[role="tab"][aria-selected="true"]').textContent, '我的筆記');
  assert.equal(dom.window.document.activeElement.id, 'meeting-tab-notes');
  assert.equal(dom.window.document.querySelector('[role="tabpanel"]').getAttribute('aria-labelledby'), 'meeting-tab-notes');
  assert.equal(dom.window.document.querySelectorAll('[role="tab"][tabindex="0"]').length, 1);
});

test('pending todo order saves do not overwrite a different meeting or keep its controls locked', async () => {
  let release, writes = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const { dom, context, run } = fullUiContext(async (_path, options = {}) => {
    assert.equal(options.method, 'PATCH');
    writes++;
    return pending;
  });
  const actions = [{ text: '先確認', owner: '甲組' }, { text: '再試行', owner: '乙組' }];
  const first = meetingFixture({ actions }), second = meetingFixture({ id: '22222222-2222-4222-8222-222222222222', actions });
  context.me = { id: 'editor', role: 'member' };
  context.current = first;
  context.render(first);
  run("pendingNotes.set(current.id, '尚未儲存的筆記')");
  const saving = context.moveMeetingAction(0, 1);
  await flushUi();
  context.current = second;
  context.render(second);
  assert.equal(dom.window.document.querySelector('[aria-label="下移待辦 1"]').disabled, true);
  await context.moveMeetingAction(0, 1);
  assert.equal(writes, 1);
  release(apiResponse({ ...first, actions: [actions[1], actions[0]] }));
  await saving;
  assert.equal(context.current.id, second.id);
  assert.equal(dom.window.document.querySelector('[aria-label="下移待辦 1"]').disabled, false);
  assert.equal(run('pendingNotes.get("11111111-1111-4111-8111-111111111111")'), '尚未儲存的筆記');
});

test('recovery-required summaries confirm once, send a fresh key and never retranscribe', async () => {
  const calls = [], confirms = [];
  const fetcher = async (path, opts = {}) => {
    calls.push([path, opts]);
    if (path.endsWith('/summarize')) return apiResponse({}, 202);
    if (path === '/api/meetings') return apiResponse([]);
    return apiResponse(meetingFixture({ status: 'recovery_required', recovery: { message: '供應商已回應但本機未保存' }, sections: [{ id: 'a', transcribed: true }] }));
  };
  const { context, run, set } = fullUiContext(fetcher, () => Promise.resolve(), () => { confirms.push(1); return true; });
  set({ me: { id: 'u1' }, current: meetingFixture({ id: 'm1', status: 'recovery_required', recovery: { message: '供應商已回應但本機未保存' }, sections: [{ id: 'a', transcribed: true }] }) });
  await run('resummarize(true)');
  const [path, opts] = calls.find(([p]) => p.includes('/summarize'));
  const body = JSON.parse(opts.body);
  assert.equal(confirms.length, 1, 'recovery requires one explicit confirm');
  assert.equal(body.confirmRecovery, true);
  assert.equal(body.retranscribe, false, 'recovery never retranscribes even when the button asked for it');
  assert.equal(typeof opts.headers['Idempotency-Key'], 'string', 'fresh idempotency key per retry');
  assert.ok(opts.headers['Idempotency-Key'].length > 0);
});

test('normal summaries send an idempotency key without recovery confirmation', async () => {
  const calls = [];
  const fetcher = async (path, opts = {}) => {
    calls.push([path, opts]);
    if (path.endsWith('/summarize')) return apiResponse({}, 202);
    if (path === '/api/meetings') return apiResponse([]);
    return apiResponse(meetingFixture({ status: 'done', sections: [{ id: 'a', transcribed: true }] }));
  };
  const { context, run, set } = fullUiContext(fetcher, () => Promise.resolve(), () => { throw new Error('confirm must not run'); });
  set({ me: { id: 'u1' }, current: meetingFixture({ id: 'm1', status: 'done', sections: [{ id: 'a', transcribed: true }] }) });
  await run('resummarize()');
  const [path, opts] = calls.find(([p]) => p.includes('/summarize'));
  const body = JSON.parse(opts.body);
  assert.equal(typeof opts.headers['Idempotency-Key'], 'string');
  assert.ok(opts.headers['Idempotency-Key'].length > 0);
  assert.equal(body.confirmRecovery, undefined);
});

test('owner target decisions send the expected run and corrections clear the draft', async () => {
  const posts = [];
  const targetMeeting = () => meetingFixture({ id: 'm1', perm: 'owner', status: 'done',
    sections: [{ id: 's1', title: 'A', originalName: 'a.wav', transcribed: true }],
    segments: [{ start: 0, end: 5, speaker: 0, sectionId: 's1', text: '原始文字' }],
    audioVerification: { status: 'needs_review', runId: 'run-1', targets: [
      { index: 0, sectionId: 's1', start: 0, end: 5, status: 'needs_review', mismatches: [], evidence: { primary: '原始文字', displayText: '原始文字', secondary: '二次辨識' } }] },
    audioReview: { decisions: {}, targets: {}, sections: {} } });
  const fetcher = async (path, opts = {}) => {
    if (opts.method === 'PUT' && path.includes('/audio-review/targets/')) { posts.push([path, JSON.parse(opts.body)]); return apiResponse(targetMeeting(), 200); }
    return apiResponse(targetMeeting());
  };
  const { run, set } = fullUiContext(fetcher);
  set({ me: { id: 'u1' }, current: targetMeeting() });
  await run("reviewTarget(0, 'corrected', '修訂後文字')");
  const [path, body] = posts[0];
  assert.ok(path.endsWith('/audio-review/targets/0'));
  assert.equal(body.decision, 'corrected');
  assert.equal(body.text, '修訂後文字');
  assert.equal(body.expectedRunId, 'run-1');
});

test('owner section approval sends expectedRunId and revoke is explicit', async () => {
  const posts = [];
  const m = () => meetingFixture({ id: 'm1', perm: 'owner', status: 'done',
    sections: [{ id: 's1', title: 'A', originalName: 'a.wav', transcribed: true }],
    audioVerification: { runId: 'run-1', status: 'agreement', targets: [] } });
  const fetcher = async (path, opts = {}) => {
    if (opts.method === 'PUT' && path.includes('/audio-review/sections/')) { posts.push([path, JSON.parse(opts.body)]); return apiResponse(m(), 200); }
    return apiResponse(m());
  };
  const { run, set } = fullUiContext(fetcher);
  set({ me: { id: 'u1' }, current: m() });
  await run("reviewSection('s1')");
  assert.deepEqual(posts[0][1], { expectedRunId: 'run-1' });
  await run("reviewSection('s1', true)");
  assert.deepEqual(posts[1][1], { revoke: true });
});

test('audioReviewRequired labels the decision section as pending human confirmation', () => {
  const context = markdownContext();
  vm.runInContext(script.slice(script.indexOf('function renderSummary('), script.indexOf('const REVIEW_QUESTION_MARKER')), context);
  const html = context.renderSummary({ summary: '## 摘要\nx\n\n## 決策\n保留錄音\n\n## 待辦事項\n無', actions: [], audioReviewRequired: true });
  const box = context.document.createElement('div');
  box.innerHTML = html;
  const heading = [...box.querySelectorAll('h2, h3')].find(h => h.textContent.includes('決策'));
  assert.ok(heading.textContent.includes('待人工確認'));
  const clear = context.renderSummary({ summary: '## 決策\n保留錄音', actions: [], audioReviewRequired: false });
  assert.ok(!clear.includes('待人工確認'));
});

test('meeting scope accepts start, end, preset and custom pauses and keeps instructions across tabs', async () => {
  const m = meetingFixture({ status: 'done', sections: [{ id: 'a', title: 'Audio', transcribed: true }],
    segments: [{ sectionId: 'a', speaker: 0, start: 1, end: 2, text: 'First' }, { sectionId: 'a', speaker: 1, start: 20, end: 30, text: 'Second' }] });
  const { context, set, run } = fullUiContext(async (path, opts = {}) => {
    if (path === '/api/meetings') return apiResponse([]);
    if (opts.method === 'PATCH') m.scope = JSON.parse(opts.body).scope;
    if (path.endsWith('/summarize')) m.instructions = JSON.parse(opts.body).instructions;
    return apiResponse(m);
  });
  set({ current: m, me: { id: 'user' }, tab: 'summary' });
  run('render(current)');
  const $ = selector => context.document.querySelector(selector);
  assert.equal($('textarea.glossary').rows, 3);
  $('#instr').value = 'Only deadlines';
  run($('#instr').getAttribute('oninput').replace('this.value', `document.querySelector('#instr').value`));
  run("setTab('notes')");
  $('[name=speaker]').checked = true;
  $('[name=start]').value = '00:20';
  $('[name=end]').value = '01:10:00';
  $('fieldset').insertAdjacentHTML('beforeend', run('breakRow()'));
  $('[name=pause]').value = '30:00';
  for (const n of [5, 10, 15]) {
    run(`resumeAfter(document.querySelector('.pause-row button'), ${n})`);
    assert.equal($('[name=resume]').value, `${30 + n}:00`);
  }
  $('[name=resume]').value = '42:15';
  await run(`saveScope(document.querySelector('.scope form'))`);
  assert.deepEqual(m.scope, { speakers: [0], ranges: [{ id: 'a', start: 20, end: 4200, breaks: [{ start: 1800, end: 2535 }] }] });
  await run('resummarize()');
  run("setTab('summary')");
  assert.equal($('#instr').value, 'Only deadlines');
  assert.equal($('#instr').closest('details').open, true);
  assert.throws(() => run("scopeTime('00:60')"), /時間/);
  run("current.perm = 'view'; render(current)");
  assert.equal($('.scope'), null);
});

test('summary citations select the original note line or highlight the numbered notes image, never stale sources', () => {
  const { set, run, dom } = fullUiContext();
  const m = meetingFixture({ status: 'done', sections: [{ id: 'a', title: 'Audio', transcribed: true }],
    segments: [{ sectionId: 'a', text: 'spoken', speaker: 0, start: 0, end: 1 }], notes: 'topic\n\nsecond note',
    images: [{ field: 'summary', description: 'unrelated' }, { field: 'notes' }, { field: 'notes', description: 'diagram' }],
    summary: '## 摘要\n- spoken [1]\n- topic [筆記 3]\n- diagram [圖片 2]\n- absent [圖片 1][筆記 2]\n- code `[圖片 2]`' });
  set({ current: m, me: { id: 'u' }, tab: 'summary' });
  run('render(current)');
  const $ = selector => dom.window.document.querySelector(selector);
  const refs = () => [...dom.window.document.querySelectorAll('.summary .cite')];
  assert.deepEqual(refs().map(el => el.textContent), ['[逐字稿 1]', '[筆記 3]', '[圖片 2]']);
  run(refs()[1].getAttribute('onclick').slice(7));
  assert.equal($('#notes').value.slice($('#notes').selectionStart, $('#notes').selectionEnd), 'second note');
  run("setTab('summary')");
  run(refs()[2].getAttribute('onclick').slice(7));
  assert.match($('#notes-image-2.hl').textContent, /diagram/);
  run("current.perm = 'view'; showNoteSource('筆記', 3)");
  assert.match($('.note-source').textContent, /second note/);
  run("current.summaryStale = true; setTab('summary')");
  assert.deepEqual(refs().map(el => el.textContent), ['[逐字稿 1]']);
});

test('inserting shared images recognizes once, preserves failed uploads for retry, and keeps review attachments private', async () => {
  const calls = [];
  let finish;
  const { dom, run, set } = fullUiContext(async (path, opts) => {
    calls.push([path, opts.method]);
    if (path.endsWith('/images')) {
      const { field } = JSON.parse(opts.body);
      return apiResponse({ image: { id: field, field, mime: 'image/png', data: 'abcd' } }, 201);
    }
    return new Promise(resolve => { finish = resolve; });
  });
  const { document } = dom.window;
  const dialog = document.querySelector('#image-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  set({ current: meetingFixture({ status: 'done', summary: 'old', sections: [{ id: 's', transcribed: true }] }), me: { id: 'u' }, tab: 'notes' });
  run(`imageSource = async () => 'data:image/png;base64,abcd'; render(current)`);
  const insert = field => run(`openImageDialog('${field}'); submitMeetingImage({preventDefault() {}, currentTarget: document.querySelector('#image-dialog form')})`);
  await insert('notes');
  assert.equal(calls.length, 2);
  assert.ok(calls[1][0].endsWith('/images?id=notes'));
  assert.equal(document.querySelector('#process-meeting').disabled, true);
  run("setTab('summary'); setTab('notes'); changeMeetingImage('notes', 'POST')");
  assert.equal(calls.length, 2);
  finish(apiResponse({ error: '辨識失敗' }, 502));
  await flushUi();
  assert.match(document.querySelector('#notes-image-1').textContent, /辨識失敗/);
  assert.equal(document.querySelector('#process-meeting').disabled, false);
  const retry = run("changeMeetingImage('notes', 'POST')");
  finish(apiResponse({ image: { id: 'notes', field: 'notes', description: 'Chart text' } }));
  await retry;
  assert.equal(document.querySelector('figcaption').textContent.trim(), 'Chart text');
  assert.equal(run('current.summaryStale'), true);
  run("setTab('summary')");
  await insert('summary');
  assert.ok(calls[4][0].endsWith('/images?id=summary'));
  assert.equal(document.querySelector('#process-meeting').disabled, false);
  set({ current: meetingFixture({ id: 'other' }) });
  finish(apiResponse({ image: { id: 'summary', field: 'summary', description: 'late response' } }));
  await flushUi();
  assert.equal(run('current.images'), undefined);
  await insert('review');
  assert.equal(calls.length, 5);
  assert.equal(run('reviewState(current.id).image'), 'data:image/png;base64,abcd');
});
