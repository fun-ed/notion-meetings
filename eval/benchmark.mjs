#!/usr/bin/env node
// Independent benchmark CLI for the meeting pipeline (docs/plans/meeting-intelligence-reliability.md).
// ASR is scored raw through the production requestTranscription() export — correction is never mixed in.
// Summaries run through the production summarizeWithValidation(meeting, log) export on fixed transcripts.
//
// usage:
//   mise exec -- node eval/benchmark.mjs --set <testset-dir> [--manifest real/manifest.json] [--mode pending|mocked|actual]
//        [--cache <dir>] [--summary-fixtures eval/fixtures/summary-cases.json] [--out report.json] [--term X]...
//
// exact commands:
//   tests:        mise exec -- node --test eval/benchmark.test.mjs
//   pending:      T=$(mktemp -d) && ./eval/make-testset.sh "$T" && mise exec -- node eval/benchmark.mjs --set "$T" --mode pending
//   synthetic:    T=$(mktemp -d) && ./eval/make-testset.sh "$T" && C=eval/eval-bench-data/cache && \
//                 mise exec -- node eval/benchmark.mjs --set "$T" --mode actual --no-summary --cache "$C" --out eval/eval-bench-data/asr-report.json
//   rerun cheap:  mise exec -- node eval/benchmark.mjs --set "$T" --mode mocked --cache "$C"     # same responses, no new spend
//   real ASR:     cp eval/real-manifest.example.json eval/real/manifest.json  # fill in authorized recordings first
//                 mise exec -- node eval/benchmark.mjs --manifest eval/real/manifest.json --mode actual --cache "$C" --out eval/eval-bench-data/real-report.json
//   summary live: DATA_DIR=$(mktemp -d) ANTHROPIC_BASE_URL=http://127.0.0.1:3425 ANTHROPIC_API_KEY=magpie \
//                 OPENAI_BASE_URL=http://127.0.0.1:3425/v1 OPENAI_API_KEY=magpie \
//                 mise exec -- node eval/benchmark.mjs --mode actual --no-asr --out eval/eval-bench-data/summary-report.json
//                 (magpie gateway must be running on :3425; the default Opus 5.5 builtin model is used)
//
// modes:
//   pending   validate inputs only; every case reports status "pending" (no provider or LLM is contacted)
//   mocked    ASR reads cached provider responses from <cache>/<case>.json; summaries use the fixture texts.
//             Semantic validation still runs through the real validateFaithfulness.
//   actual    calls OpenRouter (production requestTranscription, Azure-pinned ZDR) and the configured LLM.
//             Costs real money; results are cached with mode 0600 so reruns can use --mode mocked.
//
// --mode actual is the only mode that contacts providers; it must be requested explicitly.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { citationsOf, validateFaithfulness } from '../faithfulness.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);

// Each term is scored independently of the aggregate hit rate.
export const REGRESSION_TERMS = ['node group', 'Argo Rollouts', 'state lock'];

