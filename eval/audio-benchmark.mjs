#!/usr/bin/env node
// Audio Faithfulness benchmark — separate from the ASR Accuracy benchmark (eval/benchmark.mjs) and from
// transcript/evidence evaluation. Every result carries provenance PASS / FAIL / PENDING / SIMULATED:
//   PASS/FAIL    a real artifact (archived capture or verifier output) was examined
//   SIMULATED    the verdict came from injected fixture deps, not from verifyMeetingAudio itself
//   PENDING      input missing, audio-verification.js not merged, or corpus not opted in — no pass implied
//
// verification engine: verifyMeetingAudio receives deps.requestAudioVerification — the callback
// Main exposes in server.js (secondary MAI 2 pass over OpenRouter, Azure-only ZDR). Local Whisper stays
// research-only and is not required by this harness. Actual secondary verification needs explicit
// authorization for the separate real model, in addition to the primary transcription approval.
//
// usage:
//   mise exec -- node eval/audio-benchmark.mjs --capture-diff eval/fixtures/capture-diff-cases.json [--out report.json]
//   mise exec -- node eval/audio-benchmark.mjs --verify-dir data [--audio-file PATH] [--mode pending|actual]
//   mise exec -- node eval/audio-benchmark.mjs --verify-meeting <dir-with-meeting.json> [--audio-file PATH]
//   mise exec -- node eval/audio-benchmark.mjs --preflight eval/real/corpus-manifest.json
//
// exact commands (offline by default; --mode actual is the only mode that contacts providers, through
// the verifyMeetingAudio engine callback — this harness never calls a provider directly):
//   tests:       mise exec -- node --test eval/audio-benchmark.test.mjs
//   capture:     mise exec -- node eval/audio-benchmark.mjs --capture-diff eval/fixtures/capture-diff-cases.json
//   verify:      mise exec -- node eval/audio-benchmark.mjs --verify-fixtures eval/fixtures/verify-cases.json --simulated
//   archives:    mise exec -- node eval/audio-benchmark.mjs --verify-dir data        # PENDING until audio-verification.js lands
//   actual:      mise exec -- node eval/audio-benchmark.mjs --verify-dir <authorized-corpus> --mode actual \
//                --corpus-manifest eval/real/corpus-manifest.json --secondary-approval 'V1E-… 批准'
//                # needs server.js export requestAudioVerification + run-level approval string AND
//                # per-record consent: the manifest must be optedIn, and every section file must match a
//                # manifest case by realpath + SHA256 with unexpired explicit secondaryVerification consent
//                # (azure-only ZDR, no fallbacks). Any fault stops before the engine runs — no network.
//   preflight:   cp eval/real-corpus-manifest.example.json eval/real/corpus-manifest.json  # fill authorized corpus first
//                mise exec -- node eval/audio-benchmark.mjs --preflight eval/real/corpus-manifest.json
//
// raw transcripts never print by default; --include-raw adds per-segment text to the JSON report only.
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { normText, normTermMatch, aggregate } from './benchmark.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const exec = promisify(execFile);

// ---- secondary consent grant (per-record; the CLI --secondary-approval string alone never authorizes) ----
// mode actual wires a REAL provider callback. Before any network happens, every section file the engine
// may clip from must be covered by an opted-in corpus-manifest case whose resolved file matches the section
// file exactly (realpath + SHA256) and whose consent explicitly approves secondary verification on
// azure-only ZDR with no fallbacks, unexpired. The approval string is still required — it is the operator's
// run-level acknowledgement, not the per-record grant.

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

const datedSecondaryConsent = consent => typeof consent?.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(consent.expires)
  && Number.isFinite(Date.parse(consent.expires)) && consentIssues(consent).length === 0;

function consentIssues(consent) {
  const out = [];
  if (!(typeof consent?.record === 'string' && /(ticket|approval|批准|授權|同意|\bV1E-\d+|https?:\/\/)/i.test(consent.record ?? '')))
    out.push('consent.record 需要明確授權依據（ticket、連結或批准紀錄）');
  if (!(typeof consent?.scope === 'string' && consent.scope.includes('azure'))) out.push('consent.scope 必須明示 Azure ZDR 範圍');
  if (consent?.secondaryVerification !== true) out.push('consent.secondaryVerification 必須是 true：二次驗證是另一個真實模型請求，需要獨立同意');
  if (!(consent?.expires == null || (typeof consent.expires === 'string' && consent.expires >= new Date().toISOString().slice(0, 10))))
    out.push('consent.expires 已過期或格式不是日期');
  return out;
}

