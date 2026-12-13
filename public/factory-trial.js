const path = '/api/factory-trial';
const settingNames = { model: '整理模型', prompt: 'Prompt 修訂', assignment: '承接策略', research: '研究', implementer: 'Implementer', judge: 'Judge', eval: 'Eval 規則包' };
const grantNames = { edit: '編輯', execute: '執行', maintain: '維護設定', activate: '啟用與回退', approveImplementation: '核准實作',
  approveAcceptance: '人工驗收', approveLearning: '核准 Prompt 提案', manageAccess: '管理授權' };
const progressNames = { pain: '痛點', beneficiary: '受益人', whyNow: '為何現在', baseline: '基準', expectation: '期待',
  problemEvidence: '問題證據', acceptanceCriteria: '驗收條件', trigger: '下一個觸發', compliance: '合規與依賴' };
const checkNames = { scriptCheck: '對應 Script', evalCheck: '對應 Eval' };
const dispositions = { open: '處理中', deferred: '延期', closed: '結案' };
const actionNames = { intake: '收件整理', progress: '更新需求', queue: '建立嘗試', research: '合成研究', implement: '合成實作', checks: '必要檢查', importCI: '讀回 GitHub CI',
  judge: '獨立 Judge', approveImplementation: '人工核准實作', accept: '人工驗收', saveSettings: '儲存設定草稿', activateSettings: '啟用設定',
  modelStatus: '變更模型狀態', grant: '更新工作區授權', propose: '建立 Prompt 提案', compare: '比較合成基線', approveLearning: '人工核准 Prompt',
  activateLearning: '啟用候選 Prompt', regression: '模擬回歸', rollback: '回退 Prompt', rejected: '拒絕不受支援的操作' };
const views = { intake: '收件與需求', settings: '入口預設', learning: '改進提案', access: '工作區授權', audit: '稽核' };