// Same normalization as eval/score.py: Simplified forms that appear in the reference are unified before matching.
const T2S = Object.fromEntries([...'這從飆們順調數夠請過處後財說補費勞稅節權時確認麼還會'].map((c, i) => [c, '这从飙们顺调数够请过处后财说补费劳税节权时确认么还会'[i]]));
const S2T = Object.fromEntries(Object.entries(T2S).map(([t, s]) => [s, t]));
export const normText = s => String(s ?? '').toLowerCase().replace(/[\s\-_.,，。、:：;；!?！？"“”'()（）]/g, '');
export const normTermMatch = (full, term) => normText([...String(full)].map(c => S2T[c] ?? c).join('')).includes(normText(term));

// ---- inputs ----

export function loadTerms(file = path.join(HERE, 'terms.txt')) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
}

const probeSeconds = async file => {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return parseFloat(stdout.trim());
};

// Reference segments for the synthetic set: each l<n>.wav is padded with 0.6s trailing silence by
// make-testset.sh; speech ends 0.6s before the line end. timing mirrors eval/score.py speaker_score.
export async function syntheticCase(dir, audio, tempo, probe = probeSeconds) {
  const lines = fs.readFileSync(path.join(dir, 'lines.tsv'), 'utf8').split('\n').filter(Boolean).map(l => l.split('\t'));
  const durs = [];
  for (let i = 0; i < lines.length; i++) durs.push(await probe(path.join(dir, `l${i + 1}.wav`)));
  const voices = lines.map(([v]) => v), refs = lines.map(([, t]) => t);
  const segments = [];
  let at = 0;
  lines.forEach(([voice, text], i) => {
    const dur = durs[i] / tempo;
    segments.push({ start: at, end: at + Math.max(0, dur - 0.6 / tempo), speaker: voice, text });
    at += dur;
  });
  return { id: audio.replace(/\.mp3$/, ''), kind: 'synthetic', audio: path.join(dir, audio), tempo, voices, refs, segments, referenceText: refs.join('\n') };
}

const COVERAGE = ['mixed-language', 'overlap', 'accent-variation', 'noise'];
// Validate one authorized real-ASR case from the private manifest. Never reads audio content; duration via ffprobe.
export async function validateRealCase(c, baseDir, probe = probeSeconds) {
  const issues = [];
  const need = (ok, msg) => { if (!ok) issues.push(msg); };
  need(c && typeof c === 'object', 'case 不是物件');
  if (!c || typeof c !== 'object') return { issues };
  need(/^[a-z0-9][\w-]{0,60}$/i.test(c.id ?? ''), 'id 必須是簡單識別字（不能含路徑或個資）');
  let audio, durationSeconds;
  if (typeof c.audio !== 'string' || !c.audio || !path.resolve(baseDir, c.audio).startsWith(path.resolve(baseDir) + path.sep)) {
    issues.push('audio 必須在 manifest 目錄內');
  } else {
    try {
      const realBase = await fsp.realpath(baseDir);
      audio = await fsp.realpath(path.resolve(baseDir, c.audio));
      if (!audio.startsWith(realBase + path.sep)) {
        issues.push('audio symlink 逃逸出 manifest 目錄');
      } else if (!(await fsp.stat(audio)).isFile()) {
        issues.push('audio 必須是一般檔案');
      } else {
        durationSeconds = await probe(audio);
        need(Number.isFinite(durationSeconds), '無法用 ffprobe 讀取音訊長度');
        if (Number.isFinite(durationSeconds)) need(durationSeconds >= 1800 && durationSeconds <= 7200, '長度不在 30–120 分鐘');
      }
    } catch {
      issues.push('audio 檔案無法讀取或無法探測長度');
    }
  }
  const cov = Array.isArray(c.coverage) ? c.coverage : [];
  for (const label of COVERAGE) need(cov.includes(label), `coverage 缺少 ${label}`);
  const ref = c.reference ?? {};
  const segs = Array.isArray(ref.segments) ? ref.segments : [];
  need(segs.length > 0, 'reference.segments 需要人工標註的逐字稿和講者');
  for (const [i, s] of segs.entries()) {
    need(Number.isFinite(s?.start) && Number.isFinite(s?.end) && s.start >= 0 && s.end > s.start
      && (!Number.isFinite(durationSeconds) || s.end <= durationSeconds), `reference.segments[${i}] 時間無效`);
    if (!s) continue;
    need(typeof s.speaker === 'string' && s.speaker.trim(), `reference.segments[${i}] 需要標記講者`);
    need(typeof s.text === 'string' && s.text.trim(), `reference.segments[${i}] 需要文字`);
  }
  const provider = c.authorizedProvider ?? {};
  need(provider.zdr === true, 'authorizedProvider.zdr 必須是 true');
  need(JSON.stringify(provider.only ?? []) === JSON.stringify(['azure']), 'authorizedProvider.only 必須是 ["azure"]（釘住 Azure，不許 fallback）');
  need(provider.allow_fallbacks === false, 'authorizedProvider.allow_fallbacks 必須是 false');
  need(typeof c.approval === 'string' && /\S/.test(c.approval) && /(ticket|approval|批准|授權|同意|\bV1E-\d+|https?:\/\/)/i.test(c.approval),
    '需要 approval 欄位註明明確授權依據（ticket 代號、連結或批准紀錄）；private 錄音沒有授權依據不得送供應商');
  return { issues, case: { id: c.id, audio, durationSeconds, needsMp3: !/\.mp3$/i.test(audio ?? ''),
    kind: 'real', segments: segs, referenceText: segs.map(s => s?.text).join('\n') } };
}

export async function loadManifest(file, probe = probeSeconds) {
  const m = JSON.parse(await fsp.readFile(file, 'utf8'));
  const baseDir = path.dirname(path.resolve(file));
  const out = [];
  for (const c of m.cases ?? []) out.push(await validateRealCase(c, baseDir, probe));
  return out;
}

// ---- scoring (ASR raw output; no correction anywhere in this file) ----

export function scoreAsr(tc, hyp, terms, regressionTerms = REGRESSION_TERMS) {
  const text = hyp.segments.map(s => s.text).join('\n');
  const present = terms.filter(t => normTermMatch(text, t));
  const perTerm = regressionTerms.map(t => ({ term: t, hit: normTermMatch(text, t), inReference: normTermMatch(tc.referenceText, t) }));
  const missingRegression = perTerm.filter(x => x.inReference && !x.hit).map(x => x.term);
  const simplified = [...text].filter(c => Object.values(T2S).includes(c)).length;
  return {
    termsFound: present.length, termsTotal: terms.length, missedTerms: terms.filter(t => !present.includes(t)),
    regression: perTerm, regressionOk: missingRegression.length === 0, missingRegression,
    simplifiedChars: simplified,
    costUsd: hyp.costUsd ?? null, ms: hyp.ms ?? null, audioSeconds: hyp.audioSeconds ?? null,
  };
}

// Speaker accuracy through the production implementation; needs server.js (faithfulness.js must exist for the import).
async function production() {
  const server = await import('../server.js');
  return {
    speakerAccuracy: server.speakerAccuracy, cer: server.cer, requestTranscription: server.requestTranscription,
    summarizeWithValidation: server.summarizeWithValidation,
    validateFaithfulness,
  };
}

// ---- summary fixtures: static checks independent of the ASR stage ----

const REQUIRED_HEADINGS = ['## 摘要', '## 重點', '## 決策', '## 待辦事項'];
export function staticCategories(summary, transcript) {
  const nSegs = transcript.segments.length;
  const headings = Object.fromEntries(REQUIRED_HEADINGS.map(h => [h, summary.includes(h)]));
  const citations = [];
  let inList = false;
  for (const line of summary.split('\n')) {
    if (/^## /.test(line)) inList = /^## (重點|決策|待辦事項)/.test(line);
    else if (inList && /^\s*[-*]/.test(line)) {
      if (/^\s*[-*]\s*(?:無|沒有|none|n\/a)[.。]?\s*$/i.test(line)) continue;
      const nums = citationsOf(line);
      citations.push({ line: line.slice(0, 60), cited: nums.length > 0, inRange: nums.every(n => n >= 1 && n <= nSegs) });
    }
  }
  return {
    headings: { ok: Object.values(headings).every(Boolean), missing: REQUIRED_HEADINGS.filter(h => !headings[h]) },
    citations: { ok: citations.length > 0 && citations.every(c => c.cited && c.inRange), lines: citations.length, uncited: citations.filter(c => !c.cited).length, outOfRange: citations.filter(c => c.cited && !c.inRange).length },
  };
}

// Hand-labeled claims in the fixture: every `required` substring must appear, every `forbidden` substring must not.
export function staticClaims(summary, claims) {
  const norm = s => String(s).replace(/\*\*(.+?)\*\*/g, '$1');
  const text = norm(summary);
  return claims.map(c => ({
    id: c.id, kind: c.kind,
    requiredMissing: (c.required ?? []).filter(item => !(Array.isArray(item) ? item : [item]).some(x => text.includes(x))),
    forbiddenPresent: (c.forbidden ?? []).filter(x => text.includes(x)),
  })).map(r => ({ ...r, ok: r.requiredMissing.length === 0 && r.forbiddenPresent.length === 0 }));
}

// Adapter over the validateFaithfulness contract: { status: pass|review|unavailable, findings:[{category,claim,citations,detail}], claims:[...] }.
// 'review' means parseable claims with findings; 'unavailable' means nothing parseable (a harness failure, not a pass).
export function validationReport(validation, expect = {}) {
  if (validation == null) return { status: 'pending', reason: 'validateFaithfulness 尚未提供（faithfulness.js 尚未合併）' };
  const findings = Array.isArray(validation.findings) ? validation.findings : [];
  const status = validation.status ?? 'unavailable';
  const pass = status === 'pass';
  const cats = findings.map(f => f.category);
  const expectedKinds = expect.flagKinds ?? [];
  return {
    status: 'done', validatorStatus: status, pass, issueCount: findings.length, claimCount: (validation.claims ?? []).length,
    ...(validation.reason && { validatorReason: validation.reason }),
    issues: findings.slice(0, 20).map(f => ({ kind: f.category ?? 'unknown', claim: String(f.claim ?? '').slice(0, 120), citations: f.citations ?? [], detail: String(f.detail ?? '').slice(0, 200) })),
    expectationOk: status === 'unavailable' ? expect.verdict === 'unavailable'
      : expect.verdict === 'pass' ? pass && findings.length === 0
      : expectedKinds.length ? expectedKinds.every(k => cats.includes(k)) : findings.length > 0,
  };
}

// ---- aggregation ----

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(p / 100 * sorted.length) - 1)];
}