// Validate the consent grant for every section file of a meeting dir against the manifest.
// Returns [] when granted; otherwise the fault list — caller must treat any fault as fatal before the network.
export async function secondaryGrantIssues(manifestFile, meetingDir, sections) {
  let manifest;
  try {
    manifest = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
  } catch {
    return [`無法讀取 corpus manifest：${manifestFile}`];
  }
  if (manifest.optedIn !== true) return ['corpus manifest optedIn 不是 true：整個語料庫未批准'];
  const cases = Array.isArray(manifest.cases) ? manifest.cases : [];
  const baseDir = path.dirname(path.resolve(manifestFile));
  const faults = [];
  for (const section of sections) {
    const sectionPath = path.resolve(meetingDir, section.file);
    const real = await fsp.realpath(sectionPath).catch(() => null);
    if (!real) { faults.push(`section ${section.id ?? section.file} 音訊檔不存在或無法讀取`); continue; }
    const hash = await sha256File(real);
    let fileMatch = null, hashMismatch = false;
    for (const c of cases) {
      if (typeof c?.audio !== 'string' || !c.audio) continue;
      const caseReal = await fsp.realpath(path.resolve(baseDir, c.audio)).catch(() => null);
      if (caseReal !== real) continue;
      if (typeof c.sha256 !== 'string' || c.sha256.toLowerCase() !== hash) { hashMismatch = true; continue; }
      fileMatch = fileMatch ?? c;
      if (datedSecondaryConsent(c.consent) && c.authorizedProvider?.zdr === true &&
          JSON.stringify(c.authorizedProvider?.only ?? []) === JSON.stringify(['azure']) &&
          c.authorizedProvider?.allow_fallbacks === false) { fileMatch = c; break; }
    }
    if (!fileMatch) {
      faults.push(hashMismatch
        ? `section ${section.id ?? section.file} 的 SHA256 與 manifest 記錄不符（檔案在同意後被改動）`
        : `section ${section.id ?? section.file} 沒有 manifest case 的 realpath/SHA256 相符記錄`);
      continue;
    }
    for (const ci of consentIssues(fileMatch.consent)) faults.push(`case ${fileMatch.id ?? '?'}：${ci}`);
    if (!datedSecondaryConsent(fileMatch.consent)) faults.push(`case ${fileMatch.id ?? '?'}：二次 ASR 需要明確的有效期限與用途`);
    const p = fileMatch.authorizedProvider ?? {};
    if (!(p.zdr === true && JSON.stringify(p.only ?? []) === JSON.stringify(['azure']) && p.allow_fallbacks === false))
      faults.push(`case ${fileMatch.id ?? '?'}：authorizedProvider 必須是 azure-only ZDR 且禁止 fallback`);
  }
  return faults;
}

// ---- capture comparison (transcript evaluation; ASR accuracy stays in benchmark.mjs) ----

// Archived meeting.json segments carry both corrected `text` and uncorrected `raw`.
export function segmentStages(segments) {
  const raw = (segments ?? []).map(s => String(s?.raw ?? s?.text ?? '')).join('\n');
  const corrected = (segments ?? []).map(s => String(s?.text ?? '')).join('\n');
  return { raw, normalized: raw, corrected };
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const x = [...a], y = [...b];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length];
}

// Three-stage metrics for one stage name: char edits, length, and explicit term presence.
// Terminology gates are scored at every stage independently — correction must not hide a raw-stage regression.
function stageMetrics(text, terms) {
  const norm = normText(text);
  return { chars: [...text].length, normalizedChars: norm.length,
    terms: terms.map(t => ({ term: t, present: normTermMatch(text, t) })) };
}

