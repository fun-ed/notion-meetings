import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { jsonStore } from './auth.js';
import { conditionChecks, factoryOutput, runFactoryChecks } from './factory-checks.js';

const workspaces = { team: '團隊合成工作區', personal: '個人合成工作區' };
const sources = { idea: '想法', meeting: '會議摘錄', captions: '影片字幕', transcript: '逐字稿', web: '網頁重點', markdown: 'Markdown' };
const models = {
  sol: { model: 'magpie/codex/gpt-6.2-sol', label: 'Sol', family: 'OpenAI' },
  astra: { model: 'magpie/codex/gpt-6.3-astra', label: 'Astra', family: 'OpenAI' },
  devin: { model: 'swe-2.1', label: 'Devin', family: 'Devin' },
  sonnet: { model: 'magpie/claude/claude-sonnet-5-5', label: 'Sonnet', family: 'Anthropic' },
  fable: { model: 'magpie/claude/claude-fable-5-2', label: 'Fable', family: 'Anthropic' },
  opus: { model: 'magpie/claude/claude-opus-5-5', label: 'Opus', family: 'Anthropic' },
  text: { model: 'synthetic/text', label: '純文字限定', family: '合成' },
  offline: { model: 'synthetic/disabled', label: '停用模型', family: '合成' },
  external: { model: 'synthetic/external', label: '外部服務（禁止）', family: '合成' },
};
const options = {
  model: ['sol', 'sonnet', 'text', 'offline', 'external'], research: ['astra'],
  implementer: ['sol', 'devin', 'sonnet'], judge: ['fable', 'opus', 'astra'],
  prompt: ['intake-v1', 'intake-v2'], assignment: ['self', 'unassigned'], eval: ['core-v1', 'trace-v1'],
};
const profiles = { model: '整理（本機替身）', research: 'persona-text', implementer: 'write', judge: 'persona-text' };
const baseline = { model: 'sol', prompt: 'intake-v1', assignment: 'self', research: 'astra', implementer: 'sol', judge: 'fable', eval: 'core-v1' };
const syntheticDrafts = ['確認問題與期待', '補齊來源定位與驗收證據'];
const grants = ['edit', 'execute', 'maintain', 'activate', 'approveImplementation', 'approveAcceptance', 'approveLearning', 'manageAccess'];
const operations = {
  preview: 'edit', intake: 'edit', progress: 'edit', queue: 'execute', research: 'execute', implement: 'execute', checks: 'execute', judge: 'execute', importCI: 'execute',
  approveImplementation: 'approveImplementation', accept: 'approveAcceptance', saveSettings: 'maintain', modelStatus: 'maintain',
  activateSettings: 'activate', grant: 'manageAccess', propose: 'edit', compare: 'execute', approveLearning: 'approveLearning',
  activateLearning: 'activate', regression: 'execute', rollback: 'activate',
};
const attemptFields = ['requirementId', 'attemptId', 'revision'];
const candidateFields = [...attemptFields, 'sha'];
const approvalFields = ['problemEvidence', 'acceptanceCriteria'];
const checkFields = Object.keys(conditionChecks);
const basisFields = [...approvalFields, ...checkFields];
const progressFields = ['pain', 'beneficiary', 'whyNow', 'baseline', 'expectation', ...basisFields, 'trigger', 'compliance'];
const fields = {
  preview: ['kind', 'override'], intake: ['kind', 'override', 'version', 'title', 'text', 'locator', 'requirements', 'organize'],
  progress: ['requirementId', 'assigneeId', 'disposition', 'reason', ...progressFields],
  queue: ['requirementId', 'attemptId', 'mode', 'version', 'override'], research: attemptFields,
  approveImplementation: [...attemptFields, ...basisFields], implement: [...attemptFields, 'sha'], checks: candidateFields, judge: [...candidateFields, 'judge'], accept: [...candidateFields, 'acceptanceNote'],
  importCI: [...attemptFields, 'previousSha', 'sha', 'runId'],
  saveSettings: ['kind', 'version', 'settings'], activateSettings: ['draftId', 'version'], modelStatus: ['model', 'enabled', 'version'],
  grant: ['userId', 'access', 'rights'], propose: ['requirementId', 'target'], compare: ['proposalId'], approveLearning: ['proposalId'],
  activateLearning: ['proposalId', 'version'], regression: ['proposalId'], rollback: ['proposalId', 'version', 'reason'],
};
const newWorkspace = () => ({
  version: 1, active: { workspace: 'R1' }, revisions: [{ id: 'R1', kind: 'workspace', settings: baseline }],
  access: {}, modelPolicy: {}, items: [], proposals: [], audit: [],
});
const member = (w, user, ownerId) => ownerId && user && (user.id === ownerId || w.access[user.id]?.active === true);
const rights = (w, user, ownerId) => !member(w, user, ownerId) || user.mustChangePassword || user.role === 'readonly' ? []
  : user.id === ownerId ? grants : w.access[user.id].rights;