// cost/p50/p95 with sample counts, grouped by stage × status — actual/mocked/pending never mix.
export function aggregate(records) {
  const groups = new Map();
  for (const r of records) {
    const key = `${r.stage}:${r.status}`;
    const g = groups.get(key) ?? { stage: r.stage, status: r.status, samples: 0, costUsd: 0, costSamples: 0, ms: [], errors: 0 };
    g.samples++;
    if (r.error) g.errors++;
    if (Number.isFinite(r.costUsd)) { g.costUsd += r.costUsd; g.costSamples++; }
    if (Number.isFinite(r.ms)) g.ms.push(r.ms);
    groups.set(key, g);
  }
  return [...groups.values()].map(g => ({
    stage: g.stage, status: g.status, samples: g.samples, errors: g.errors,
    costUsd: g.costSamples ? Math.round(g.costUsd * 1e6) / 1e6 : null, costSamples: g.costSamples,
    p50ms: percentile([...g.ms].sort((a, b) => a - b), 50), p95ms: percentile([...g.ms].sort((a, b) => a - b), 95),
  }));
}

// ---- CLI ----

function parseArgs(argv) {
  const args = { mode: 'pending', terms: [], cache: null, out: null, set: null, manifest: null, fixtures: path.join(HERE, 'fixtures', 'summary-cases.json'), summary: true, asr: true };
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--mode') args.mode = argv[++i];
    else if (v === '--set') args.set = argv[++i];
    else if (v === '--manifest') args.manifest = argv[++i];
    else if (v === '--cache') args.cache = argv[++i];
    else if (v === '--out') args.out = argv[++i];
    else if (v === '--term') args.terms.push(argv[++i]);
    else if (v === '--summary-fixtures') args.fixtures = argv[++i];
    else if (v === '--no-summary') args.summary = false;
    else if (v === '--no-asr') args.asr = false;
    else throw new Error(`未知參數 ${v}`);
  }
  if (!['pending', 'mocked', 'actual'].includes(args.mode)) throw new Error('--mode 必須是 pending|mocked|actual');
  return args;
}