// Compare two archived captures of the same meeting pipeline stage. Inputs are plain meeting JSON data
// (from meeting.json or an archived run JSON) or fixture literals — no audio is read.
export function diffCaptures(phase1, phase2, regression = {}) {
  const terms = regression.terms ?? [];
  const out = { stages: {}, explicit: [] };
  for (const stage of ['raw', 'normalized', 'corrected']) {
    const a = phase1.stages[stage] ?? '', b = phase2.stages[stage] ?? '';
    const na = normText(a), nb = normText(b);
    out.stages[stage] = {
      edits: levenshtein(na, nb), identical: na === nb,
      phase1: stageMetrics(a, terms), phase2: stageMetrics(b, terms),
    };
  }
  // Explicit regression checks — each carries its own pass/fail, independent of any aggregate gate:
  //   上游都: the corrected EKS sentence must not pick up a spurious 「都」 that ASR mishearing feeds the summary
  //   refreshTokenRecovery: the OAuth refresh token recovery instruction must survive into the corrected stage
  if (regression.eksSentence) {
    const sentence = regression.eksSentence;
    const corrected = phase2.stages.corrected ?? '';
    // Anchor on the sentence edges, not an exact match: the mishearing inserts characters into the
    // sentence itself, so indexOf(sentence) fails precisely in the case this check must catch.
    const head = sentence.slice(0, Math.min(12, Math.ceil(sentence.length / 2)));
    const tail = sentence.slice(-Math.min(8, Math.floor(sentence.length / 2)));
    const hi = corrected.indexOf(head), ti = hi < 0 ? -1 : corrected.indexOf(tail, hi);
    if (hi < 0 || ti < 0) {
      out.explicit.push({ id: 'eks-upstream-dou', expect: 'corrected stage keeps the EKS sentence without a spurious 都 nearby',
        pass: false, detail: '句子不存在於 corrected stage' });
    } else {
      const span = corrected.slice(hi, ti + tail.length);
      const expectedDou = (sentence.match(/都/g) ?? []).length;
      const actualDou = (span.match(/都/g) ?? []).length;
      const spurious = actualDou > expectedDou;
      out.explicit.push({ id: 'eks-upstream-dou', expect: 'corrected stage keeps the EKS sentence without a spurious 都 nearby',
        pass: !spurious, detail: spurious ? '句子內出現額外的「都」（誤聽帶入）' : 'ok' });
    }
  }
  if (regression.refreshTokenSentence) {
    const present = normTermMatch(phase2.stages.corrected ?? '', regression.refreshTokenSentence);
    const rawPresent = normTermMatch(phase2.stages.raw ?? '', regression.refreshTokenSentence);
    out.explicit.push({ id: 'refresh-token-recovery', expect: 'refresh token 恢復句在 corrected stage 保留',
      pass: present, detail: present ? 'ok' : rawPresent ? 'raw 有但 corrected 遺失（校對誤刪）' : 'raw 與 corrected 都缺' });
  }
  return out;
}

export function loadCapture(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  // meeting.json shape: { segments: [{raw, text, ...}] } — or a fixture with explicit stages
  if (Array.isArray(data.segments)) return { source: file, stages: segmentStages(data.segments) };
  if (data.stages) return { source: file, stages: data.stages };
  throw new Error(`${file} 既不是 meeting.json 也不是含 stages 的 capture fixture`);
}

export async function runCaptureDiff(fixturesFile) {
  const fx = JSON.parse(await fsp.readFile(fixturesFile, 'utf8'));
  const cases = [];
  for (const c of fx.cases ?? []) {
    const base = { case: c.id, phase: c.phases ?? 'phase1-vs-phase2' };
    try {
      const p1 = c.phase1Inline ? { source: '(inline)', stages: c.phase1Inline } : loadCapture(path.resolve(path.dirname(fixturesFile), c.phase1));
      const p2 = c.phase2Inline ? { source: '(inline)', stages: c.phase2Inline } : loadCapture(path.resolve(path.dirname(fixturesFile), c.phase2));
      const diff = diffCaptures(p1, p2, c.regression ?? {});
      const termMisses = [];
      for (const [stage, s] of Object.entries(diff.stages)) {
        for (const t of s.phase2.terms) if (!t.present) termMisses.push(`${stage}:${t.term}`);
      }
      const explicitFails = diff.explicit.filter(e => !e.pass);
      cases.push({ ...base, provenance: explicitFails.length || termMisses.length ? 'FAIL' : 'PASS',
        identical: Object.fromEntries(Object.entries(diff.stages).map(([k, v]) => [k, v.identical])),
        edits: Object.fromEntries(Object.entries(diff.stages).map(([k, v]) => [k, v.edits])),
        explicit: diff.explicit, termMisses });
    } catch (e) {
      cases.push({ ...base, provenance: 'PENDING', note: String(e.message ?? e).slice(0, 200) });
    }
  }
  return cases;
}

// ---- evidence verification harness (audio-verification.js contract) ----
// The harness only records verdicts; it never produces evidence itself. With injected deps the evidence is
// fixture data and the whole case is SIMULATED. With the merged module the verdict is real — PASS/FAIL.

// Contract of the merged audio-verification.js:
//   status: agreement | not_required | needs_review | pending | invalid_input
//   targets: [{index, sectionId, start, end, status: agreement|needs_review|pending|invalid, agreement, mismatches[], evidence}]
//   evidence entries: {index, start, end, primary, secondary, diffs[], provenance} — verbatim review material
export function validateVerifierResult(result) {
  const issues = [];
  if (!result || typeof result !== 'object') return ['結果不是物件'];
  if (!['agreement', 'not_required', 'needs_review', 'pending', 'invalid_input'].includes(result.status)) {
    issues.push(`status 必須是 agreement|not_required|needs_review|pending|invalid_input，收到 ${result.status}`);
  }
  if (!Array.isArray(result.targets)) issues.push('targets 必須是陣列');
  if (!Array.isArray(result.evidence)) issues.push('evidence 必須是陣列');
  if (!result.summary || typeof result.summary !== 'object') issues.push('缺 summary');
  for (const [i, t] of (result.targets ?? []).entries()) {
    if (!Number.isFinite(t?.start) || !Number.isFinite(t?.end) || t.end <= t.start) issues.push(`targets[${i}] 時間無效`);
    if (!['agreement', 'needs_review', 'pending', 'invalid'].includes(t?.status)) issues.push(`targets[${i}] status 無效：${t?.status}`);
    if (typeof t?.agreement !== 'boolean') issues.push(`targets[${i}] 缺 agreement 布林值`);
  }
  for (const [i, e] of (result.evidence ?? []).entries()) {
    if (typeof e?.primary !== 'string') issues.push(`evidence[${i}] 缺 primary（原逐字稿）`);
    if (typeof e?.start !== 'number' || typeof e?.end !== 'number') issues.push(`evidence[${i}] 缺時間`);
  }
  return issues;
}

