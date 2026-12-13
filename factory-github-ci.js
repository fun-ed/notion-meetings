const repo = 'fun-ed/software-factory-ci-sandbox';
const repoId = 1494741997;
const workflowId = 452013055;
const workflowPath = '.github/workflows/verify.yml';
const workflowBlob = 'f0c75c2cb201176770c81d9a97cba6168364bd9d';
const expected = [
  { name: 'Factory Script', step: 'Check candidate schema v1', id: 'github-schema-v1', kind: 'script' },
  { name: 'Factory Eval', step: 'Evaluate source citation v1', id: 'github-citation-v1', kind: 'eval' },
];

function ensure(condition, status, message) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

export function createGitHubVerifier(token, request = fetch) {
  return async (sha, runId, attemptId) => {
    ensure(typeof sha === 'string' && /^[0-9a-f]{40}$/.test(sha) && typeof runId === 'string' && /^\d{1,16}$/.test(runId), 400, '請輸入候選 commit SHA 與 GitHub Actions run ID');
    const signal = AbortSignal.timeout(8000);
    async function get(endpoint) {
      try {
        const response = await request(`https://api.github.com/repos/${repo}/${endpoint}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
          redirect: 'error', signal,
        });
        ensure(response.ok, 502, '無法從核准的 GitHub 測試庫取得 CI 證據');
        return await response.json();
      } catch (error) {
        if (error.status) throw error;
        throw Object.assign(new Error('GitHub CI 讀回失敗或逾時'), { status: 502 });
      }
    }
    const runPath = `actions/runs/${runId}`;
    const run = await get(runPath);
    ensure(String(run?.id) === runId && run.head_sha === sha && run.repository?.id === repoId && run.head_repository?.id === repoId
      && run.workflow_id === workflowId && run.path === workflowPath && run.event === 'push' && run.head_branch === 'main',
    409, 'CI 執行和核准的 repo、workflow 或候選 SHA 不符');
    ensure(run.status === 'completed', 409, 'CI 尚未完成，請在 GitHub 執行完畢後讀回');
    ensure(run.run_attempt === 1 && ['success', 'failure'].includes(run.conclusion) && Number.isFinite(Date.parse(run.created_at)), 409,
      '此試作只接受有建立時間且完成的首次成功或失敗執行');
    const [workflow, results, file] = await Promise.all([
      get(`contents/${workflowPath}?ref=${sha}`),
      get(`${runPath}/attempts/${run.run_attempt}/jobs?per_page=10`),
      get(`contents/candidate.json?ref=${sha}`),
    ]);
    ensure(workflow?.sha === workflowBlob && results?.total_count === expected.length && Array.isArray(results.jobs)
      && results.jobs.length === expected.length, 409, 'workflow 內容版本或必要 job 清單不符');
    let candidate;
    try {
      if (file?.encoding === 'base64' && file.size <= 4096 && typeof file.content === 'string' && file.content.length <= 8192) {
        candidate = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
      }
    } catch { /* invalid fixture */ }
    ensure(typeof attemptId === 'string' && candidate?.factoryAttemptId === attemptId, 409, '候選資料未綁定目前的試作嘗試 ID');
    const checks = expected.map(({ name, step, id, kind }) => {
      const matches = results.jobs.filter(job => job.name === name);
      const job = matches[0];
      ensure(matches.length === 1 && job.head_sha === sha && String(job.run_id) === runId && job.run_attempt === run.run_attempt
        && Number.isSafeInteger(job.id) && job.status === 'completed', 409, '必要 job 缺少可信的候選或執行版本');
      const steps = (job.steps ?? []).filter(entry => entry.name === step);
      const passed = job.conclusion === 'success' && steps.length === 1 && steps[0].status === 'completed' && steps[0].conclusion === 'success';
      return { id, name, kind, outcome: passed ? 'pass' : 'fail', observed: `${job.conclusion} / ${steps[0]?.conclusion ?? 'missing'}`, jobId: job.id };
    });
    return { repository: repo, workflowId, workflowBlob, runId, runAttempt: run.run_attempt, createdAt: run.created_at, sha, checks,
      outcome: run.conclusion === 'success' && checks.every(check => check.outcome === 'pass') ? 'pass' : 'fail',
      url: `https://github.com/${repo}/actions/runs/${runId}` };
  };
}