export async function run(args, deps = {}) {
  const prod = deps.production ?? await production().catch(e => ({ importError: String(e.message ?? e) }));
  const regressionTerms = args.terms.length ? args.terms : REGRESSION_TERMS;
  const records = [], asrCases = [], summaryCases = [];
  const terms = loadTerms();

  if (args.asr) {
    const cases = [];
    if (args.set) {
      cases.push(await syntheticCase(args.set, 'meeting.mp3', 1.0), await syntheticCase(args.set, 'meeting-hard.mp3', 1.15));
    }
    let manifestIssues = [];
    if (args.manifest) {
      for (const r of await loadManifest(args.manifest)) {
        if (r.issues.length) manifestIssues.push({ id: r.case?.id ?? c0id(r), issues: r.issues });
        else cases.push(r.case);
      }
    }
    for (const tc of cases) {
      const base = { stage: 'asr', case: tc.id, kind: tc.kind };
      if (args.mode === 'pending') {
        asrCases.push({ ...base, status: 'pending', note: '未執行：pending 模式不呼叫任何供應商' });
        records.push({ ...base, status: 'pending' });
        continue;
      }
      if (prod.importError) {
        asrCases.push({ ...base, status: 'pending', note: `server.js 無法載入：${prod.importError}` });
        records.push({ ...base, status: 'pending', error: true });
        continue;
      }
      const cacheFile = args.cache && path.join(args.cache, `${tc.id}.json`);
      try {
        let hyp, status = args.mode;
        if (args.mode === 'mocked') {
          if (!cacheFile || !fs.existsSync(cacheFile)) throw new Error(`缺少快取 ${cacheFile ?? '(未指定 --cache)'}`);
          hyp = JSON.parse(await fsp.readFile(cacheFile, 'utf8'));
        } else {
          const log = [];
          let audio;
          if (tc.needsMp3) {
            const convDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'bench-audio-'));
            const mp3 = path.join(convDir, 'upload.mp3');
            try {
              await exec('ffmpeg', ['-y', '-loglevel', 'error', '-i', tc.audio, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '48k', mp3], { timeout: 120_000 });
              audio = await fsp.readFile(mp3);
            } finally {
              await fsp.rm(convDir, { recursive: true, force: true });
            }
          } else {
            audio = await fsp.readFile(tc.audio);
          }
          hyp = await prod.requestTranscription(audio, 'zh-TW', terms, log);
          hyp.ms = log.find(e => e.kind === 'transcribe')?.ms;
          // private recordings must never land in a world-readable file: cache and report stay owner-only
          if (cacheFile) { await fsp.mkdir(path.dirname(cacheFile), { recursive: true }); await fsp.writeFile(cacheFile, JSON.stringify(hyp), { mode: 0o600 }); }
        }
        const spk = tc.segments.length && prod.speakerAccuracy
          ? prod.speakerAccuracy(tc.segments, hyp.segments.map(s => ({ ...s, speaker: String(s.speaker) }))) : null;
        const cerPct = prod.cer ? Math.round(prod.cer(tc.referenceText, hyp.segments.map(s => s.text).join('\n')) * 1000) / 10 : null;
        asrCases.push({ ...base, status, ...scoreAsr(tc, hyp, terms, regressionTerms), cerPct, speaker: spk });
        records.push({ ...base, status, costUsd: hyp.costUsd, ms: hyp.ms });
      } catch (e) {
        asrCases.push({ ...base, status: 'error', error: String(e.message ?? e).slice(0, 200) });
        records.push({ ...base, status: args.mode, error: true });
      }
    }
    if (manifestIssues.length) asrCases.push({ stage: 'asr', case: '(manifest)', status: 'error', error: 'manifest 驗證失敗', manifestIssues });
  }

  if (args.summary) {
    const fx = JSON.parse(await fsp.readFile(args.fixtures, 'utf8'));
    // negative cases exist only to prove the validator catches fabrication; a live model must never be graded against them
    const cases = args.mode === 'actual' ? fx.cases.filter(tc => (tc.expect?.verdict ?? 'pass') === 'pass') : fx.cases;
    for (const tc of cases) {
      const base = { stage: 'summary', case: tc.id, kind: 'fixture' };
      const transcript = fx.transcripts[tc.transcript];
      if (!transcript) { summaryCases.push({ ...base, status: 'error', error: `未知 transcript ${tc.transcript}` }); continue; }
      const record = { ...base, status: args.mode };
      try {
        const statics = { categories: staticCategories(tc.summary, transcript), claims: staticClaims(tc.summary, tc.claims ?? []) };
        let validation = null, costUsd = null, ms = null, summary = tc.summary;
        if (args.mode === 'actual' && !prod.importError) {
          if (!prod.summarizeWithValidation) throw new Error('server.js 尚未匯出 summarizeWithValidation（等 main 合併）');
          const log = [];
          // actual mode grades the model-generated summary; the fixture sample text is only the ASR-independent input expectation
          const result = await prod.summarizeWithValidation({ ...transcript, template: transcript.template ?? 'auto' }, log);
          summary = result.summary; validation = result.validation;
          const use = log.filter(e => e.kind === 'summary');
          costUsd = use.reduce((a, e) => a + (e.costUsd ?? 0), 0) || null;
          ms = use.reduce((a, e) => a + (e.ms ?? 0), 0) || null;
          statics.categories = staticCategories(summary, transcript);
          statics.claims = staticClaims(summary, tc.claims ?? []);
          if (!validation || validation.status === 'unavailable') throw new Error(`語意驗證不可用：${validation?.reason ?? '無 validation'}；actual 模式不得靜默通過`);
        } else if (args.mode === 'mocked' && prod.validateFaithfulness) {
          validation = prod.validateFaithfulness(summary, transcript.segments, transcript.speakers ?? {});
        } else if (args.mode !== 'pending' && prod.importError) {
          validation = null;
        }
        const vr = validationReport(validation, tc.expect ?? {});
        summaryCases.push({ ...base, status: args.mode, validation: vr, static: statics, costUsd, ms });
        Object.assign(record, { costUsd, ms, error: vr.status === 'done' && !vr.expectationOk || undefined });
        if (args.mode !== 'pending' && vr.status === 'pending') record.error = true;
      } catch (e) {
        summaryCases.push({ ...base, status: 'error', error: String(e.message ?? e).slice(0, 200) });
        record.error = true;
      }
      records.push(record);
    }
  }

  const report = {
    generatedAt: new Date().toISOString(), mode: args.mode, regressionTerms,
    note: 'ASR 是未校對的原始輸出（production requestTranscription，Azure ZDR 固定路由）；摘要走 production summarizeWithValidation。pending/mocked/actual 永不合併計算。',
    aggregates: aggregate(records), asr: asrCases, summary: summaryCases,
  };
  report.failures = [
    ...report.asr.filter(c => c.status === 'error').map(c => `asr ${c.case}: ${c.error}`),
    ...report.asr.filter(c => c.status === 'actual' || c.status === 'mocked').filter(c => c.regression && !c.regressionOk).map(c => `asr ${c.case}: regression terms missing ${c.missingRegression.join('、')}`),
    ...report.summary.filter(c => c.status === 'error').map(c => `summary ${c.case}: ${c.error}`),
    ...report.summary.filter(c => c.validation?.status === 'done' && !c.validation.expectationOk).map(c => `summary ${c.case}: validation expectation failed`),
    ...report.summary.filter(c => c.status === 'actual' && c.static && (!c.static.categories.headings.ok
      || !c.static.categories.citations.ok || c.static.claims.some(item => !item.ok))).map(c => `summary ${c.case}: reference checks failed`),
    ...report.summary.filter(c => c.validation?.status === 'pending' && args.mode !== 'pending').map(c => `summary ${c.case}: semantic validation unavailable`),
  ];
  report.ok = report.failures.length === 0;
  if (args.out) await fsp.writeFile(args.out, JSON.stringify(report, null, 2), { mode: 0o600 });
  return report;
}

