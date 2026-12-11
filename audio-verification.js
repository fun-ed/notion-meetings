// Independent audio re-verification for high-risk transcript segments.
// Pure engine: it clips meeting audio locally with ffmpeg and passes a mono 16 kHz MP3 buffer
// to the injected transcribeClip callback. Server code owns provider routing and privacy policy.
// Never edits transcripts: disagreement, gaps and failures become needs_review.
// Agreement is evidence of agreement only, never ground truth.
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as OpenCC from 'opencc-js';

export const AUDIO_VERIFICATION_STATUSES = Object.freeze({
  AGREEMENT: 'agreement',
  NOT_REQUIRED: 'not_required',
  NEEDS_REVIEW: 'needs_review',
  PENDING: 'pending',
  INVALID_INPUT: 'invalid_input',
});
export const AUDIO_VERIFICATION_RESULT_SHAPE = Object.freeze({
  status: 'agreement | not_required | needs_review | pending | invalid_input',
  summary: '{ total, risky, attempted, agreement, needsReview, pending, unverified, invalid, budget }',
  targets: '[{ index, sectionId, start, end, status, agreement, mismatches[], provider?, model?, costUsd?, ms?, requestId?, evidence, error? }]',
  evidence: 'primary raw/text, secondary text and extracted features are retained verbatim for review',
  provenance: 'local ffmpeg clipping plus injected transcribeClip; no transcript is modified and agreement is not truth',
});

const execFileAsync = promisify(execFile);
const FFMPEG = 'ffmpeg';
const MAX_CLIP_SECONDS = 120;
const MAX_PAD_SECONDS = 10;
const toTraditional = OpenCC.Converter({ from: 'cn', to: 'tw' });

const normalize = s => String(s ?? '').normalize('NFKC');
const compact = s => normalize(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const uniq = values => [...new Set(values)];

const BROAD = /(全部|全都|全員|全公司|全部門|所有|一切|全面|每台|都(?=[，。；;,.!?！？\s]|$|[要須须需會会能應应已不必得將将調调改升降換换用做刪删移啟启停套執执])|\ball\b|\bevery\b|\beverything\b|\beveryone\b)/gi;
const NARROW = /(僅限|僅|只限|只有|只是|部分|一部分|局部|限於|先\b|目前|\bonly\b|\bpartial(?:ly)?\b|\bjust\b)/gi;
const NEGATION_WORDS = /(不是|並非|不要|不用|不該|不能|不可以|不行|不會|不能夠|沒有|無需|無須|不需要|不必|尚未|避免|取消|禁止|暫不|別|莫|never\b|not\b|don't\b|do not\b|won't\b|will not\b|cannot\b|can't\b|no longer\b)/gi;
const VERSION = /(?:^|[^\d.])(\d+\.\d+(?:\.\d+){0,2})(?![\d.])/g;
const DATE_ISO = /\b\d{4}-\d{1,2}-\d{1,2}\b/g;
const DATE_CN = /(?<!\d)\d{1,2}\s*月\s*\d{1,2}\s*[日號]?/g;
const HTTP_TOKEN = /\bhttps?\b/gi;
const HTTP_STATUS = /\bhttps?\s*(?:status(?:es)?\s*)?([1-5]\d{2})\b/gi;
const DESTRUCTIVE = /(刪除|刪掉|移除|清空|重設|重置|格式化|回滾|還原|強制推送|destroy|delete|remove|wipe|purge|reset|rollback|force push|drop table|truncate)/gi;
const ASSIGNMENT = /([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_-]{0,29})\s*(?:負責|處理|接手|跟進|主責|承辦|帶領|認領)/gu;
const ASSIGN_TO = /(?:交給|指派給|請|由)\s*([\p{Script=Han}A-Za-z][\p{Script=Han}A-Za-z0-9_-]{0,29})/gu;
const DEADLINE = /(下週[一二三四五六日天]?|本周[一二三四五六日天]?|本週[一二三四五六日天]?|週[一二三四五六日天]前|周[一二三四五六日天]前|月底前|年底|今天|明天|後天|中午前|下班前|\d{4}-\d{1,2}-\d{1,2}前?|\d{1,2}\s*月\s*\d{1,2}\s*[日號]?前?|\d{1,2}\/\d{1,2}前?|before\s+[a-z0-9/-]{2,20}|by\s+[a-z0-9/-]{2,20}|due\s+[a-z0-9/-]{2,20})/gi;

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNIT = { 十: 10, 百: 100, 千: 1000 };
const CN_BIG = { 萬: 10000, 万: 10000, 億: 100000000 };
const NUMBER_TOKEN = /(?:\d+(?:\.\d+)?|[零〇一二兩三四五六七八九十百千萬万億]+)(%|percent\b|毫秒|ms\b|秒|分鐘|小時|個|台|次|人|天|週|周|月|年|節點|顆|項|筆|組|種|倍)?/giu;

function chineseNumber(text) {
  const s = normalize(text).replace(/[点儿點\s]/g, '');
  if (!s || /[^\d.零〇一二兩三四五六七八九十百千萬万億]/.test(s)) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  const big = [...s].find(ch => CN_BIG[ch]);
  if (big) {
    const [head, tail = ''] = s.split(big);
    const h = head ? chineseNumber(head) : 1;
    const t = tail ? chineseNumber(tail) : 0;
    return h == null || t == null ? null : h * CN_BIG[big] + t;
  }
  let total = 0, current = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) current = CN_DIGIT[ch];
    else if (ch in CN_UNIT) { total += (current || 1) * CN_UNIT[ch]; current = 0; }
    else if (ch === '.') return null; // decimals in pure Chinese numerals are not reliable enough to guess
    else return null;
  }
  return total + current;
}