export async function renderFactory(root, { api, json, esc, dt, tag }, settingsFirst, adoptedItemId) {
  const spaces = await api(path);
  if (!root.isConnected) return;
  root.removeAttribute('aria-busy');
  if (!spaces.length) {
    root.textContent = '目前沒有工作區存取權，請聯絡試作管理員。';
    return;
  }
  let workspace = adoptedItemId && spaces.some(s => s.id === 'personal') ? 'personal' : spaces[0].id;
  let view = settingsFirst ? 'settings' : 'intake';
  let state, settingsKind = 'markdown';
  const open = new Set(adoptedItemId ? [adoptedItemId] : []);
  const $ = selector => root.querySelector(selector);
  const can = grant => state.rights.includes(grant);
  const name = id => state.people.find(p => p.id === id)?.name ?? (id ? '原工作區成員' : '待指派');
  const label = (key, value) => state.models?.[value]?.label ?? ({ self: '收件人自己', unassigned: '待指派', 'core-v1': '基本檢查 v1', 'trace-v1': '加強引用檢查 v1' }[value] ?? value);
  const opts = (options, selected) => Object.entries(options).map(([key, value]) =>
    `<option value="${esc(key)}"${key === selected ? ' selected' : ''}>${esc(value)}</option>`).join('');
  const formData = form => Object.fromEntries(new FormData(form));
  const post = (action, body) => api(`${path}/${workspace}`, json('POST', { action, ...body }));
  const deflist = entries => `<dl>${entries.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v || '—')}</dd>`).join('')}</dl>`;
  const actionButton = (action, payload, text = actionNames[action], type = '') =>
    `<button type="button" data-action="${action}" data-body="${esc(JSON.stringify(payload))}"${type ? ` class="${type}"` : ''}>${esc(text)}</button>`;
  const checkTag = outcome => tag(outcome === 'pass' ? ['通過', 'green'] : ['失敗', 'red']);
  const checkResults = checks => checks?.length ? `<ul>${checks.map(c => `<li>${esc(c.name)}${c.id ? `（${esc(c.kind)} · ${esc(c.id)}）` : ''} ${checkTag(c.outcome)}${c.observed ? ` ${esc(c.observed)}` : ''}</li>`).join('')}</ul>` : '';
  const detail = (id, title, body) => `<details data-key="${esc(id)}"${open.has(id) ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
  const input = (key, title, value = '', required = false) => `<label>${title}<input name="${key}" value="${esc(value)}" maxlength="240"${required ? ' required' : ''}></label>`;
  const sourceLabel = kind => kind === 'workspace' ? '工作區預設' : state.sources[kind];
  const configLine = config => deflist([['設定版本', config.revision], ...Object.entries(settingNames).map(([key, title]) =>
    [title, config.routes[key] ? `${config.routes[key].model}（${config.routes[key].profile}）` : label(key, config[key])])]);

  function settingsFields(values, override = false) {
    return Object.entries(state.options).map(([key, choices]) => `<label>${settingNames[key]}<select name="${key}">${opts({
      ...(override && { '': '使用入口預設' }), ...Object.fromEntries(choices.map(choice => [choice, label(key, choice)])),
    }, values[key] ?? '')}</select></label>`).join('');
  }

  function intake() {
    const form = can('edit') ? `<section><h2 class="h2">新增工作項目</h2>
      <form data-form="intake">
        <div class="factory-grid"><label>來源類型<select name="kind">${opts(state.sources, 'markdown')}</select></label>
        ${input('locator', '來源定位', '', true)}${input('title', '工作項目標題', '', true)}</div>
        <label>來源文字<textarea name="text" rows="4" maxlength="12000" required placeholder="貼上合成文字、字幕或摘要"></textarea></label>
        <label>獨立需求，每行一項<textarea name="requirements" rows="2" maxlength="1928" placeholder="留空時建立兩項固定的合成草稿"></textarea></label>
        <details><summary>進階單筆覆寫</summary><div class="factory-grid" data-overrides>${settingsFields({}, true)}</div></details>
        <p class="muted" data-preview aria-live="polite"></p>
        <details><summary>查看完整生效設定</summary><div data-effective></div></details>
        <div class="row"><button type="button" data-preview-button>重新預覽</button><button type="submit" value="save">只儲存</button>
        <button type="submit" value="organize" class="primary">儲存並整理</button></div>
      </form></section>` : '';
    const items = state.items.slice().reverse().map(item => item.privateOwnerId ? adoptedItem(item) : detail(item.id,
      `<strong>${esc(item.title)}</strong> ${tag([state.sources[item.source.kind], 'gray'])} <span class="muted">${item.requirements.length} 項需求</span>`,
      `<p class="muted">來源 v${item.source.version}　${esc(item.source.locator)}　${esc(dt(item.at))}</p>
      ${item.blocked && item.requirements.every(r => r.status === '待釐清' && !r.attempts?.length) ? `<p class="err">${esc(item.blocked)}</p>` : ''}
      ${detail(`source-${item.id}`, '查看原始文字', `<blockquote>${esc(item.source.text)}</blockquote>`)}
      ${item.preview ? detail(`preview-${item.id}`, '收件時設定', configLine(item.preview)) : ''}
      ${item.requirements.map(r => requirement(item, r)).join('')}`)).join('');
    return `${form}<section><h2 class="h2">工作項目</h2>${items || '<p class="muted">目前沒有收件。</p>'}</section>`;
  }

  function adoptedItem(item) {
    const { source, requirements: [r] } = item;
    const { description, plan } = r;
    const a = r.attempts.at(-1);
    return detail(item.id, `<strong>${esc(item.title)}</strong> ${tag([r.status ?? '私人草稿', r.status === '已驗收' ? 'green' : 'gray'])}`,
      `<p>${esc(description)}</p>
      ${deflist([['已確認專案', plan.project], ['專案確認時間', dt(plan.confirmedAt)], ['採納時間', dt(item.at)]])}
      <h3>實作規劃草稿</h3><ol>${plan.steps.map(step => `<li>${esc(step)}</li>`).join('')}</ol>
      <h3>驗收條件草稿</h3><ol>${plan.acceptanceCriteria.map(({ given, when, then }) =>
        `<li>${deflist([['前提', given], ['操作', when], ['預期結果', then]])}</li>`).join('')}</ol>
      <p><a href="#${esc(source.meetingId)}:review">查看來源會議檢討</a></p>
      ${detail(`source-${item.id}`, '採納時的引用與版本', deflist([['需求引用行', source.requirementLines.join('、')],
        ['規劃引用行', source.planLines.join('、')], ['需求 ID', source.requirementId], ['規劃回合 ID', source.planId],
        ['會議脈絡雜湊', source.contextHash], ['逐字稿雜湊', source.transcriptHash]]))}
      <h3>CI 與人工驗收</h3>${adoptedCI(r, a)}`);
  }

  function importCIForm(binding, a, privateItem = false) {
    return `<form class="row" data-form="importCI" data-body="${esc(JSON.stringify({ ...binding, previousSha: a.candidate?.sha ?? null }))}">
      ${privateItem ? '<p class="muted">測試庫只使用合成候選。請勿放入會議內容、採納規劃或人工驗收紀錄。</p>' : ''}
      <p>在測試庫的 <code>candidate.json</code> 將 <code>factoryAttemptId</code> 設為 <code>${esc(a.id)}</code>，核准後推送候選並等待 GitHub 執行完畢。</p>
      ${input('sha', '候選 Git commit SHA', '', true)}${input('runId', 'GitHub Actions run ID', '', true)}<button type="submit">讀回 GitHub CI</button></form>`;
  }

  function adoptedCI(r, a) {
    const binding = a && { requirementId: r.id, attemptId: a.id, revision: a.revision };
    const current = stage => a?.receipts.findLast(e => e.stage === stage && e.sha === a.candidate?.sha);
    const check = current('checks');
    const accepted = current('accept');
    const enabled = state.privateCI && can('execute');
    const ready = enabled && !r.attemptBlocked;
    return `<p class="muted">${esc(r.reason || (a ? '' : '未入列。'))}${state.privateCI ? '' : '請設定 GitHub CI 唯讀憑證。'}</p>
      ${check ? `<p>候選 <code>${esc(check.sha)}</code></p>${ciLink(check.github)}${checkResults(check.checks)}` : ''}
      ${enabled && (!a || r.attemptBlocked) ? actionButton('queue', { requirementId: r.id, attemptId: a?.id ?? null, version: state.version, mode: 'current' }, a ? '重新建立 CI 嘗試' : '建立 CI 嘗試') : ''}
      ${ready && a && !a.implementationApproval && can('approveImplementation') ? actionButton('approveImplementation', binding, '人工核准採納規劃') : ''}
      ${ready && a?.implementationApproval && (!check || check.outcome === 'fail') ? importCIForm(binding, a, true) : ''}
      ${ready && check?.outcome === 'pass' && !accepted && can('approveAcceptance') ? `<form data-form="accept" data-body="${esc(JSON.stringify({ ...binding, sha: a.candidate.sha }))}">
        <label>人工驗收紀錄<textarea name="acceptanceNote" rows="3" maxlength="1500" required placeholder="逐項記錄採納條件的實際驗收結果"></textarea></label>
        <button type="submit">確認人工驗收</button></form>` : ''}
      ${a ? detail(`history-${r.id}`, `CI 嘗試與回執（${r.attempts.length} 次）`, r.attempts.slice().reverse().map(attempt =>
        detail(attempt.id, `設定 ${esc(attempt.revision)}　${esc(dt(attempt.at))}`, renderReceipts(attempt.receipts))).join('')) : ''}`;
  }

  function requirement(item, r) {
    const a = r.attempts?.at(-1);
    const binding = a && { requirementId: r.id, attemptId: a.id, revision: a.revision };
    const head = binding && { ...binding, sha: a.candidate?.sha };
    const receipt = stage => a?.receipts.findLast(e => e.stage === stage && e.sha === a.candidate?.sha);
    const check = receipt('checks');
    const github = can('execute') && a?.githubCI && a.implementationApproval && !r.attemptBlocked && (!a.candidate || check?.outcome === 'fail');
    const operation = r.disposition === 'open' ? `<div class="row">
      ${can('execute') && a && !a.receipts.length ? actionButton('research', binding, '合成整理與研究', 'primary') : ''}
      ${can('approveImplementation') && r.status === '待核准' && !a?.implementationApproval
        ? actionButton('approveImplementation', { ...binding, problemEvidence: r.problemEvidence, acceptanceCriteria: r.acceptanceCriteria, scriptCheck: r.scriptCheck, evalCheck: r.evalCheck }) : ''}
      ${can('execute') && a?.implementationApproval && !a.githubCI && (!a.candidate || check?.outcome === 'fail')
        ? actionButton('implement', head, a.candidate ? '修正並產生新候選' : '模擬實作', 'primary') : ''}
      ${can('execute') && a?.candidate && !a.githubCI && !check ? actionButton('checks', head, '補跑必要檢查', 'primary') : ''}
      ${can('approveAcceptance') && a?.candidate && !receipt('accept') && (!a.githubCI || (check?.outcome === 'pass' && receipt('judge')?.outcome === 'pass')) ? actionButton('accept', head) : ''}
      ${can('edit') && !r.attemptBlocked && !a?.githubCI && a?.receipts.some(e => e.stage === 'checks' && e.outcome === 'fail') && receipt('accept') ? actionButton('propose', { requirementId: r.id, target: 'prompt' }) : ''}
      </div>${github ? importCIForm(binding, a) : ''}
      ${can('execute') && a?.candidate && !receipt('judge') && (!a.githubCI || check?.outcome === 'pass') ? `<form class="row" data-form="judge" data-body="${esc(JSON.stringify(head))}">
      <label>Judge 模型<select name="judge">${opts(Object.fromEntries(state.options.judge.map(v => [v, label('judge', v)])), a.settings.judge)}</select></label>
      <button type="submit">執行獨立 Judge</button></form>` : ''}
      ${can('execute') ? `<div class="row">${a ? actionButton('queue', { requirementId: r.id, attemptId: a.id, version: state.version, mode: 'original' }, '依原設定重跑') : ''}
        ${actionButton('queue', { requirementId: r.id, attemptId: a?.id ?? null, version: state.version, mode: 'current' }, '以目前設定建立新嘗試')}</div>` : ''}` : '';
    // The current candidate and the latest report are shown before opening the receipt history.
    const summary = deflist([['人工承接人', name(r.assigneeId)], ...Object.entries(progressNames).map(([k, v]) => [v, r[k]]),
      ...Object.entries(checkNames).map(([key, title]) => [title, r[key] || '未加選']),
      ...(a ? [['執行代理', `${a.routes.research.label} 研究／${a.routes.implementer.label} 實作／${(receipt('judge')?.route ?? a.routes.judge).label} Judge`],
        ['設定版本', a.revision], ['候選 SHA', a.candidate?.sha], ['最近 Eval', check ? `${check.outcome === 'pass' ? '通過' : '失敗'}。${check.message}` : '待執行']] : [])]);
    const changes = r.changes?.length ? detail(`changes-${r.id}`, `需求變更紀錄（${r.changes.length}）`,
      `<ul>${r.changes.map(c => `<li>${esc(dt(c.at))}　${esc(name(c.by))}　${esc(dispositions[c.disposition])}　${esc(c.reason)}</li>`).join('')}</ul>`) : '';
    const history = a ? detail(`history-${r.id}`, `嘗試與回執（${r.attempts.length} 次）`, r.attempts.slice().reverse().map((attempt, i) =>
      detail(attempt.id, `第 ${r.attempts.length - i} 次　${esc(attempt.revision)}　${esc(dt(attempt.at))}`,
        `${configLine({ ...attempt.settings, routes: attempt.routes, revision: attempt.revision })}${renderReceipts(attempt.receipts)}`)).join(''))
      : r.history ? renderReceipts(r.history) : '';
    const denials = state.audit?.filter(e => e.requirementId === r.id && e.outcome === 'blocked') ?? [];
    const blocked = denials.length ? detail(`blocked-${r.id}`, `阻擋紀錄（${denials.length} 筆）`,
      `<ul>${denials.map(e => `<li>${esc(dt(e.at))}　${esc(name(e.by))}　${esc(actionNames[e.action])}。${esc(e.reason)}</li>`).join('')}</ul>`) : '';
    const people = Object.fromEntries(state.people.filter(p => p.assignable).map(p => [p.id, p.name]));
    if (r.assigneeId && !Object.hasOwn(people, r.assigneeId)) people[r.assigneeId] = '原承接人（已失去編輯權）';
    const edit = can('edit') ? detail(`edit-${r.id}`, '編輯需求與承接人', `<form data-form="progress" data-id="${esc(r.id)}">
      <div class="factory-grid"><label>承接人<select name="assigneeId">${opts({ '': '待指派', ...people }, r.assigneeId ?? '')}</select></label>
      <label>處理狀態<select name="disposition">${opts(dispositions, r.disposition)}</select></label>
      ${Object.entries(progressNames).map(([k, v]) => input(k, v, r[k])).join('')}${input('reason', '變更原因', '', true)}</div>
      <p class="muted">問題證據請寫明原始片段如何支持這項問題。驗收條件請寫可觀測的結果。立案與實作核准需要這兩項。</p>
      <div class="factory-grid">${Object.entries(checkNames).map(([key, title]) => `<label>${title}<select name="${key}">${opts({ '': '未加選', ...state.conditionChecks[key] }, r[key] ?? '')}</select></label>`).join('')}</div>
      <p class="muted">${a?.githubCI ? '此嘗試使用個人測試庫的固定 GitHub Script 與 Eval。請保留本機加選欄為未加選，通過後仍需人工驗收。' : '候選建立後自動執行入口必要檢查與加選檢查，通過後仍需人工驗收。'}</p>
      <div class="row"><button type="submit">儲存需求</button></div></form>`) : '';
    return detail(r.id, `${esc(r.title)} ${tag([r.status, r.status === '阻擋' ? 'red' : r.status === '已驗收' ? 'green' : 'gray'])}`,
      `${r.reason ? `<p class="${r.status === '阻擋' ? 'err' : 'muted'}">${esc(r.reason)}</p>` : ''}${summary}${ciLink(check?.github)}${checkResults(check?.checks)}${operation}${history}${blocked}${edit}${changes}`);
  }

  const ciLink = ci => ci ? `<p><a href="${esc(ci.url)}" target="_blank" rel="noopener noreferrer">GitHub Actions run ${esc(ci.runId)}（第 ${esc(ci.runAttempt)} 次）</a></p>` : '';

  function renderReceipts(receipts) {
    return receipts.length ? `<ol>${receipts.map(r => `<li>${esc(actionNames[r.stage])} ${checkTag(r.outcome)} <span class="muted">${r.github ? 'GitHub CI 回執' : r.simulated === false ? '人工紀錄' : '合成回執'}</span> ${esc(r.message)}
      ${r.route ? `<div class="muted">${esc(r.route.model)}（${esc(r.route.family)}／${esc(r.route.profile)}）</div>` : ''}
      ${r.sha ? `<div class="muted">候選 ${esc(r.sha)}</div>` : ''}
      ${r.basis ? deflist([['核准來源', r.basis.locator], ['核准時的問題證據', r.basis.problemEvidence], ['核准時的驗收條件', r.basis.acceptanceCriteria],
        ...Object.entries(checkNames).map(([key, title]) => [title, r.basis[key] || '未加選'])]) : ''}
      ${ciLink(r.github)}${checkResults(r.checks)}
      <div class="muted">${esc(dt(r.at))}${r.id ? `　回執 ID ${esc(r.id)}` : ''}</div></li>`).join('')}</ol>` : '<p class="muted">等待合成執行。</p>';
  }

  function settings() {
    const effective = state.defaults[settingsKind];
    const drafts = state.revisions.filter(r => r.by && !r.activatedAt && !r.published && r.kind === settingsKind);
    return `<section><h2 class="h2">入口預設</h2>
      <label>設定適用來源<select data-kind>${opts({ workspace: '工作區預設', ...state.sources }, settingsKind)}</select></label>
      ${effective.blocked ? `<p class="err">${esc(effective.blocked)}</p>` : ''}${configLine(effective)}
      ${can('maintain') ? `<form data-form="settings"><div class="factory-grid">${settingsFields(effective)}</div>
        <div class="row"><button type="submit" class="primary">檢查並儲存設定草稿</button></div></form>` : ''}
      ${drafts.length ? '<h3>可啟用草稿</h3>' : ''}${drafts.map(r => detail(`draft-${r.id}`, `草稿 ${esc(r.id)}`,
        `${deflist(Object.entries(r.settings).map(([k, v]) => [settingNames[k], label(k, v)]))}${can('activate') ? actionButton('activateSettings', { draftId: r.id, version: state.version }) : ''}`)).join('')}
      ${can('maintain') ? `<details><summary>合成模型可用狀態</summary><ul>${Object.entries(state.models).filter(([k]) => k !== 'external').map(([key, m]) => {
        const enabled = state.policies[key].enabled;
        return `<li>${esc(m.label)}　${enabled ? '可用' : '停用'}　${actionButton('modelStatus', { model: key, enabled: !enabled, version: state.version }, enabled ? '停用' : '啟用')}</li>`;
      }).join('')}</ul></details>` : ''}</section>`;
  }

  function access() {
    return `<section><h2 class="h2">工作區授權</h2>${state.accounts.map(account => detail(`account-${account.id}`,
      `${esc(account.name)} ${tag([account.access ? '可檢視' : '未授權', 'gray'])}`, `<form data-form="grant" data-id="${esc(account.id)}">
        <label class="factory-check"><input type="checkbox" name="access"${account.access ? ' checked' : ''}> 可檢視此工作區</label>
        ${account.role === 'readonly' ? '<p class="muted">唯讀帳號僅可檢視。</p>' : `<div class="factory-grid">${Object.entries(grantNames).filter(([grant]) => can(grant)).map(([grant, title]) =>
          `<label class="factory-check"><input type="checkbox" name="rights" value="${grant}"${account.rights.includes(grant) ? ' checked' : ''}> ${title}</label>`).join('')}</div>`}
        <div class="row"><button type="submit">更新授權</button></div></form>`)).join('') || '<p class="muted">註冊其他合成帳號後即可授權。</p>'}</section>`;
  }

  function learning() {
    return `<section><h2 class="h2">改進提案</h2>${state.proposals.map(p => {
      const payload = { proposalId: p.id }, version = { ...payload, version: state.version };
      const req = state.items.flatMap(item => item.requirements).find(r => r.id === p.requirementId);
      const comparison = p.comparison;
      return detail(p.id, `${esc(req?.title)}　${tag([p.rollback ? '已回退' : p.regression ? '回歸失敗' : p.revision ? '已啟用' : p.approval ? '已核准' : '待核准', p.regression && !p.rollback ? 'red' : 'gray'])}`,
        `${deflist([['來源入口', sourceLabel(p.kind)], ['負責人', name(p.owner)], ['理由', p.reason], ['預期效益', p.benefit], ['合成執行成本', `${p.cost} 元`],
          ['基線設定版本', p.base], ['候選 Prompt', p.settings.prompt], ['檢查回執 ID', p.evidence.join('、')]])}
        ${comparison ? `${checkTag(comparison.outcome)} 合成比較：${esc(comparison.fixture)}<p>基線通過 ${comparison.baseline.passed} 筆、漏判 ${comparison.baseline.missed} 筆。候選通過 ${comparison.candidate.passed} 筆、漏判 ${comparison.candidate.missed} 筆。越界 ${comparison.boundaryViolations} 次。</p>` : ''}
        ${p.approval ? `<p>人工核准　${esc(name(p.approval.by))}　${esc(dt(p.approval.at))}</p>` : ''}
        ${p.revision ? `<p>啟用版本 ${esc(p.revision)}　${esc(name(p.activation.by))}　${esc(dt(p.activation.at))}</p>` : ''}
        ${p.regression ? `<p>${checkTag(p.regression.outcome)} ${esc(p.regression.fixture)}</p>` : ''}
        ${p.rollback ? `<p>已回退至設定 ${esc(p.rollback.revision)}。${esc(p.rollback.reason)}</p>` : ''}
        <div class="row">${can('execute') && !comparison ? actionButton('compare', payload) : ''}
        ${can('approveLearning') && comparison && !p.approval ? actionButton('approveLearning', payload) : ''}
        ${can('activate') && p.approval && !p.revision ? actionButton('activateLearning', version) : ''}
        ${can('execute') && p.revision && !p.regression ? actionButton('regression', payload) : ''}</div>
        ${can('activate') && p.regression && !p.rollback ? `<form class="row" data-form="rollback" data-id="${esc(p.id)}">${input('reason', '回退原因', '', true)}<button type="submit">回退 Prompt</button></form>` : ''}`);
    }).join('') || '<p class="muted">在需求頁完成必要檢查的失敗、修正與人工驗收後，即可建立提案。</p>'}</section>`;
  }

  function audit() {
    return `<section><h2 class="h2">稽核紀錄</h2>${state.audit.length ? `<ol>${state.audit.slice().reverse().map(e => `<li>${esc(dt(e.at))}　${esc(name(e.by))}　${esc(actionNames[e.action])}
      ${e.outcome === 'blocked' ? `<span class="err">阻擋。${esc(e.reason)}</span>` : '已記錄'}</li>`).join('')}</ol>` : '<p class="muted">目前沒有稽核紀錄。</p>'}</section>`;
  }

  function announce(message, error = false) {
    const status = $('[data-status]');
    if (!status) return;
    status.className = error ? 'err' : 'muted';
    status.textContent = message;
  }

  function previewRequest(form) {
    const { kind } = formData(form);
    const override = Object.fromEntries([...form.querySelectorAll('[data-overrides] select')].filter(el => el.value).map(el => [el.name, el.value]));
    return { kind, override };
  }

  let previewSequence = 0;
  async function preview(form) {
    const request = previewRequest(form);
    const sequence = ++previewSequence;
    delete form.dataset.version;
    const status = form.querySelector('[data-preview]');
    status.textContent = '正在確認生效設定…';
    const current = () => form.isConnected && sequence === previewSequence;
    try {
      const result = await post('preview', request);
      if (!current()) return;
      form.dataset.version = result.version;
      status.className = result.blocked ? 'err' : 'muted';
      status.textContent = result.blocked ? `${result.blocked}。可儲存純文字草稿。`
        : `生效設定 ${result.effective.revision}　${result.effective.routes.model.label}　${result.effective.prompt}`;
      form.querySelector('[data-effective]').innerHTML = configLine(result.effective);
    } catch (e) {
      if (current()) { status.className = 'err'; status.textContent = e.message; }
    }
  }

  async function load(message = '', selected = workspace) {
    const next = await api(`${path}/${selected}`);
    if (!root.isConnected) return;
    if (selected !== workspace) open.clear();
    workspace = selected;
    state = next;
    const tabs = { intake, ...(state.defaults && { settings, learning, audit }), ...(state.accounts && { access }) };
    if (!tabs[view]) view = 'intake';
    root.innerHTML = `<p class="muted">使用合成資料與本機替身演練。</p>
      <label>工作區<select data-workspace>${opts(Object.fromEntries(spaces.map(s => [s.id, s.label])), workspace)}</select></label>
      <nav class="tabs" aria-label="試作頁面">${Object.keys(tabs).map(v => `<button type="button" class="tab${v === view ? ' on' : ''}" data-view="${v}" aria-current="${v === view ? 'page' : 'false'}">${views[v]}</button>`).join('')}</nav>
      <p data-status role="status" class="muted" tabindex="-1">${esc(message)}</p>${tabs[view]()}`;
    const form = $('[data-form="intake"]');
    if (form) preview(form);
  }

  let pending = false;
  async function run(task, control, description, selected = workspace) {
    if (pending) return;
    pending = true;
    control.disabled = true;
    try {
      const result = await task();
      if (!root.isConnected) return;
      if (result?.requirements) { open.add(result.id); open.add(result.requirements[0].id); }
      await load(result?.blocked ?? description, selected);
      $('[data-status]')?.focus({ preventScroll: true });
    } catch (e) {
      if (control.hasAttribute('data-workspace')) control.value = workspace;
      announce(e.message, true);
      $('[data-status]')?.focus();
    } finally {
      pending = false;
      control.disabled = false;
    }
  }

  root.addEventListener('toggle', e => {
    const key = e.target.dataset?.key;
    if (key) { if (e.target.open) open.add(key); else open.delete(key); }
  }, true);
  root.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b || pending) return;
    if (b.dataset.view) { view = b.dataset.view; run(() => undefined, b, ''); }
    if (b.hasAttribute('data-preview-button')) preview(b.form);
    if (b.dataset.action) run(() => post(b.dataset.action, JSON.parse(b.dataset.body)), b, `${actionNames[b.dataset.action]}已記錄。`);
  });
  root.addEventListener('change', e => {
    const el = e.target;
    if (pending) return;
    if (el.hasAttribute('data-workspace')) run(() => undefined, el, '', el.value);
    if (el.hasAttribute('data-kind')) { settingsKind = el.value; run(() => undefined, el, ''); }
    if (el.name === 'kind' || el.closest('[data-overrides]')) preview(el.form);
  });
  root.addEventListener('submit', e => {
    const form = e.target, data = formData(form), id = form.dataset.id;
    e.preventDefault();
    if (!e.submitter || pending) return;
    const submit = (action, body, message = `${actionNames[action]}已記錄。`) => run(() => post(action, body), e.submitter, message);
    switch (form.dataset.form) {
      case 'intake': {
        if (!form.dataset.version) { announce('請先完成生效設定預覽。', true); return; }
        const { title, text, locator, requirements } = data;
        submit('intake', { ...previewRequest(form), title, text, locator, requirements: requirements.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
          version: Number(form.dataset.version), organize: e.submitter.value === 'organize' }, '已儲存工作項目。');
        return;
      }
      case 'settings': submit('saveSettings', { kind: settingsKind, settings: data, version: state.version }); return;
      case 'grant': {
        const access = data.access === 'on';
        submit('grant', { userId: id, access, rights: access ? new FormData(form).getAll('rights') : [] });
        return;
      }
      case 'progress': submit('progress', { ...data, assigneeId: data.assigneeId || null, requirementId: id }); return;
      case 'judge': submit('judge', { ...JSON.parse(form.dataset.body), judge: data.judge }); return;
      case 'importCI': submit('importCI', { ...JSON.parse(form.dataset.body), sha: data.sha.trim(), runId: data.runId.trim() }); return;
      case 'accept': submit('accept', { ...JSON.parse(form.dataset.body), acceptanceNote: data.acceptanceNote.trim() }); return;
      case 'rollback': submit('rollback', { proposalId: id, reason: data.reason, version: state.version });
    }
  });
  await load();
  if (adoptedItemId) {
    const card = [...root.querySelectorAll('details[data-key]')].find(el => el.dataset.key === adoptedItemId);
    card?.scrollIntoView({ block: 'start' });
    card?.querySelector('summary')?.focus({ preventScroll: true });
  }
}
