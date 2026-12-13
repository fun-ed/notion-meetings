import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createGitHubVerifier } from './factory-github-ci.js';

const sha = 'a'.repeat(40);
const runId = '123';
const repo = { id: 1494741997 };
const workflow = { sha: 'f0c75c2cb201176770c81d9a97cba6168364bd9d' };
const workflowPath = '.github/workflows/verify.yml';

function fixture() {
  const run = { id: 123, head_sha: sha, repository: repo, head_repository: repo, workflow_id: 452013055,
    path: workflowPath, event: 'push', head_branch: 'main', status: 'completed', run_attempt: 1, conclusion: 'success', created_at: '2026-12-13T07:15:00Z' };
  const jobs = { total_count: 2, jobs: [['Factory Script', 'Check candidate schema v1'], ['Factory Eval', 'Evaluate source citation v1']]
    .map(([name, step], id) => ({ name, id: id + 1, head_sha: sha, run_id: run.id, run_attempt: 1, status: 'completed', conclusion: 'success',
      steps: [{ name: step, status: 'completed', conclusion: 'success' }] })) };
  const pinned = { ...workflow };
  const calls = [];
  const verify = createGitHubVerifier('test-credential', async (url, init) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(init.redirect, 'error');
    calls.push(url);
    if (url.endsWith(`/actions/runs/${runId}`)) return Response.json(run);
    if (url.endsWith(`contents/${workflowPath}?ref=${sha}`)) return Response.json(pinned);
    if (url.endsWith(`contents/candidate.json?ref=${sha}`)) return Response.json({ encoding: 'base64', size: 33,
      content: Buffer.from(JSON.stringify({ factoryAttemptId: 'fixture-attempt' })).toString('base64') });
    if (url.endsWith(`/actions/runs/${runId}/attempts/1/jobs?per_page=10`)) return Response.json(jobs);
    assert.fail('Unexpected request');
  });
  return { run, jobs, pinned, verify: (sha, id, attempt = 'fixture-attempt') => verify(sha, id, attempt), calls };
}

test('GitHub CI binds both checks and their run attempt to the candidate, retaining Eval failure', async () => {
  const { jobs, verify } = fixture();
  const passed = await verify(sha, runId);
  assert.equal(passed.outcome, 'pass');
  assert.equal(passed.runAttempt, 1);
  assert.deepEqual(passed.checks.map(({ kind, outcome }) => [kind, outcome]), [['script', 'pass'], ['eval', 'pass']]);
  jobs.jobs[1].steps[0].conclusion = 'skipped';
  const failed = await verify(sha, runId);
  assert.equal(failed.outcome, 'fail');
  assert.deepEqual(failed.checks.map(check => check.outcome), ['pass', 'fail']);
});

test('GitHub CI rejects caller-supplied paths, untrusted identity, incomplete runs and altered workflow', async () => {
  const { run, jobs, pinned, verify, calls } = fixture();
  await assert.rejects(verify(sha, '../../anything'), { status: 400 });
  assert.equal(calls.length, 0);
  await assert.rejects(verify('b'.repeat(40), runId), { status: 409 });
  run.head_repository = { id: 44 };
  await assert.rejects(verify(sha, runId), { status: 409 });
  run.head_repository = repo;
  for (const [key, wrong] of Object.entries({ workflow_id: 3, event: 'pull_request', head_branch: 'other', run_attempt: 2, conclusion: 'cancelled' })) {
    const prior = run[key];
    run[key] = wrong;
    await assert.rejects(verify(sha, runId), { status: 409 });
    run[key] = prior;
  }
  await assert.rejects(verify(sha, runId, 'another-attempt'), { status: 409 });
  run.status = 'in_progress';
  await assert.rejects(verify(sha, runId), { status: 409 });
  run.status = 'completed';
  jobs.jobs[1].run_attempt = 2;
  await assert.rejects(verify(sha, runId), { status: 409 });
  jobs.jobs[1].run_attempt = 1;
  pinned.sha = 'not-approved';
  await assert.rejects(verify(sha, runId), { status: 409 });
});