function quantityKey(value, unit) {
  if (!Number.isFinite(value)) return null;
  return `${Number(value.toFixed(6))}:${(unit ?? '').toLowerCase()}`;
}

function matchesOf(text, regex) {
  return [...normalize(text).matchAll(regex)].map(m => (m[1] ?? m[0]).trim()).filter(Boolean);
}

function alphaTokens(text) {
  return uniq((normalize(text).toLowerCase().match(/[a-z][a-z0-9_.+#-]{1,}/g) ?? [])
    .map(t => t.replace(/^[-.]+|[-.]+$/g, '')).filter(Boolean));
}

function cjkBigrams(text) {
  const run = compact(text).replace(/[^\p{Script=Han}]+/gu, ' ');
  const grams = [];
  for (const part of run.split(' ')) {
    const chars = [...part];
    if (chars.length === 1) grams.push(chars[0]);
    for (let i = 0; i + 1 < chars.length; i++) grams.push(chars[i] + chars[i + 1]);
  }
  return uniq(grams);
}

function scopeOf(text) {
  const broad = uniq(matchesOf(text, BROAD).map(x => x.toLowerCase()));
  const narrow = uniq(matchesOf(text, NARROW).map(x => x.toLowerCase()));
  return {
    broad,
    narrow,
    class: broad.length && narrow.length ? 'mixed' : broad.length ? 'broad' : narrow.length ? 'narrow' : 'none',
  };
}

function numbersOf(text) {
  const source = normalize(text);
  const statusSpans = [...source.matchAll(HTTP_STATUS)].map(m => {
    const start = m.index + m[0].lastIndexOf(m[1]);
    return [start, start + m[1].length];
  });
  const out = [];
  for (const m of source.matchAll(NUMBER_TOKEN)) {
    const raw = m[0].trim();
    if (!raw || /^[年月日號點点]$/.test(raw)) continue;
    // Version-like dotted values are compared by the dedicated version feature, not as quantities.
    if (/^\d+(?:\.\d+){2,}$/.test(raw)) continue;
    // HTTP status codes are compared by the dedicated status feature, not as meeting quantities.
    if (!m[1] && statusSpans.some(([start, end]) => m.index >= start && m.index < end)) continue;
    const numeric = raw.replace(new RegExp(`${m[1] ?? ''}$`, 'i'), '');
    const value = chineseNumber(numeric);
    const key = quantityKey(value, m[1]);
    if (key) out.push({ raw, value, unit: m[1] ?? '', key });
  }
  return out;
}

function ownersOf(text) {
  return uniq([...matchesOf(text, ASSIGNMENT), ...matchesOf(text, ASSIGN_TO)]
    .map(x => x.replace(/^(?:交給|指派給|請|由)/, '')).filter(x => x.length >= 2 && !/^(我們|大家|各位|團隊)$/.test(x)));
}
function scopeEquivalent(primary, secondary) {
  if (primary.class === secondary.class) return true;
  // A padded clip may add the other scope class from neighboring speech; accept it only when
  // every primary scope token is still present. Missing tokens or an opposite-only class conflict.
  if (secondary.class !== 'mixed') return false;
  if (primary.class === 'broad') return primary.broad.every(x => secondary.broad.includes(x));
  if (primary.class === 'narrow') return primary.narrow.every(x => secondary.narrow.includes(x));
  return primary.broad.every(x => secondary.broad.includes(x)) && primary.narrow.every(x => secondary.narrow.includes(x));
}

export function extractVerificationFeatures(text) {
  const source = normalize(text);
  const destructive = uniq(matchesOf(source, DESTRUCTIVE).map(x => x.toLowerCase()));
  return {
    scope: scopeOf(source),
    negationCount: [...source.matchAll(NEGATION_WORDS)].length,
    numbers: numbersOf(source),
    versions: uniq(matchesOf(source, VERSION)),
    dates: uniq([...matchesOf(source, DATE_ISO), ...matchesOf(source, DATE_CN).map(x => x.replace(/\s+/g, ''))]),
    httpCount: [...source.matchAll(HTTP_TOKEN)].length,
    httpStatuses: uniq(matchesOf(source, HTTP_STATUS)),
    owners: ownersOf(source),
    deadlines: uniq(matchesOf(source, DEADLINE).map(x => x.toLowerCase().replace(/\s+/g, ''))),
    destructive,
    destructiveNegated: destructive.length > 0 && new RegExp(`(?:不是|並非|不要|不用|不該|不能|不可以|不行|不會|沒有|無需|無須|不需要|不必|尚未|避免|取消|禁止|暫不|別|莫|never|not|don't|do not|won't|will not|cannot|can't|no longer)[^，。；;,.!?！？\\n]{0,12}(?:${destructive.map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'i').test(source),
    lexical: { alpha: alphaTokens(source), cjk: cjkBigrams(source) },
  };
}

const overlap = (need, have) => {
  const set = new Set(have);
  return need.length ? need.filter(x => set.has(x)).length / need.length : null;
};

function mismatch(type, subtype, primary, secondary, detail) {
  return { type, subtype, primary, secondary, detail };
}

// Compare only salient meaning. Extra wording in the padded clip is expected and ignored;
// a contradiction or disappearance of a primary feature is what counts.
export function compareVerificationFeatures(primaryText, secondaryText) {
  const primary = extractVerificationFeatures(primaryText);
  const secondary = extractVerificationFeatures(secondaryText);
  const mismatches = [];

  const alphaCoverageEarly = overlap(primary.lexical.alpha, secondary.lexical.alpha);
  const cjkCoverageEarly = overlap(primary.lexical.cjk, secondary.lexical.cjk);
  const substantialOverlap = (alphaCoverageEarly != null && primary.lexical.alpha.length >= 2 && alphaCoverageEarly >= 0.6)
    || (cjkCoverageEarly != null && primary.lexical.cjk.length >= 2 && cjkCoverageEarly >= 0.5);

  if (primary.scope.class !== 'none') {
    if (secondary.scope.class === 'none') {
      mismatches.push(mismatch('scope', 'missing', primary.scope.class, secondary.scope.class, '第二語音辨識沒有聽到範圍限定'));
    } else if (!scopeEquivalent(primary.scope, secondary.scope)) {
      const broadMissing = primary.scope.broad.filter(x => !secondary.scope.broad.includes(x));
      const narrowMissing = primary.scope.narrow.filter(x => !secondary.scope.narrow.includes(x));
      mismatches.push(mismatch('scope', 'conflict', primary.scope, secondary.scope,
        broadMissing.length || narrowMissing.length ? `缺少範圍詞：${[...broadMissing, ...narrowMissing].join('、')}` : '範圍分類不同'));
    }
  }
  // A standalone broad marker (including 都) heard by the independent pass but absent from primary is
  // conservatively ignored as padding unless the two texts substantially overlap; then it may be a scope reversal.
  if (primary.scope.class === 'none' && ['broad', 'mixed'].includes(secondary.scope.class) && substantialOverlap) {
    mismatches.push(mismatch('scope', 'possibly_missing', primary.scope.class, secondary.scope.class, '第二語音辨識聽到範圍限定但原始逐字稿沒有，可能是原始辨識漏字'));
  }

  if (primary.negationCount !== secondary.negationCount) {
    mismatches.push(mismatch('negation', primary.negationCount > secondary.negationCount ? 'missing' : 'reversed_or_added', primary.negationCount, secondary.negationCount, '第二語音辨識的否定數量與原始逐字稿不一致'));
  }

  for (const n of primary.numbers) {
    if (!secondary.numbers.some(x => x.key === n.key)) {
      const near = secondary.numbers.find(x => x.unit === n.unit);
      mismatches.push(mismatch('number', near ? 'conflict' : 'missing', n, near ?? null,
        near ? `同單位但數值不同（第二辨識為 ${near.raw}）` : '原始逐字稿的數字未在第二辨識出現'));
    }
  }

  for (const v of primary.versions) {
    if (!secondary.versions.includes(v)) mismatches.push(mismatch('version', 'missing', v, secondary.versions, '版本字串不一致或未出現'));
  }
  for (const d of primary.dates) {
    if (!secondary.dates.includes(d)) mismatches.push(mismatch('date', 'missing', d, secondary.dates, '日期不一致或未出現'));
  }
  if (primary.httpCount > secondary.httpCount) {
    mismatches.push(mismatch('http', 'missing', primary.httpCount, secondary.httpCount, 'HTTP/HTTPS 提及次數少於原始逐字稿'));
  }
  for (const status of primary.httpStatuses) {
    if (!secondary.httpStatuses.includes(status)) mismatches.push(mismatch('http_status', 'missing', status, secondary.httpStatuses, 'HTTP status 數值不一致或未出現'));
  }
  for (const owner of primary.owners) {
    if (!secondary.owners.some(x => x === owner)) mismatches.push(mismatch('owner', 'missing', owner, secondary.owners, '被指派的負責人不一致或未出現'));
  }
  for (const deadline of primary.deadlines) {
    if (!secondary.deadlines.includes(deadline)) mismatches.push(mismatch('deadline', 'missing', deadline, secondary.deadlines, '期限不一致或未出現'));
  }

  if (primary.destructive.length) {
    if (!secondary.destructive.length) {
      mismatches.push(mismatch('destructive', 'missing', primary.destructive, secondary.destructive, '高風險操作關鍵字未在第二辨識出現'));
    } else if (primary.destructiveNegated && !secondary.destructiveNegated) {
      mismatches.push(mismatch('destructive', 'negation', { destructive: primary.destructive, negated: true }, { destructive: secondary.destructive, negated: secondary.destructiveNegated }, '原始逐字稿否定高風險操作，第二辨識未保留否定'));
    }
  }

  const alphaCoverage = overlap(primary.lexical.alpha, secondary.lexical.alpha);
  const cjkCoverage = overlap(primary.lexical.cjk, secondary.lexical.cjk);
  const lowCoverage = (alphaCoverage != null && primary.lexical.alpha.length >= 2 && alphaCoverage < 0.4)
    || (cjkCoverage != null && primary.lexical.cjk.length >= 2 && cjkCoverage < 0.25);
  if (lowCoverage) {
    mismatches.push(mismatch('lexical', 'low_overlap', { alphaCoverage, cjkCoverage }, null, '第二語音辨識與原始逐字稿整體措辭差異過大'));
  }

  const agreement = mismatches.length === 0 && String(secondaryText ?? '').trim().length > 0;
  return {
    agreement,
    agreementOnly: true, // agreement is evidence of agreement only; it cannot establish ground truth
    mismatches,
    features: { primary: stripLexical(primary), secondary: stripLexical(secondary) },
    lexicalCoverage: { alpha: alphaCoverage, cjk: cjkCoverage },
  };
}

function stripLexical(features) {
  const { lexical, ...rest } = features;
  return { ...rest, lexicalCounts: { alpha: lexical.alpha.length, cjk: lexical.cjk.length } };
}

function featureRiskScore(features) {
  return (features.scope.class !== 'none' ? 1 : 0)
    + (features.negationCount ? 1 : 0)
    + (features.numbers.length ? 1 : 0)
    + (features.versions.length ? 1 : 0)
    + (features.dates.length ? 1 : 0)
    + (features.httpCount ? 1 : 0)
    + (features.owners.length ? 1 : 0)
    + (features.deadlines.length ? 1 : 0)
    + (features.destructive.length ? 2 : 0);
}

// Segment metadata is deliberately permissive: invalid timing marks only that segment invalid,
// so one malformed provider segment cannot discard the whole meeting workflow.
function cleanSegments(input) {
  if (!Array.isArray(input)) return { segments: [], structural: ['segments 必須是陣列'] };
  const structural = input.length > 10000 ? ['segments 超過 10000 段上限'] : [];
  const segments = input.slice(0, 10000).map((s, i) => {
    const start = Number(s?.start), end = Number(s?.end);
    const invalid = [];
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) invalid.push('起訖時間無效');
    if (Number.isFinite(start) && Number.isFinite(end) && end - start > MAX_CLIP_SECONDS) invalid.push(`超過 ${MAX_CLIP_SECONDS} 秒上限`);
    if (s?.speaker != null && (!Number.isInteger(s.speaker) || s.speaker < 0)) invalid.push('speaker 無效');
    return {
      index: i,
      start: Number.isFinite(start) ? start : 0,
      end: Number.isFinite(end) ? end : 0,
      speaker: s?.speaker ?? null,
      sectionId: typeof s?.sectionId === 'string' && s.sectionId ? s.sectionId : undefined,
      text: String(s?.text ?? ''),
      raw: String(s?.raw ?? s?.text ?? ''),
      invalid,
    };
  });
  return { segments, structural };
}

function safeSectionFile(file) {
  if (typeof file !== 'string' || !file || file.length > 255) return null;
  if (file.includes('\0') || file.includes('/') || file.includes('\\') || file === '.' || file === '..' || file.includes('..')) return null;
  return file;
}

// Missing section metadata is attached to each affected segment rather than rejecting the transcript.
function resolveSections(input, segments) {
  const structural = [];
  const sections = Array.isArray(input) ? input : [];
  if (!sections.length) return { structural: ['sections 必須是非空陣列'], sections: new Map() };
  const map = new Map();
  const fallback = sections.find(s => typeof s?.id === 'string' && s.id)?.id;
  for (const [i, section] of sections.entries()) {
    if (typeof section?.id !== 'string' || !section.id) structural.push(`sections[${i}] 缺少 id`);
    else if (map.has(section.id)) structural.push(`sections[${i}] id 重複`);
    const file = safeSectionFile(section?.file);
    if (!file) structural.push(`section ${section?.id ?? i} 的檔名無效或不安全`);
    if (typeof section?.id === 'string' && section.id && file) map.set(section.id, { ...section, file });
  }
  if (!fallback) structural.push('缺少可用的 section id');
  for (const segment of segments) {
    const sectionId = segment.sectionId ?? fallback;
    segment.sectionId = sectionId;
    if (!sectionId || !map.has(sectionId)) segment.invalid.push(`指向不存在或不安全的 section ${String(sectionId ?? '').slice(0, 80) || '(無)'}`);
  }
  return { structural, sections: map };
}

function pathInside(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function defaultDeps(overrides = {}) {
  const exec = overrides.exec ?? ((file, args, opts) => execFileAsync(file, args, opts));
  return {
    exec,
    ffmpegPath: overrides.ffmpegPath ?? FFMPEG,
    transcribeClip: overrides.transcribeClip ?? null,
    now: overrides.now ?? (() => new Date().toISOString()),
    tmpdir: overrides.tmpdir ?? os.tmpdir(),
    padSeconds: overrides.padSeconds ?? 1,
    timeoutMs: overrides.timeoutMs ?? 60_000,
    ffmpegTimeoutMs: overrides.ffmpegTimeoutMs ?? 30_000,
    maxBudget: overrides.maxBudget ?? 20,
  };
}

function zeroSummary(budget = 0) {
  return { total: 0, risky: 0, attempted: 0, agreement: 0, needsReview: 0, pending: 0, unverified: 0, invalid: 0, budget };
}

function finalize(result) {
  const summary = {
    total: result.targets.length,
    risky: result.targets.length + result.unverifiedOmitted,
    attempted: result.targets.filter(t => !['invalid', 'pending'].includes(t.status)).length,
    agreement: result.targets.filter(t => t.status === 'agreement').length,
    needsReview: result.targets.filter(t => t.status === 'needs_review').length,
    pending: result.targets.filter(t => t.status === 'pending').length,
    unverified: result.unverifiedOmitted,
    invalid: result.targets.filter(t => t.status === 'invalid').length,
    budget: result.budget,
  };
  result.summary = summary;
  if (result.problems?.length) result.status = AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW;
  else if (!summary.risky) result.status = AUDIO_VERIFICATION_STATUSES.NOT_REQUIRED;
  else if (!result.callbackMissing && summary.pending === summary.risky && !summary.attempted && !summary.invalid) result.status = AUDIO_VERIFICATION_STATUSES.PENDING;
  else if (result.callbackMissing && summary.pending && !summary.needsReview && !summary.invalid) result.status = AUDIO_VERIFICATION_STATUSES.PENDING;
  else if (summary.needsReview || summary.invalid || summary.unverified || summary.pending) result.status = AUDIO_VERIFICATION_STATUSES.NEEDS_REVIEW;
  else result.status = AUDIO_VERIFICATION_STATUSES.AGREEMENT;
  return result;
}

async function transcribeClipWithTimeout(callback, audio, options, timeoutMs) {
  const controller = new AbortController();
  let timer = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => callback(audio, { ...options, signal: controller.signal })),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const error = new Error(`第二語音辨識逾時（${timeoutMs} ms）`);
          controller.abort(error);
          reject(error);
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const secondaryProviderFields = secondary => Object.fromEntries(
  ['provider', 'model', 'costUsd', 'ms', 'requestId']
    .filter(key => secondary?.[key] !== undefined)
    .map(key => [key, secondary[key]]),
);

function targetShell(segment, status, error, primary) {
  const evidence = {
    index: segment.index,
    sectionId: segment.sectionId,
    start: segment.start,
    end: segment.end,
    speaker: segment.speaker,
    primary,
    displayText: segment.text,
    secondary: null,
    diffs: [],
    provenance: {
      index: segment.index,
      sectionId: segment.sectionId,
      primarySource: segment.raw ? 'raw' : 'text',
      runner: 'not-run',
    },
  };
  return {
    index: segment.index,
    sectionId: segment.sectionId,
    start: segment.start,
    end: segment.end,
    status,
    agreement: false,
    agreementOnly: true,
    mismatches: [],
    error,
    evidence,
  };
}

// Verify high-risk transcript segments against meeting audio. Inputs are meeting JSON-shaped:
// segments use each section's own 00:00 timeline; sections[].file is a server-managed basename inside `directory`.
// Required dependency contract:
//   await transcribeClip(mp3Buffer, {
//     lang, format: 'mp3', sampleRate: 16000, channels: 1,
//     index, sectionId, start, end, clipStart, clipEnd, duration, speaker,
//   }) => { text: string, provider?, model?, costUsd?, ms?, requestId?, provenance? }
// A callback throw/timeout marks only this target needs_review; expected inability is structured, never thrown.
export async function verifyMeetingAudio(input = {}, deps = {}) {
  const d = defaultDeps(deps);
  const provenance = {
    kind: 'audio-verification',
    at: d.now(),
    localOnly: true,
    transcriptModified: false,
    agreementMeaning: 'agreement_only',
    engineMakesNoProviderCalls: true,
    ffmpegPath: d.ffmpegPath,
    padSeconds: d.padSeconds,
    clipFormat: 'mp3',
    clipSampleRate: 16000,
    clipChannels: 1,
    runner: typeof d.transcribeClip === 'function' ? 'injected-transcribeClip' : 'missing-transcribeClip',
  };
  const invalidInput = (reason, extra = {}) => ({
    status: AUDIO_VERIFICATION_STATUSES.INVALID_INPUT,
    reason,
    summary: zeroSummary(d.maxBudget),
    targets: [], evidence: [], provenance, ...extra,
  });

  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidInput('input 必須是物件');
  const directory = typeof input.directory === 'string' ? input.directory : '';
  if (!directory || !path.isAbsolute(directory) || directory.includes('\0')) return invalidInput('directory 必須是絕對路徑');
  const padSeconds = Number(input.padSeconds ?? d.padSeconds);
  if (!Number.isFinite(padSeconds) || padSeconds < 0 || padSeconds > MAX_PAD_SECONDS) return invalidInput(`padSeconds 必須介於 0 與 ${MAX_PAD_SECONDS}`);
  const maxBudget = Math.max(0, Math.min(200, Math.floor(Number(input.maxBudget ?? d.maxBudget) || 0)));
  const { segments, structural: segmentStructural } = cleanSegments(input.segments);
  const { structural: sectionStructural, sections } = resolveSections(input.sections, segments);
  const problems = [...segmentStructural, ...sectionStructural];
  if (!segments.length) {
    const result = {
      status: AUDIO_VERIFICATION_STATUSES.NOT_REQUIRED,
      reason: problems.length ? problems.join('；') : '沒有可驗證的逐字稿段落',
      budget: maxBudget,
      unverifiedOmitted: 0,
      targets: [], evidence: [], problems, provenance,
    };
    return finalize(result);
  }

  const analyzed = segments.map(segment => {
    const primary = segment.raw || segment.text;
    const features = extractVerificationFeatures(toTraditional(primary));
    const displayRisk = primary === segment.text ? 0 : featureRiskScore(extractVerificationFeatures(toTraditional(segment.text)));
    return { segment, primary, features, risk: Math.max(featureRiskScore(features), displayRisk) };
  });
  const risky = analyzed.filter(x => x.risk > 0);
  const result = {
    status: AUDIO_VERIFICATION_STATUSES.PENDING,
    reason: problems.join('；'),
    budget: maxBudget,
    unverifiedOmitted: Math.max(0, risky.length - maxBudget),
    targets: [],
    evidence: [],
    problems,
    provenance,
  };

  if (!risky.length) return finalize(result);

  const invalidRisky = risky.filter(x => x.segment.invalid.length);
  for (const target of invalidRisky) {
    const shell = targetShell(target.segment, 'invalid', `段落中繼資料不完整：${target.segment.invalid.join('、')}`, target.primary);
    result.targets.push(shell);
    result.evidence.push(shell.evidence);
  }
  const runnable = risky.filter(x => !x.segment.invalid.length);

  result.callbackMissing = typeof d.transcribeClip !== 'function';

  if (typeof d.transcribeClip !== 'function') {
    result.reason = [result.reason, '未提供 transcribeClip；音訊驗證需要由伺服器注入經授權的第二語音辨識路徑'].filter(Boolean).join('；');
    for (const { segment, primary } of runnable) {
      const shell = targetShell(segment, 'pending', '未提供 transcribeClip', primary);
      result.targets.push(shell);
      result.evidence.push(shell.evidence);
    }
    return finalize(result);
  }

  let workDir = null;
  try {
    workDir = await fsp.mkdtemp(path.join(d.tmpdir, 'meeting-audio-verify-'), { mode: 0o700 });
    await fsp.chmod(workDir, 0o700).catch(() => {});
    const remainingBudget = Math.max(0, maxBudget - invalidRisky.length);
    const targets = runnable.slice(0, remainingBudget);
    result.unverifiedOmitted = Math.max(0, risky.length - maxBudget);
    for (const target of targets) {
      const { segment, primary } = target;
      const clipStart = Math.max(0, segment.start - padSeconds);
      const clipEnd = segment.end + padSeconds;
      const clipDuration = Math.min(MAX_CLIP_SECONDS + padSeconds * 2, clipEnd - clipStart);
      const baseEvidence = {
        index: segment.index,
        sectionId: segment.sectionId,
        start: segment.start,
        end: segment.end,
        speaker: segment.speaker,
        primary,
        displayText: segment.text,
        secondary: null,
      };
      const finish = (status, comparison, error = null, secondary = null) => {
        const providerFields = secondaryProviderFields(secondary);
        const evidence = {
          ...baseEvidence,
          secondary: comparison?.secondaryText ?? null,
          features: comparison?.features ?? { primary: stripLexical(target.features), secondary: null },
          diffs: comparison?.mismatches ?? [],
          lexicalCoverage: comparison?.lexicalCoverage ?? null,
          provenance: {
            index: segment.index,
            sectionId: segment.sectionId,
            primarySource: segment.raw ? 'raw' : 'text',
            runner: 'injected-transcribeClip',
            ...(secondary?.provenance && typeof secondary.provenance === 'object' ? { secondary: { ...providerFields, ...secondary.provenance } } : Object.keys(providerFields).length ? { secondary: providerFields } : {}),
            clip: { start: clipStart, end: clipStart + clipDuration, duration: clipDuration, padded: padSeconds > 0, format: 'mp3' },
          },
        };
        result.evidence.push(evidence);
        result.targets.push({
          index: segment.index,
          sectionId: segment.sectionId,
          start: segment.start,
          end: segment.end,
          status,
          agreement: comparison?.agreement === true,
          agreementOnly: true,
          mismatches: comparison?.mismatches ?? [],
          ...providerFields,
          ...(error && { error }),
          evidence,
        });
      };

      const section = sections.get(segment.sectionId);
      const root = path.resolve(directory);
      const source = path.resolve(root, section.file);
      if (!pathInside(root, source)) {
        finish('invalid', null, 'section 檔案路徑不安全');
        continue;
      }
      const clipFile = path.join(workDir, `clip-${segment.index}.mp3`);
      try {
        await d.exec(d.ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', String(clipStart), '-t', String(clipDuration), '-i', source,
          '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '48k', '-y', clipFile], { timeout: d.ffmpegTimeoutMs, maxBuffer: 1024 * 1024 });
      } catch (e) {
        finish('needs_review', null, `ffmpeg 剪輯失敗：${String(e.message ?? e).slice(0, 200)}`);
        continue;
      }
      try {
        const audio = await fsp.readFile(clipFile);
        const options = {
          lang: input.lang ?? 'auto', format: 'mp3', sampleRate: 16000, channels: 1,
          index: segment.index, sectionId: segment.sectionId, start: segment.start, end: segment.end,
          clipStart, clipEnd: clipStart + clipDuration, duration: clipDuration, speaker: segment.speaker,
        };
        const secondary = await transcribeClipWithTimeout(d.transcribeClip, audio, options, d.timeoutMs);
        const secondaryText = String(secondary?.text ?? '').trim();
        const comparison = { ...compareVerificationFeatures(toTraditional(primary), toTraditional(secondaryText)), secondaryText };
        if (comparison.agreement && primary !== segment.text) {
          const displayed = compareVerificationFeatures(toTraditional(segment.text), toTraditional(secondaryText));
          comparison.agreement = displayed.agreement;
          comparison.mismatches = displayed.mismatches;
        }
        finish(comparison.agreement ? 'agreement' : 'needs_review', comparison, null, secondary ?? null);
      } catch (e) {
        finish('needs_review', null, `第二語音辨識失敗：${String(e.message ?? e).slice(0, 200)}`);
      }
    }
  } finally {
    if (workDir) await fsp.rm(workDir, { recursive: true, force: true });
  }
  if (result.unverifiedOmitted) result.reason = [result.reason, `超過音訊驗證上限 ${maxBudget} 段，${result.unverifiedOmitted} 段高風險內容未驗證`].filter(Boolean).join('；');
  return finalize(result);
}