const activeRevision = (w, kind) => w.revisions.find(r => r.id === (w.active[kind] ?? w.active.workspace));
const policy = (w, model) => w.modelPolicy[model] ?? { enabled: model !== 'offline', version: 0 };
const modelKeys = settings => Object.keys(profiles).map(key => settings[key]);
const routes = settings => Object.fromEntries(Object.entries(profiles).map(([stage, profile]) => [stage,
  { ...models[settings[stage]], profile, provider: '本機替身', effort: '固定', simulated: true }]));
const details = (settings, revision) => ({ ...settings, revision, routes: routes(settings) });
const latest = requirement => requirement.attempts.at(-1);
const privateItems = (w, uid, ownerId) => uid === ownerId ? (w.adoptedItems ?? []).filter(item => item.privateOwnerId === uid) : [];
const privateItemFor = (w, uid, ownerId, requirementId) => privateItems(w, uid, ownerId).find(item => item.requirements.some(r => r.id === requirementId));
const approvalReady = requirement => approvalFields.every(key => !!requirement[key]?.trim());
const approvalMissing = '請逐項補上原始來源支持問題的證據與可核對的驗收條件';
const resultFor = (attempt, stage) => attempt.receipts.findLast(r => r.stage === stage && r.sha === (attempt.candidate?.sha ?? null));

function routeBlock(w, kind, settings) {
  if (modelKeys(settings).includes('external')) return '工作區政策禁止外送';
  if (modelKeys(settings).some(model => !policy(w, model).enabled)) return '所選模型已停用，請改選';
  if (settings.model === 'text' && ['workspace', 'captions'].includes(kind)) return '純文字模型缺少字幕定位能力';
  return null;
}

function currentBlock(w, item, requirement, attempt, users, ownerId) {
  if (!item.privateOwnerId && attempt.implementationApproval && (!approvalReady(requirement)
    || basisFields.some(key => (attempt.implementationApproval.basis?.[key] ?? '') !== (requirement[key] ?? '')))) {
    return '實作核准的問題證據、驗收條件或對應檢查已改變，請建立新嘗試並重新核准';
  }
  const authorized = (id, grant, version) => rights(w, users.find(u => u.id === id), ownerId).includes(grant)
    && (w.access[id]?.version ?? 0) === version;
  if (!authorized(attempt.actor, 'execute', attempt.grantVersion)) return '原執行授權已變更，請建立新嘗試';
  if (item.source.version !== attempt.sourceVersion || activeRevision(w, item.source.kind).id !== attempt.revision) return '來源或入口設定已更新，請建立新嘗試';
  const blocked = routeBlock(w, item.source.kind, attempt.settings);
  if (blocked) return blocked;
  if (Object.entries(attempt.modelVersions).some(([model, version]) => policy(w, model).version !== version)) return '模型政策已變更，請建立新嘗試';
  const stages = attempt.receipts.filter(r => r.stage !== 'intake' && (r.sha === null || r.sha === attempt.candidate?.sha));
  if (stages.some(r => !authorized(r.by, operations[r.stage], r.grantVersion))) return '目前回執的操作授權已變更，請建立新嘗試';
  return null;
}

function progress(w, item, requirement, users, ownerId) {
  if (requirement.disposition === 'closed') return ['已結案', ''];
  if (requirement.disposition === 'deferred') return ['待釐清', '已延期'];
  const a = latest(requirement);
  if (!a) return ['待釐清', item.blocked ?? '待確認問題及來源'];
  const blocked = currentBlock(w, item, requirement, a, users, ownerId);
  if (resultFor(a, 'accept')) return ['已驗收', blocked ? `此驗收屬於設定 ${a.revision}。${blocked}` : '', !!blocked];
  if (blocked) return ['阻擋', blocked, true];
  if (resultFor(a, 'checks')?.outcome === 'fail') return ['阻擋', '必要檢查失敗，請修正候選'];
  if (a.candidate) return ['待驗收', item.privateOwnerId ? 'GitHub Script 與 Eval 已通過，等待人工驗收採納條件' : '待必要檢查、獨立 Judge 與人工驗收'];
  if (a.implementationApproval) return ['進行中', a.githubCI ? '等待讀回 GitHub CI' : '等待合成實作'];
  if (item.privateOwnerId) return ['待核准', '等待人工核准採納的規劃'];
  if (a.receipts.some(r => r.stage === 'research')) return approvalReady(requirement) ? ['待核准', '等待人工核准立案與實作'] : ['待釐清', approvalMissing];
  return ['待釐清', '已入列，等待合成整理與研究'];
}