async function loadVerifier() {
  try {
    const mod = await import('../audio-verification.js');
    if (typeof mod.verifyMeetingAudio !== 'function') return { error: 'audio-verification.js 未匯出 verifyMeetingAudio' };
    return { verifyMeetingAudio: mod.verifyMeetingAudio };
  } catch (e) {
    return { error: `audio-verification.js 尚未合併：${e.code === 'ERR_MODULE_NOT_FOUND' ? '模組不存在' : e.message}` };
  }
}

const probeSeconds = async file => {
  const { stdout } = await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]);
  return parseFloat(stdout.trim());
};

// Build the verifyMeetingAudio input from a meeting directory. Audio paths are parameters, never hardcoded:
// /tmp fixture paths from other machines will not exist here — pass --audio-file or let the file field resolve.
export async function verificationInput(meetingDir, opts = {}) {
  const file = path.join(meetingDir, 'meeting.json');
  const m = JSON.parse(await fsp.readFile(file, 'utf8'));
  const segments = Array.isArray(m.segments) ? m.segments : [];
  if (!segments.length) throw new Error(`${file} 沒有 segments`);
  let audioFile = opts.audioFile ?? (m.file ? path.join(meetingDir, m.file) : null);
  const audio = { available: false, path: audioFile ?? null, durationSeconds: null };
  if (audioFile) {
    try {
      if (fs.existsSync(audioFile)) {
        audio.available = true;
        audio.durationSeconds = await probeSeconds(audioFile).catch(() => null);
      }
    } catch { /* stays unavailable */ }
  }
  // The engine clips audio from section.file inside the directory. Archived meetings predate sections:
  // synthesize one section from the meeting file so the contract input is complete. --audio-file renames
  // the section file accordingly (copying it into the directory is the caller's job).
  let sections = Array.isArray(m.sections) ? m.sections.filter(s => typeof s?.file === 'string') : [];
  if (!sections.length && audioFile) sections = [{ id: 'main', file: path.basename(audioFile) }];
  return {
    input: { segments, sections, directory: meetingDir,
      lang: m.lang ?? m.language ?? 'zh-TW', speakers: m.speakers ?? {} },
    meeting: { id: m.id ?? path.basename(meetingDir), title: m.title ?? null, status: m.status ?? null },
    audio,
  };
}