function c0id(r) { return r?.case?.audio ? path.basename(r.case.audio) : '(unknown)'; }

export function formatReport(report) {
  const lines = [`benchmark mode=${report.mode} at ${report.generatedAt}`];
  for (const a of report.aggregates) {
    lines.push(`  ${a.stage}/${a.status}: n=${a.samples} errors=${a.errors} cost=${a.costUsd == null ? '—' : '$' + a.costUsd} (n=${a.costSamples}) p50=${a.p50ms ?? '—'}ms p95=${a.p95ms ?? '—'}ms`);
  }
  for (const c of report.asr) {
    if (c.status === 'error') { lines.push(`  asr ${c.case}: ERROR ${c.error}`); continue; }
    if (c.status === 'pending') { lines.push(`  asr ${c.case}: pending${c.note ? ` (${c.note})` : ''}`); continue; }
    lines.push(`  asr ${c.case}: terms ${c.termsFound}/${c.termsTotal} regression[${c.regression.map(r => `${r.term}:${r.hit ? 'ok' : 'MISS'}`).join(' ')}] cer=${c.cerPct}% speaker=${c.speaker?.accuracy ?? '—'}% simplified=${c.simplifiedChars} cost=${c.costUsd == null ? '—' : '$' + c.costUsd}`);
  }
  for (const c of report.summary) {
    if (c.status === 'error') { lines.push(`  summary ${c.case}: ERROR ${c.error}`); continue; }
    const v = c.validation;
    lines.push(`  summary ${c.case}: validation=${v.status}${v.status === 'done' ? ` pass=${v.pass} issues=${v.issueCount} expectation=${v.expectationOk ? 'ok' : 'FAIL'}` : ''} static headings=${c.static.categories.headings.ok ? 'ok' : 'MISSING'} citations=${c.static.categories.citations.ok ? 'ok' : 'BAD'} claims=${c.static.claims.every(x => x.ok) ? 'ok' : 'FAIL'}`);
  }
  return lines.join('\n');
}

if (import.meta.main) {
  const args = parseArgs(process.argv);
  run(args).then(report => {
    console.log(formatReport(report));
    if (args.out) console.log(`report written: ${args.out}`);
    if (report.failures.length) {
      console.error(`FAILURES:\n  ${report.failures.join('\n  ')}`);
      process.exit(1);
    }
    if (report.mode === 'pending') console.log('pending run: nothing executed; no pass implied');
  }).catch(e => { console.error(`benchmark failed: ${e.message}`); process.exit(1); });
}