export function createFactoryTrial({ dataDir, db, nowIso, need, verifyGitHub }) {
  // shortcut: one local process owns this JSON file. Use a transactional store before multi-process use.
  const store = jsonStore(path.join(dataDir, 'factory-trial.json'), () => Object.fromEntries(Object.keys(workspaces).map(key => [key, newWorkspace()])));
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const text = (value, label, max = 240) => {
    need(typeof value === 'string' && value.trim() && value.length <= max, 400, `請填寫${label}（最多 ${max} 字）`);
    return value.trim();
  };

  function cleanSettings(value = {}) {
    need(object(value) && Object.keys(value).every(key => Object.hasOwn(options, key)), 400, '設定僅接受核准欄位');
    for (const [key, choice] of Object.entries(value)) need(options[key].includes(choice), 400, '選項不在核准清單內');
    return value;
  }

  function effective(w, kind, override) {
    need(typeof kind === 'string' && Object.hasOwn(sources, kind), 400, '來源類型不存在');
    const base = activeRevision(w, kind);
    const settings = { ...base.settings, ...cleanSettings(override) };
    return { revision: base.id, settings, blocked: settingsBlock(w, kind, settings) };
  }

  function settingsBlock(w, kind, settings) {
    if (activeRevision(w, kind).settings.eval === 'trace-v1' && settings.eval === 'core-v1') return '不可移除入口要求的引用對照檢查';
    return routeBlock(w, kind, settings);
  }

  function queue(w, item, requirement, { revision, settings }, actor, at) {
    const attempt = { id: randomUUID(), actor, at, workspace: item.workspace, sourceId: item.source.id ?? item.source.planId,
      sourceVersion: item.source.version, revision, settings, routes: routes(settings), grantVersion: w.access[actor]?.version ?? 0,
      modelVersions: Object.fromEntries(modelKeys(settings).map(model => [model, policy(w, model).version])), receipts: [], candidates: [],
      ...(item.workspace === 'personal' && verifyGitHub && { githubCI: true }) };
    requirement.attempts.push(attempt);
    return attempt;
  }

  function expose(w, user, users, ownerId) {
    const allowed = rights(w, user, ownerId);
    const full = allowed.length > 0;
    const people = users.filter(u => member(w, u, ownerId)).map(u => ({ id: u.id, name: u.displayName,
      assignable: rights(w, u, ownerId).includes('edit') }));
    const adopted = privateItems(w, user.id, ownerId).map(item => ({ ...item, requirements: item.requirements.map(requirement => {
      if (!latest(requirement)) return requirement;
      const [status, reason, attemptBlocked = false] = progress(w, item, requirement, users, ownerId);
      return { ...requirement, status, reason, attemptBlocked };
    }) }));
    return { version: w.version, sources, rights: allowed, people, ...(user.id === ownerId && { privateCI: !!verifyGitHub }),
      items: [...w.items.map(({ preview, ...item }) => ({ ...item, ...(full && { preview }), requirements: item.requirements.map(requirement => {
        const [status, reason, attemptBlocked = false] = progress(w, item, requirement, users, ownerId);
        if (full) return { ...requirement, status, reason, attemptBlocked };
        const { attempts, changes, ...view } = requirement;
        const history = attempts.flatMap(a => a.receipts.map(({ stage, outcome, message, at }) => ({ stage, outcome, message, at })));
        return { ...view, status, reason, history };
      }) })), ...adopted],
      ...(full && { models, options, conditionChecks, policies: Object.fromEntries(Object.keys(models).map(key => [key, policy(w, key)])),
        defaults: Object.fromEntries(['workspace', ...Object.keys(sources)].map(kind => {
          const rev = activeRevision(w, kind);
          return [kind, { ...details(rev.settings, rev.id), blocked: routeBlock(w, kind, rev.settings) }];
        })), revisions: w.revisions, proposals: w.proposals, audit: w.audit,
        ...(allowed.includes('manageAccess') && { accounts: users.filter(u => u.id !== ownerId).map(u => ({ id: u.id,
          name: u.displayName, role: u.role, access: member(w, u, ownerId), rights: w.access[u.id]?.rights ?? [] })) }),
      }),
    };
  }

  function operate(w, key, b, user, users, ownerId, at, ciRead) {
    const allowed = rights(w, user, ownerId);
    const op = b.action;
    need(Object.hasOwn(operations, op), 403, '此試作禁止匯入外部回執、派送外部工作或跨工作區複製');
    need(allowed.includes(operations[op]), 403, '缺少此操作的工作區授權');
    need(Object.keys(b).every(k => k === 'action' || fields[op].includes(k)), 400, '操作含有未核准欄位');
    const checkVersion = () => need(b.version === w.version, 409, '設定已更新，請重新預覽再送出');
    const newRevision = (kind, settings, active = false) => {
      const revision = { id: `R${++w.version}`, kind, settings, at, by: user.id, published: active };
      w.revisions.push(revision);
      if (active) w.active[kind] = revision.id;
      return revision;
    };
    const assertAvailable = (kind, settings) => {
      const error = settingsBlock(w, kind, settings);
      need(!error, 422, error);
    };

    if (op === 'preview') {
      const { revision, settings, blocked } = effective(w, b.kind, b.override);
      return { version: w.version, effective: details(settings, revision), blocked };
    }
    if (op === 'saveSettings') {
      checkVersion();
      need(typeof b.kind === 'string' && (b.kind === 'workspace' || Object.hasOwn(sources, b.kind)), 400, '來源類型不存在');
      const settings = { ...activeRevision(w, b.kind).settings, ...cleanSettings(b.settings) };
      assertAvailable(b.kind, settings);
      const draft = newRevision(b.kind, settings);
      draft.base = activeRevision(w, b.kind).id;
      return draft;
    }
    if (op === 'activateSettings') {
      checkVersion();
      const draft = w.revisions.find(r => r.id === b.draftId && r.published === false && !r.activatedAt);
      need(draft, 409, '設定草稿不存在或已啟用');
      need(draft.base === activeRevision(w, draft.kind).id, 409, '設定草稿基準已過期，請重新建立');
      assertAvailable(draft.kind, draft.settings);
      // Publish a new identity even if an older draft is activated later.
      draft.activatedAt = at;
      return newRevision(draft.kind, draft.settings, true);
    }
    if (op === 'modelStatus') {
      checkVersion();
      need(typeof b.model === 'string' && Object.hasOwn(models, b.model) && b.model !== 'external' && typeof b.enabled === 'boolean', 400, '模型設定不正確');
      need(policy(w, b.model).enabled !== b.enabled, 409, '模型狀態相同');
      return w.modelPolicy[b.model] = { enabled: b.enabled, version: ++w.version };
    }
    if (op === 'grant') {
      const target = users.find(u => u.id === b.userId && u.id !== ownerId);
      need(target, 404, '找不到可授權的帳號');
      need(typeof b.access === 'boolean' && Array.isArray(b.rights) && b.rights.every(r => grants.includes(r) && allowed.includes(r)), 400, '授權項目不正確');
      need(b.access || !b.rights.length, 400, '請先授予工作區存取');
      need(target.role !== 'readonly' || !b.rights.length, 403, '唯讀帳號僅可檢視');
      const prior = w.access[target.id];
      const retained = (prior?.rights ?? []).filter(right => !allowed.includes(right));
      need(b.access || !retained.length, 403, '不可撤除超出委派範圍的工作區授權');
      const next = [...new Set([...b.rights, ...retained])].sort();
      need((prior?.active ?? false) !== b.access || JSON.stringify(prior?.rights ?? []) !== JSON.stringify(next), 409, '工作區授權沒有變更');
      w.access[target.id] = { active: b.access, rights: next, version: (prior?.version ?? 0) + 1 };
      return { userId: target.id, ...w.access[target.id] };
    }
    if (op === 'intake') {
      checkVersion();
      need(typeof b.organize === 'boolean', 400, '請選擇儲存方式');
      const selection = effective(w, b.kind, b.override);
      const source = { id: randomUUID(), kind: b.kind, version: 1, locator: text(b.locator, '來源定位'), text: text(b.text, '來源文字', 12000) };
      need(Array.isArray(b.requirements) && b.requirements.length <= 8, 400, '每筆收件最多 8 項需求');
      const drafts = b.requirements.length ? b.requirements : syntheticDrafts;
      const item = { id: randomUUID(), workspace: key, title: text(b.title, '標題'), source, at,
        preview: details(selection.settings, selection.revision),
        blocked: b.organize ? selection.blocked ?? (!allowed.includes('execute') ? '缺少執行授權，已保留草稿' : null) : selection.blocked,
        requirements: drafts.map(name => ({ id: randomUUID(), title: text(name, '需求名稱'), sourceId: source.id,
          assigneeId: selection.settings.assignment === 'self' ? user.id : null, disposition: 'open', attempts: [], changes: [],
          pain: '', beneficiary: '', whyNow: '', baseline: '', expectation: '', problemEvidence: '', acceptanceCriteria: '',
          trigger: '人工確認來源與問題', compliance: '工作區內使用合成資料',
        })) };
      if (b.organize && !item.blocked) for (const requirement of item.requirements) queue(w, item, requirement, selection, user.id, at);
      w.items.push(item);
      return item;
    }

    if (['compare', 'approveLearning', 'activateLearning', 'regression', 'rollback'].includes(op)) {
      const proposal = w.proposals.find(p => p.id === b.proposalId);
      need(proposal, 404, '找不到這個工作區的提案');
      if (op === 'compare') {
        need(!proposal.comparison, 409, '比較結果已保存');
        proposal.comparison = { baseline: { passed: 1, missed: 1 }, candidate: { passed: 2, missed: 0 },
          fixture: '固定引用案例 v1（兩筆）', cost: 0, boundaryViolations: 0, outcome: 'pass', at, by: user.id };
      } else if (op === 'approveLearning') {
        need(proposal.comparison?.outcome === 'pass' && !proposal.approval, 409, '須先比較基線與候選，且每版只核准一次');
        need(activeRevision(w, proposal.kind).id === proposal.base, 409, '提案基線已過期');
        proposal.approval = { at, by: user.id };
      } else if (op === 'activateLearning') {
        checkVersion();
        need(proposal.approval && !proposal.revision && activeRevision(w, proposal.kind).id === proposal.base, 409, '請先取得人工核准並核對基線版本');
        assertAvailable(proposal.kind, proposal.settings);
        const rev = newRevision(proposal.kind, proposal.settings, true);
        proposal.revision = rev.id;
        proposal.activation = { at, by: user.id };
      } else if (op === 'regression') {
        need(proposal.revision && !proposal.regression && activeRevision(w, proposal.kind).id === proposal.revision, 409, '需先啟用這個修訂才能模擬回歸');
        proposal.regression = { fixture: '固定缺漏引用案例 v2', outcome: 'fail', at, by: user.id };
      } else if (op === 'rollback') {
        checkVersion();
        need(proposal.regression && activeRevision(w, proposal.kind).id === proposal.revision, 409, '目前修訂無待處理的回歸結果');
        const reason = text(b.reason, '回退原因');
        const rev = newRevision(proposal.kind, w.revisions.find(r => r.id === proposal.base).settings, true);
        proposal.rollback = { revision: rev.id, reason, at, by: user.id };
      }
      return proposal;
    }

    const privateItem = privateItemFor(w, user.id, ownerId, b.requirementId);
    const item = privateItem ?? w.items.find(x => x.requirements.some(r => r.id === b.requirementId));
    need(item && (!privateItem || ['queue', 'approveImplementation', 'importCI', 'accept'].includes(op)), 404, '找不到這個工作區的需求');
    if (privateItem) need(verifyGitHub, 409, '請先啟用個人 GitHub CI 讀回');
    if (!privateItem && op === 'accept') need(!Object.hasOwn(b, 'acceptanceNote'), 400, '操作含有未核准欄位');
    const requirement = item.requirements.find(r => r.id === b.requirementId);
    const a = latest(requirement);
    if (op === 'progress') {
      need(['open', 'deferred', 'closed'].includes(b.disposition), 400, '需求狀態不正確');
      const assignee = users.find(u => u.id === b.assigneeId);
      need(b.assigneeId === null || rights(w, assignee, ownerId).includes('edit'), 400, '承接人須為此工作區有編輯權的成員');
      const reason = text(b.reason, '變更原因');
      const notes = Object.fromEntries(progressFields.filter(k => Object.hasOwn(b, k)).map(k => {
        need(typeof b[k] === 'string' && b[k].length <= 240, 400, '需求欄位格式不正確');
        const value = b[k].trim();
        if (Object.hasOwn(conditionChecks, k)) need(!value || Object.hasOwn(conditionChecks[k], value), 400, '檢查需選擇已核准的 Script 或 Eval');
        return [k, value];
      }));
      const previous = { assigneeId: requirement.assigneeId, disposition: requirement.disposition,
        ...Object.fromEntries(Object.keys(notes).map(key => [key, requirement[key]])) };
      Object.assign(requirement, notes, { assigneeId: b.assigneeId, disposition: b.disposition });
      requirement.changes.push({ at, by: user.id, reason, previous, assigneeId: b.assigneeId, disposition: b.disposition,
        trigger: requirement.trigger, evidence: { sourceId: item.source.id, version: item.source.version, attemptId: a?.id ?? null } });
      return requirement;
    }
    if (op === 'propose') {
      need(b.target === 'prompt', 403, '試作提案限本工作區的 Prompt，必要 Eval 門檻不可調低');
      const passed = a && resultFor(a, 'checks');
      const failed = a?.receipts.find(r => r.stage === 'checks' && r.outcome === 'fail');
      need(!a?.githubCI && failed && passed?.outcome === 'pass' && resultFor(a, 'accept') && !currentBlock(w, item, requirement, a, users, ownerId), 409, '須有已修正並通過人工驗收的合成檢查失敗');
      const base = activeRevision(w, item.source.kind);
      need(base.settings.prompt !== 'intake-v2' && !w.proposals.some(p => p.requirementId === requirement.id && p.base === base.id), 409, '此需求已有提案或已採用候選 Prompt');
      const proposal = { id: randomUUID(), workspace: key, requirementId: requirement.id, kind: item.source.kind, base: base.id,
        evidence: [failed.id, passed.id], reason: '補上來源定位，避免必要檢查因缺少引用失敗', benefit: '每筆草稿都有可查回的來源定位',
        cost: 0, owner: requirement.assigneeId ?? user.id, settings: { ...base.settings, prompt: 'intake-v2' }, at, by: user.id };
      w.proposals.push(proposal);
      return proposal;
    }
    need(requirement.disposition === 'open', 409, '請先將需求恢復處理');
    if (op === 'queue') {
      checkVersion();
      need(b.attemptId === (a?.id ?? null), 409, '嘗試已更新，請重新讀取');
      need(['original', 'current'].includes(b.mode), 400, '請選擇重跑方式');
      if (b.mode === 'original') {
        need(a, 409, '沒有原嘗試可重跑');
        need(!Object.hasOwn(b, 'override'), 400, '依原設定重跑不能覆寫');
        const blocked = currentBlock(w, item, requirement, a, users, ownerId);
        need(!blocked, 409, blocked);
        return queue(w, item, requirement, a, user.id, at);
      }
      if (privateItem) need(!Object.hasOwn(b, 'override'), 400, '私人項目請使用目前入口設定');
      const selected = effective(w, item.source.kind, b.override);
      need(!selected.blocked, 422, selected.blocked);
      if (privateItem) need(selected.settings.eval === 'core-v1', 409, '固定 GitHub Eval 無法取代此入口要求的 Eval');
      return queue(w, item, requirement, selected, user.id, at);
    }

    need(a && a.id === b.attemptId && a.revision === b.revision, 409, '回執或操作對應的嘗試／設定版本已過期');
    const blocked = currentBlock(w, item, requirement, a, users, ownerId);
    need(!blocked, 409, blocked);
    if (a.githubCI || (key === 'personal' && verifyGitHub)) {
      need(!['implement', 'checks'].includes(op), 409, '此個人試作須使用真實 GitHub CI');
      if (['approveImplementation', 'judge', 'accept'].includes(op)) need(a.githubCI && verifyGitHub, 409, '請使用已啟用 GitHub CI 的新嘗試');
    }
    if (['checks', 'judge', 'accept'].includes(op) || (op === 'implement' && a.candidate)) {
      need(a.candidate && b.sha === a.candidate.sha, 409, '候選 SHA 不符');
    }
    const receipt = (stage, outcome, message, route) => {
      const r = { id: randomUUID(), stage, outcome, message, at, by: user.id, grantVersion: w.access[user.id]?.version ?? 0, workspace: key, attemptId: a.id,
        revision: a.revision, sourceId: a.sourceId, sourceVersion: a.sourceVersion, eval: a.settings.eval,
        sha: a.candidate?.sha ?? null, ...(route && { route }), simulated: true };
      a.receipts.push(r);
      return r;
    };
    const recordChecks = () => {
      const checks = runFactoryChecks(item, a);
      const failures = checks.filter(check => check.outcome === 'fail');
      const record = receipt('checks', failures.length ? 'fail' : 'pass',
        failures.length ? failures.map(check => `${check.name}：${check.observed}`).join('；') : '必要檢查全部通過，等待人工驗收');
      record.checks = checks;
      return record;
    };
    switch (op) {
      case 'research':
        need(!a.receipts.length, 409, '此嘗試已完成合成研究');
        receipt('intake', 'pass', '已保留貼上的來源與定位', a.routes.model);
        return receipt('research', 'pass', '合成研究完成，等待人工核准', a.routes.research);
      case 'approveImplementation':
        if (privateItem) {
          need(!a.implementationApproval && basisFields.every(key => !Object.hasOwn(b, key)), 409, '請核准採納時保存的規劃，每次嘗試只核准一次');
          a.implementationApproval = receipt('approveImplementation', 'pass', '已人工核准採納的規劃與驗收條件');
          a.implementationApproval.simulated = false;
          return a.implementationApproval;
        }
        need(a.receipts.some(r => r.stage === 'research') && !a.implementationApproval, 409, '須先完成研究，且每次嘗試只核准一次');
        if (a.githubCI) need(a.settings.eval === 'core-v1' && checkFields.every(key => !requirement[key]), 409, '真實 CI 試作不代替入口要求或加選的本機規則');
        need(approvalReady(requirement), 409, approvalMissing);
        need(basisFields.every(key => (b[key] ?? '') === (requirement[key] ?? '')), 409, '問題證據、驗收條件或對應檢查已更新，請重新確認後核准');
        a.implementationApproval = receipt('approveImplementation', 'pass', '已人工核准立案與合成實作');
        a.implementationApproval.basis = { locator: item.source.locator, ...Object.fromEntries(basisFields.filter(key => requirement[key]).map(key => [key, requirement[key]])) };
        return a.implementationApproval;
      case 'implement': {
        need(a.implementationApproval, 409, '缺少人工實作核准');
        need(a.candidate || !Object.hasOwn(b, 'sha'), 409, '目前沒有可比對的候選 SHA');
        need(!a.candidate || resultFor(a, 'checks')?.outcome === 'fail', 409, '須先執行必要檢查並確認有失敗才能修正候選');
        const number = a.candidates.length + 1;
        const output = factoryOutput(item, number);
        const sha = createHash('sha256').update(JSON.stringify([a.id, number, output])).digest('hex');
        a.candidate = { number, sha, output };
        a.candidates.push(a.candidate);
        const implementation = receipt('implement', 'pass', number === 1 ? '已產生固定合成候選' : '已產生補上來源定位的合成候選', a.routes.implementer);
        recordChecks();
        return implementation;
      }
      case 'checks':
        return resultFor(a, 'checks') ?? recordChecks();
      case 'importCI': {
        need(key === 'personal' && a.githubCI && verifyGitHub, 403, '只有啟用 CI 的個人試作可讀回真實結果');
        need(a.implementationApproval, 409, '缺少人工實作核准');
        need(b.previousSha === (a.candidate?.sha ?? null), 409, '目前候選已變更，請重新讀取');
        need(!a.candidate || resultFor(a, 'checks')?.outcome === 'fail', 409, '只有未讀回或檢查失敗的候選可以更新');
        const used = [...w.items, ...privateItems(w, user.id, ownerId)].some(item => item.requirements.some(r => r.attempts.some(attempt =>
          attempt.receipts.some(r => r.github && (r.sha === b.sha || r.github.runId === b.runId)))));
        need(!used, 409, '此候選 SHA 或 CI run 已在工作區使用');
        if (!ciRead) return;
        if (ciRead.error) throw ciRead.error;
        const { checks, ...ci } = ciRead.evidence;
        const created = Date.parse(ci.createdAt);
        need(ci.sha === b.sha && ci.runId === b.runId && created >= Date.parse(a.implementationApproval.at), 409, 'CI 執行必須對應指定候選，並在實作核准後建立');
        if (a.candidate) need(created >= Date.parse(resultFor(a, 'checks')?.github?.createdAt) && Number(ci.runId) > Number(resultFor(a, 'checks')?.github?.runId), 409, '修正後的 CI 必須晚於前一輪');
        a.candidate = { number: a.candidates.length + 1, sha: ci.sha };
        a.candidates.push(a.candidate);
        const evidence = receipt('checks', ci.outcome, ci.outcome === 'pass' ? 'GitHub Script 與 Eval 已通過，等待覆核' : 'GitHub 必要檢查失敗，請修正後讀回新候選');
        Object.assign(evidence, { simulated: false, checks, github: ci });
        return evidence;
      }
      case 'judge': {
        need(!resultFor(a, 'judge'), 409, '此候選已有獨立 Judge 回執');
        if (a.githubCI) need(resultFor(a, 'checks')?.outcome === 'pass', 409, '須先通過 GitHub Script 與 Eval');
        const choice = b.judge ?? a.settings.judge;
        need(options.judge.includes(choice), 400, 'Judge 不在核准清單內');
        need(policy(w, choice).enabled, 422, 'Judge 已停用');
        const route = routes({ ...a.settings, judge: choice }).judge;
        need(route.family !== a.routes.implementer.family, 409, 'Judge 與 Implementer 同家族，請改用獨立模型');
        // An alternate Judge is bound to the current model policy before this synthetic receipt is issued.
        a.modelVersions[choice] = policy(w, choice).version;
        return receipt('judge', 'pass', '獨立 Judge 已審閱此合成候選', route);
      }
      case 'accept':
        need(!resultFor(a, 'accept'), 409, '此候選已人工驗收');
        if (privateItem) {
          need(resultFor(a, 'checks')?.outcome === 'pass', 409, '須先通過目前候選的 GitHub Script 與 Eval');
          const note = text(b.acceptanceNote, '人工驗收紀錄', 1500);
          return Object.assign(receipt('accept', 'pass', note), { simulated: false });
        }
        need(resultFor(a, 'checks')?.outcome === 'pass' && resultFor(a, 'judge')?.outcome === 'pass', 409, '須有目前候選的必要檢查與獨立 Judge 通過回執');
        return receipt('accept', 'pass', '已人工驗收目前候選');
    }
  }

  const readAccounts = async uid => {
    const { users } = await db.read();
    const user = users.find(u => u.id === uid);
    need(user, 401, '請先登入');
    need(!user.mustChangePassword, 403, '請先變更密碼');
    return { user, users };
  };
  const ownerOf = (w, users) => users.find(u => u.id === w.ownerId)?.id;
  const canAdopt = (data, user, users) => user && !user.mustChangePassword && user.role !== 'readonly'
    && (data.personal.ownerId === user.id || (data.personal.ownerId === undefined && users.length === 1 && user.role === 'admin'));
  function initialize(data, users) {
    if (Object.values(data).every(w => w.ownerId !== undefined)) return;
    need(users.length === 1 && users[0].role === 'admin', 409, '請從空的試作資料目錄建立第一個帳號並初始化工作區');
    for (const w of Object.values(data)) {
      if (w.ownerId !== undefined) continue;
      need(!w.items.length && !Object.keys(w.access).length, 409, '已有試作紀錄，請改用新的試作資料目錄');
      w.ownerId = users[0].id;
    }
  }

  async function adopt(uid, readDraft, confirmedHash) {
    const adoption = async data => {
      const { user, users } = await readAccounts(uid);
      need(canAdopt(data, user, users), 403, '只有個人工作區擁有者可以採納');
      const draft = await readDraft();
      const previewHash = createHash('sha256').update(JSON.stringify([uid, 'personal', draft])).digest('hex');
      const w = data.personal;
      const prior = w.adoptedItems?.find(item => item.privateOwnerId === uid && item.source.meetingId === draft.source.meetingId
        && item.source.requirementId === draft.source.requirementId);
      if (confirmedHash === undefined) return { draft, previewHash, itemId: prior?.id ?? null };
      need(confirmedHash === previewHash, 409, '規劃或引用已變更，請重新預覽再確認採納');
      if (prior) return { itemId: prior.id };
      initialize(data, users);
      // Keep private drafts outside shared item, execution, and audit lookups, including in older versions.
      const itemId = randomUUID();
      (w.adoptedItems ??= []).push({ ...draft, id: itemId, workspace: 'personal', privateOwnerId: uid, at: nowIso() });
      return { itemId };
    };
    return confirmedHash === undefined ? adoption(await store.read()) : store.mutate(adoption);
  }

  async function handle(key, uid, body) {
    const { user, users } = await readAccounts(uid);
    let data = await store.read();
    if (Object.values(data).some(w => w.ownerId === undefined)) {
      data = await store.mutate(async current => {
        if (Object.values(current).every(w => w.ownerId !== undefined)) return current;
        const { users: currentUsers } = await readAccounts(uid);
        initialize(current, currentUsers);
        return current;
      });
    }
    if (body === undefined) {
      if (!key) return { status: 200, body: Object.entries(workspaces).filter(([id]) => member(data[id], user, ownerOf(data[id], users))).map(([id, label]) => ({ id, label })) };
      need(Object.hasOwn(workspaces, key) && member(data[key], user, ownerOf(data[key], users)), 404, '找不到工作區');
      return { status: 200, body: expose(data[key], user, users, ownerOf(data[key], users)) };
    }
    need(Object.hasOwn(workspaces, key), 404, '找不到工作區');
    need(object(body) && typeof body.action === 'string', 400, '操作格式不正確');
    let ciRead;
    if (body.action === 'importCI') {
      try {
        operate(data[key], key, body, user, users, ownerOf(data[key], users), nowIso());
        ciRead = { evidence: await verifyGitHub(body.sha, body.runId, body.attemptId) };
      } catch (error) {
        ciRead = { error };
      }
    }
    return store.mutate(async data => {
      const w = data[key];
      const { user, users } = await readAccounts(uid);
      const ownerId = ownerOf(w, users);
      need(member(w, user, ownerId), 404, '找不到工作區');
      const at = nowIso();
      const privateItem = privateItemFor(w, uid, ownerId, body.requirementId);
      const requirement = w.items.flatMap(i => i.requirements).find(r => r.id === body.requirementId);
      const event = { at, by: uid, action: Object.hasOwn(operations, body.action) ? body.action : 'rejected',
        ...(requirement && { requirementId: requirement.id }),
        ...(requirement?.attempts.some(a => a.id === body.attemptId) && { attemptId: body.attemptId }),
        ...(w.proposals.some(p => p.id === body.proposalId) && { proposalId: body.proposalId }) };
      try {
        const result = operate(w, key, body, user, users, ownerId, at, ciRead);
        if (!privateItem && body.action !== 'preview') w.audit.push({ ...event, outcome: result?.blocked ? 'blocked' : 'recorded',
          ...(result?.blocked && { reason: result.blocked }), ...(body.action === 'grant' && { grant: result }) });
        return { status: 200, body: result };
      } catch (error) {
        if (!error.status) throw error;
        if (!privateItem) w.audit.push({ ...event, outcome: 'blocked', reason: error.message });
        return { status: error.status, body: { error: error.message } };
      }
    });
  }
  return Object.assign(handle, { adopt, canAdopt: async (user, users) => !!user && !!canAdopt(await store.read(), user, users) });
}