// One verification case. With deps.verifyMeetingAudio injected the outcome is fixture-driven → SIMULATED.
// With the merged module the outcome is the contract verdict itself. Engine deps wiring:
//   engineDeps.transcribeClip = (audio, {lang}) => requestAudioVerification(audio, lang, log)
//   — requestAudioVerification is the server.js export (secondary MAI 2, OpenRouter Azure-only ZDR).
//   The harness never calls it directly; it only hands the instrumented callback to verifyMeetingAudio.
// mode actual is the only mode that wires the callback, and then only with a separate explicit approval
// for the real secondary model (on top of the primary transcription approval).
// Provenance for real runs: PASS = engine completed pass/needs_review with substantive evidence;
// FAIL = provider error or broken contract; the quality verdict (agree/disagree mix) is reported separately.
export async function verifyCase(meetingDir, opts = {}) {
  const base = { directory: meetingDir };
  let built;
  try {
    built = await verificationInput(meetingDir, opts);
  } catch (e) {
    return { ...base, provenance: 'PENDING', note: String(e.message ?? e).slice(0, 200) };
  }
  if (opts.requireAudio !== false && !built.audio.available) {
    return { ...base, meeting: built.meeting, provenance: 'PENDING',
      note: `音訊不存在：${built.audio.path ?? '(meeting.json 無 file 欄位)'}；/tmp 歷史路徑在其他機器會遺失，用 --audio-file 指定` };
  }
  // approval gate first: actual mode without separate secondary approval never even loads the engine
  const approval = String(opts.secondaryApproval ?? '').trim();
  if (opts.mode === 'actual' && !/(ticket|approval|批准|授權|同意|\bV1E-\d+|https?:\/\/)/i.test(approval)) {
    return { ...base, meeting: built.meeting, provenance: 'PENDING',
      note: 'mode actual 需要 --secondary-approval 明示授權（獨立於主要轉錄批准的二次模型批准）' };
  }
  // consent gate second, still before the engine runs: actual mode requires an opted-in corpus manifest
  // covering EVERY section file by realpath + SHA256, with unexpired explicit secondary verification consent
  // (azure-only ZDR, no fallbacks). Any fault stops here — no engine run, no network.
  if (opts.mode === 'actual') {
    if (!opts.corpusManifest) {
      return { ...base, meeting: built.meeting, provenance: 'PENDING',
        note: 'mode actual 需要 --corpus-manifest 指向 opted-in 語料清單；--secondary-approval 字串本身不是逐筆授權' };
    }
    const grantFaults = await secondaryGrantIssues(opts.corpusManifest, meetingDir, built.input.sections);
    if (grantFaults.length) {
      return { ...base, meeting: built.meeting, provenance: 'PENDING',
        note: `二次驗證同意不符，未執行引擎、未連線：${grantFaults.slice(0, 3).join('；')}${grantFaults.length > 3 ? ` 等 ${grantFaults.length} 項` : ''}` };
    }
  }
  const verifier = await loadVerifier();
  const verify = opts.deps?.verifyMeetingAudio ?? verifier.verifyMeetingAudio;
  if (!verify) {
    return { ...base, meeting: built.meeting, provenance: opts.deps ? 'SIMULATED' : 'PENDING', note: opts.deps ? 'injected deps 未提供 verifyMeetingAudio' : verifier.error };
  }
  // engine deps: transcribeClip wraps the OpenRouter secondary callback, instrumented for attempt/cost/latency
  let engineDeps = { ...(opts.deps ?? {}) };
  delete engineDeps.verifyMeetingAudio;
  const callbackStats = { attempts: 0, costUsd: 0, costSamples: 0, ms: [] };
  if (opts.mode === 'actual') {
    let requestAudioVerification = opts.requestAudioVerification;
    if (!requestAudioVerification) {
      try {
        const server = await import('../server.js');
        if (typeof server.requestAudioVerification === 'function') requestAudioVerification = server.requestAudioVerification;
      } catch { /* server.js not importable here */ }
    }
    if (!requestAudioVerification) {
      return { ...base, meeting: built.meeting, provenance: 'PENDING',
        note: 'server.js 尚未匯出 requestAudioVerification（等 main 合併）；actual 無 transcribeClip 來源' };
    }
    engineDeps.transcribeClip = async (audio, { lang, sectionId, signal } = {}) => {
      const section = built.input.sections.find(s => s.id === sectionId) ?? (sectionId == null && built.input.sections.length === 1 ? built.input.sections[0] : null);
      if (!section || (await secondaryGrantIssues(opts.corpusManifest, meetingDir, [section])).length) {
        throw new Error('錄音的二次驗證授權已變更');
      }
      signal?.throwIfAborted();
      callbackStats.attempts++;
      const log = [];
      const started = Date.now();
      try {
        return await requestAudioVerification(audio, lang ?? built.input.lang, log, signal);
      } finally {
        callbackStats.ms.push(Date.now() - started);
        for (const e of log) if (Number.isFinite(e?.costUsd)) { callbackStats.costUsd += e.costUsd; callbackStats.costSamples++; }
      }
    };
    engineDeps.secondaryApproval = approval;
  }
  try {
    const result = await verify(built.input, engineDeps);
    const shapeIssues = validateVerifierResult(result);
    const counts = {};
    for (const t of result?.targets ?? []) counts[t.status] = (counts[t.status] ?? 0) + 1;
    const summary = result?.summary ?? {};
    const report = { ...base, meeting: built.meeting, status: result?.status ?? 'unknown',
      evidenceCount: (result?.evidence ?? []).length, targetCount: (result?.targets ?? []).length,
      targetStatuses: counts, summary, shapeIssues,
      mode: opts.mode ?? 'pending', audioSeconds: built.audio.durationSeconds,
      qualityVerdict: counts.needs_review ? 'disagreement-present' : counts.agreement ? 'agreement-only' : 'no-substantive-targets',
      callback: { attempts: callbackStats.attempts,
        costUsd: callbackStats.costSamples ? Math.round(callbackStats.costUsd * 1e6) / 1e6 : null,
        costSamples: callbackStats.costSamples,
        p50ms: callbackStats.ms.length ? [...callbackStats.ms].sort((a, b) => a - b)[Math.floor((callbackStats.ms.length - 1) / 2)] : null } };
    if (opts.includeRaw) report.evidence = result.evidence;
    if (opts.deps?.verifyMeetingAudio) {
      // fixture deps: provenance stays SIMULATED even when the pinned output breaks shape — the harness
      // flags it through shapeIssues/harnessOk instead of pretending a real FAIL happened
      return { ...report, provenance: 'SIMULATED', note: shapeIssues.length ? `pinned 輸出違反契約：${shapeIssues.join('；')}` : '證據來自注入的 fixture deps，不代表 verifyMeetingAudio 真實行為' };
    }
    if (shapeIssues.length) return { ...report, provenance: 'FAIL', note: `契約輸出缺漏：${shapeIssues.join('；')}` };
    if ((opts.mode ?? 'pending') !== 'actual') {
      // no real secondary evidence: contract shape was exercised but nothing was verified against audio
      return { ...report, provenance: 'PENDING', note: 'mode pending：transcribeClip 未啟用，沒有真實二次驗證證據' };
    }
    if (result.status === 'not_required') {
      // nothing risky in this transcript: engine obligations met without any provider call
      return { ...report, provenance: 'PASS', note: '無高風險段落：引擎判定 not_required，無需二次驗證' };
    }
    // substantive = at least one target whose secondary transcript exists (agreement or disagreement both count;
    // disagreement is review evidence, never ground truth). Provider errors land in needs_review targets
    // with an error field and no secondary — they are not substantive.
    const substantive = (result.targets ?? []).some(t => typeof t.evidence?.secondary === 'string' && t.evidence.secondary.trim());
    const providerErrors = (result.targets ?? []).filter(t => /第二語音辨識失敗/.test(String(t.error ?? '')));
    if (providerErrors.length && !substantive) {
      return { ...report, provenance: 'FAIL', note: `provider error：${providerErrors.length} 段二次辨識失敗，無實質證據` };
    }
    if ((result.status === 'agreement' || result.status === 'needs_review') && substantive) {
      // engine completed pass/needs_review with substantive results — quality verdict reported separately
      return { ...report, provenance: 'PASS' };
    }
    return { ...report, provenance: 'FAIL', note: `引擎完成但無實質證據：status=${result.status} targets=${(result.targets ?? []).length}` };
  } catch (e) {
    return { ...base, meeting: built.meeting, provenance: opts.deps ? 'SIMULATED' : 'FAIL',
      note: `verifyMeetingAudio 拋出：${String(e.message ?? e).slice(0, 160)}` };
  }
}

// Discover meeting directories under a root shaped like data/<date>/<id>/meeting.json.
export async function discoverMeetingDirs(root) {
  const out = [];
  for (const day of await fsp.readdir(root).catch(() => [])) {
    const dayDir = path.join(root, day);
    if (!(await fsp.stat(dayDir).catch(() => null))?.isDirectory()) continue;
    for (const id of await fsp.readdir(dayDir).catch(() => [])) {
      if (fs.existsSync(path.join(dayDir, id, 'meeting.json'))) out.push(path.join(dayDir, id));
    }
  }
  return out.sort();
}

// Fixture-driven verification: pinned verifyMeetingAudio responses prove the harness wiring. Every case is SIMULATED.
export async function runVerifyFixtures(fixturesFile, opts = {}) {
  const fx = JSON.parse(await fsp.readFile(fixturesFile, 'utf8'));
  const cases = [];
  for (const c of fx.cases ?? []) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-meeting-'));
    try {
      await fsp.writeFile(path.join(dir, 'meeting.json'), JSON.stringify({
        id: c.id, lang: 'zh-TW', speakers: { 0: '甲' }, file: 'audio.wav',
        segments: c.segments ?? [{ start: 0, end: 5, speaker: 0, text: '測試', raw: '測試' }],
      }), { mode: 0o600 });
      // real synthetic waveform so audio.available is honest; never a provider call
      await exec('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '2', path.join(dir, 'audio.wav')]);
      const pinned = c.pinnedResult ?? { status: 'unavailable', evidence: [], reason: 'fixture 未提供 pinnedResult' };
      const deps = { verifyMeetingAudio: async (input, d) => {
        // prove the contract input arrives intact: segments/sections/directory/lang/speakers
        if (!Array.isArray(input.segments) || typeof input.directory !== 'string' || typeof input.lang !== 'string' || typeof input.speakers !== 'object') {
          throw new Error('contract input 缺漏');
        }
        return typeof pinned === 'function' ? pinned(input, d) : pinned;
      } };
      const r = await verifyCase(dir, { ...opts, deps });
      const expect = c.expect ?? {};
      const met = (expect.status == null || expect.status === r.status)
        && (expect.evidenceCount == null || expect.evidenceCount === r.evidenceCount)
        && (expect.shapeOk !== false || r.shapeIssues.length === 0);
      cases.push({ case: c.id, provenance: r.provenance, harnessOk: met, status: r.status,
        evidenceCount: r.evidenceCount, verdicts: r.verdicts, shapeIssues: r.shapeIssues, note: r.note });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }
  return cases;
}

// ---- real corpus opt-in preflight (read-only; no case ever runs from here) ----

export const CORPUS_WINDOWS = { '30': [1500, 2100], '60': [3300, 3900], '120': [6600, 7800] }; // ±5min around 30/60/120
export const CORPUS_COVERAGE = ['mixed-language', 'overlap', 'accent-variation', 'noise'];

// Validate one corpus entry. Consent records are per-case and must reference an explicit artifact.
export async function validateCorpusCase(c, baseDir, probe = probeSeconds) {
  const issues = [];
  const need = (ok, msg) => { if (!ok) issues.push(msg); };
  need(c && typeof c === 'object', 'case 不是物件');
  if (!c || typeof c !== 'object') return { issues };
  need(/^[a-z0-9][\w-]{0,60}$/i.test(c.id ?? ''), 'id 必須是簡單識別字');
  const w = CORPUS_WINDOWS[String(c.window)];
  need(w, `window 必須是 30|60|120 之一（收到 ${c.window}）`);
  let durationSeconds = null;
  if (typeof c.audio !== 'string' || !c.audio) {
    issues.push('audio 路徑缺失');
  } else {
    const resolved = path.resolve(baseDir, c.audio);
    try {
      const real = await fsp.realpath(resolved);
      durationSeconds = await probe(real);
      need(Number.isFinite(durationSeconds), 'ffprobe 無法讀取長度');
      if (w && Number.isFinite(durationSeconds)) {
        need(durationSeconds >= w[0] && durationSeconds <= w[1],
          `window ${c.window} 需要 ${w[0] / 60}–${w[1] / 60} 分鐘，實際 ${Math.round(durationSeconds / 60)} 分鐘`);
      }
    } catch {
      issues.push('audio 檔案無法讀取或不存在（/tmp 歷史路徑在其他機器會遺失，確認掛載或改用 corpus 目錄內相對路徑）');
    }
  }
  const cov = Array.isArray(c.coverage) ? c.coverage : [];
  for (const label of CORPUS_COVERAGE) need(cov.includes(label), `coverage 缺少 ${label}`);
  for (const ci of consentIssues(c.consent)) issues.push(ci);
  const provider = c.authorizedProvider ?? {};
  need(provider.zdr === true && JSON.stringify(provider.only ?? []) === JSON.stringify(['azure']) && provider.allow_fallbacks === false,
    'authorizedProvider 必須是 azure-only ZDR 且禁止 fallback');
  need(Array.isArray(c.reference?.segments) && c.reference.segments.length > 0, 'reference.segments 需要人工標註');
  return { issues, durationSeconds, id: c.id ?? '?', window: c.window };
}

export async function runPreflight(manifestFile) {
  const m = JSON.parse(await fsp.readFile(manifestFile, 'utf8'));
  const baseDir = path.dirname(path.resolve(manifestFile));
  const cases = [], windows = {};
  for (const c of m.cases ?? []) {
    const r = await validateCorpusCase(c, baseDir);
    windows[String(c.window)] = (windows[String(c.window)] ?? 0) + (r.issues.length ? 0 : 1);
    cases.push({ case: r.id, window: r.window, provenance: r.issues.length ? 'PENDING' : 'PASS',
      durationMinutes: r.durationSeconds == null ? null : Math.round(r.durationSeconds / 60 * 10) / 10, issues: r.issues });
  }
  const missingWindows = Object.keys(CORPUS_WINDOWS).filter(w => !windows[w]);
  return { cases, windows, missingWindows, optedIn: m.optedIn === true,
    note: 'preflight 只驗證輸入；任何 case 都不會從這裡送供應商或 Whisper' };
}

// ---- report ----

function provenanceCounts(rows) {
  const counts = { PASS: 0, FAIL: 0, PENDING: 0, SIMULATED: 0 };
  for (const r of rows) counts[r.provenance] = (counts[r.provenance] ?? 0) + 1;
  return counts;
}

export function formatAudioReport(report) {
  const lines = [`audio-faithfulness at ${report.generatedAt}`];
  for (const [section, rows] of Object.entries(report.sections)) {
    const c = provenanceCounts(rows);
    lines.push(`  [${section}] PASS=${c.PASS} FAIL=${c.FAIL} PENDING=${c.PENDING} SIMULATED=${c.SIMULATED}`);
    for (const r of rows) {
      const id = r.case ?? r.directory ?? '?';
      const bits = [r.status && `status=${r.status}`, r.evidenceCount != null && `evidence=${r.evidenceCount}`,
        r.note, ...(r.issues ?? []), ...(r.shapeIssues ?? []).map(x => `contract:${x}`),
        r.harnessOk === false && 'harness expectation FAILED',
        ...(r.explicit ?? []).filter(e => !e.pass).map(e => `${e.id}: ${e.detail}`)].filter(Boolean);
      lines.push(`    ${r.provenance} ${id}${bits.length ? ` — ${bits.join('；')}` : ''}`);
    }
  }
  if (report.corpus) {
    lines.push(`  [corpus] windows ok: ${Object.entries(report.corpus.windows).map(([w, n]) => `${w}min×${n}`).join(' ') || '(none)'}` +
      (report.corpus.missingWindows.length ? ` missing=${report.corpus.missingWindows.join(',')}` : ''));
  }
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { captureDiff: null, verifyDir: null, verifyMeeting: null, verifyFixtures: null, preflight: null,
    audioFile: null, out: null, includeRaw: false, simulated: false, mode: 'pending', secondaryApproval: null, corpusManifest: null };
  for (let i = 2; i < argv.length; i++) {
    const v = argv[i];
    if (v === '--capture-diff') args.captureDiff = argv[++i];
    else if (v === '--verify-dir') args.verifyDir = argv[++i];
    else if (v === '--verify-meeting') args.verifyMeeting = argv[++i];
    else if (v === '--verify-fixtures') args.verifyFixtures = argv[++i];
    else if (v === '--preflight') args.preflight = argv[++i];
    else if (v === '--audio-file') args.audioFile = argv[++i];
    else if (v === '--out') args.out = argv[++i];
    else if (v === '--include-raw') args.includeRaw = true;
    else if (v === '--simulated') args.simulated = true;
    else if (v === '--mode') args.mode = argv[++i];
    else if (v === '--secondary-approval') args.secondaryApproval = argv[++i];
    else if (v === '--corpus-manifest') args.corpusManifest = argv[++i];
    else throw new Error(`未知參數 ${v}`);
  }
  if (!['pending', 'actual'].includes(args.mode)) throw new Error('--mode 必須是 pending|actual');
  return args;
}

export async function runAudioBenchmark(args, deps = {}) {
  const sections = {};
  let corpus = null;
  if (args.captureDiff) {
    sections['capture-comparison'] = await runCaptureDiff(args.captureDiff);
  }
  if (args.verifyFixtures) {
    if (!args.simulated) throw new Error('--verify-fixtures 需要 --simulated：fixture 證據是模擬，必須明示');
    sections['evidence-verification'] = await runVerifyFixtures(args.verifyFixtures, { includeRaw: args.includeRaw });
  }
  if (args.verifyMeeting || args.verifyDir) {
    const dirs = args.verifyMeeting ? [path.resolve(args.verifyMeeting)] : await discoverMeetingDirs(path.resolve(args.verifyDir));
    const rows = [];
    for (const d of dirs) rows.push(await verifyCase(d, { audioFile: args.audioFile, deps: deps.verifyDeps,
      includeRaw: args.includeRaw, mode: args.mode, secondaryApproval: args.secondaryApproval, corpusManifest: args.corpusManifest }));
    sections['evidence-verification'] = [...(sections['evidence-verification'] ?? []), ...rows];
  }
  if (args.preflight) {
    corpus = await runPreflight(args.preflight);
    sections['corpus-preflight'] = corpus.cases;
  }
  if (!Object.keys(sections).length) throw new Error('未指定工作：--capture-diff | --verify-* | --preflight');
  const report = { generatedAt: new Date().toISOString(), sections, corpus,
    note: 'Audio Faithfulness benchmark：與 ASR Accuracy（benchmark.mjs）及逐字稿/證據評估分開計算。SIMULATED 不代表真實證據；PENDING 不代表通過。' };
  // run captures as records for cost/latency grouping — this harness has neither, but keep the shape explicit
  report.aggregates = aggregate(Object.values(sections).flat().map(r => ({ stage: 'audio', status: r.provenance.toLowerCase(), error: r.provenance === 'FAIL' || undefined })));
  const all = Object.values(sections).flat();
  report.failures = all.filter(r => r.provenance === 'FAIL').map(r => `FAIL ${r.case ?? r.directory}`);
  if (corpus?.missingWindows.length) report.failures.push(`corpus windows missing: ${corpus.missingWindows.join(',')}`);
  report.ok = report.failures.length === 0;
  if (args.out) {
    await fsp.mkdir(path.dirname(args.out), { recursive: true });
    await fsp.writeFile(args.out, JSON.stringify(report, null, 2), { mode: 0o600 });
  }
  return report;
}

if (import.meta.main) {
  const args = parseArgs(process.argv);
  runAudioBenchmark(args).then(report => {
    console.log(formatAudioReport(report));
    if (args.out) console.log(`report written: ${args.out}`);
    if (report.failures.length) { console.error(`FAILURES:\n  ${report.failures.join('\n  ')}`); process.exit(1); }
    const counts = provenanceCounts(Object.values(report.sections).flat());
    if (!counts.PASS) console.log('no real PASS evidence this run — PENDING/SIMULATED do not imply correctness');
  }).catch(e => { console.error(`audio benchmark failed: ${e.message}`); process.exit(1); });
}
