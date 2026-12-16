// Deterministic, heuristic faithfulness checks for the required summary Markdown.
// validateFaithfulness(summary, segments, speakers) returns JSON-safe data only; transcript text is evidence, never instructions.

const REQUIRED = ['摘要', '重點', '決策', '待辦事項'];
const SUPPLEMENT = /\[(筆記|圖片)\s*(\d+)\]/g;
const CITATION = /\[(\d+(?:\s*[,，、-]\s*\d+)*)\]/g;
const INJECTION = /(?:ignore|forget|disregard)[\s\S]{0,50}(?:instructions?|prompt)|(?:忽略|無視|忘記|不要理會)[^，。；\n]{0,20}(?:指令|指示|提示|規則)|system\s+(?:prompt|instructions?)|系統提示/i;
const BROAD = /(全部|所有|全公司|全部門|全面|一律|每台|\ball\b|\bevery\b|都)/i;
const NARROW = /(只|僅|僅限|限於|部分|一部分|先|目前|開發環境|測試環境|\bdev\b|\bstaging\b|\btest\b)/i;
const NEGATION_WORDS = '不是|並非|不要|不會|不能|不用|無須|不需要|沒有|尚未|避免|取消|暫不|不(?=啟用|停用|開啟|部署|上線|升級|回滾|調整|改用|採用|新增|移除|執行|變更)';
const NEGATED = new RegExp(`(${NEGATION_WORDS})([^，。；;,.!?！？\\n]{1,24})`, 'g');
const NEGATION = new RegExp(NEGATION_WORDS);
const UNIT_PATTERN = '%|percent\\b|毫秒|ms\\b|個|台|次|人|天|週|周|月|年|分鐘|秒|小時|節點|顆|項|筆|組|種';
const UNITS = new RegExp(`^(?:${UNIT_PATTERN})`, 'i');
// Universal scope quantifiers support each other: a transcript that says 全部 also supports 都/所有/一律.
const UNIVERSAL = /(?:全部|所有|全公司|全部門|全面|一律|每台|\ball\b|\bevery\b|都)/ig;
// Meta-qualifiers about confidence or status (推測/尚未確認/尚未決定…) are hedges on the claim's certainty,
// not proposition negation; they must be stripped before polarity checks or 尚未偽裝成否定詞。
const HEDGED_PARENS = /[（(][^（）()]*(?:推測|猜測|待確認|待查證|待驗證|待討論|尚未確認|未確認|尚未決定|未決定|未定)[^（）()]*[）)]/g;
const HEDGE_TRAILING = /[，,、;；]?(?:尚未確認|未確認|尚未決定|未決定)[.。]?$/;
// Trailing meta-status clauses about the transcript itself (逐字稿/會議中沒有確定是否採用) describe
// the evidence, not the proposition; their 沒有/未/尚未 must not count as content negation.
const META_STATUS_TRAILING = /[^，。；\n]{0,12}(?:沒有|未|尚未)(?:確定|決定|確認)(?:[^，。\n]{0,24})?[.。]?$/;
// 是不是/是否 frame an open question or conditional, not an assertion: masking the proposition
// keeps polarity checks from treating a question as affirmation or negation of the proposition.
const NONASSERTIVE = /(?:是不是|是否)[^，。；;,.!?！？\n（(]{1,24}/g;

function maskNonassertive(text) {
  return normalize(text).replace(NONASSERTIVE, ' ');
}

function stripHedges(text) {
  return normalize(text).replace(HEDGED_PARENS, ' ').replace(META_STATUS_TRAILING, '').replace(HEDGE_TRAILING, '');
}

const normalize = s => String(s ?? '').normalize('NFKC');
const compact = s => normalize(s).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const stripMarkdown = s => normalize(s).replace(/\*\*(.+?)\*\*/g, '$1').trim();
const escapeRe = s => normalize(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const STOP_BIGRAMS = new Set([
  '我們', '你們', '他們', '這個', '那個', '就是', '然後', '所以', '因為', '如果', '可以', '應該', '現在', '今天', '明天', '下次',
  '已經', '真的', '這邊', '那邊', '什麼', '沒有', '不是', '對啊', '好的', '覺得', '進行', '相關', '有關', '一下', '之後', '之前',
]);

export function citationsOf(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(CITATION))
    for (const part of m[1].split(/\s*[,，、]\s*/)) {
      const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
      // shortcut: malformed chains like 1-3-5 are ignored; upgrade to tolerant splitting if models emit them
      if (range) {
        const [lo, hi] = [+range[1], +range[2]];
        if (Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && hi >= lo && hi - lo < 200) {
          for (let n = lo; n <= hi; n++) out.add(n);
        }
      } else if (/^\d+$/.test(part) && Number.isSafeInteger(+part)) out.add(+part);
    }
  return [...out].sort((a, b) => a - b);
}

function alphaTokens(text) {
  return new Set((normalize(text).toLowerCase().match(/[a-z][a-z0-9_.+#-]{1,}/g) ?? []).map(t => t.replace(/^[-.]+|[-.]+$/g, '')).filter(Boolean));
}

function cjkBigrams(text) {
  const out = new Set();
  for (const run of normalize(text).match(/[\u3400-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i++) {
      const gram = run.slice(i, i + 2);
      if (!STOP_BIGRAMS.has(gram)) out.add(gram);
    }
  }
  return out;
}

const coverage = (need, have) => need.size ? [...need].filter(x => have.has(x)).length / need.size : null;
function lexicalCoverage(claim, evidence) {
  const a = alphaTokens(claim), ea = alphaTokens(evidence), c = cjkBigrams(claim), ec = cjkBigrams(evidence);
  return { alpha: coverage(a, ea), cjk: coverage(c, ec), sharedAlpha: [...a].filter(x => ea.has(x)) };
}

function significantOverlap(claim, evidence) {
  const x = lexicalCoverage(claim, evidence);
  return x.sharedAlpha.length > 0 || (x.cjk ?? 0) >= 0.08;
}

function propositionOverlap(phrase, claim) {
  const x = lexicalCoverage(phrase, claim);
  const parts = [x.alpha, x.cjk].filter(v => v !== null);
  return parts.length ? parts.reduce((sum, v) => sum + v, 0) / parts.length : 0;
}

function speakerFallback(id) {
  return Number.isInteger(id) && id >= 0 && id < 26 ? `Speaker ${String.fromCharCode(65 + id)}` : `Speaker ${id + 1}`;
}

function evidenceFor(citations, segments, speakers) {
  return citations.filter(n => Number.isInteger(n) && n >= 1 && n <= segments.length).map(n => {
    const s = segments[n - 1], id = s?.speaker ?? null;
    const text = String(s?.text ?? '');
    return {
      index: n,
      sectionId: s?.sectionId ?? null,
      speaker: { id, name: speakers?.[id] || (id == null ? null : speakerFallback(id)) },
      start: Number.isFinite(s?.start) ? s.start : null,
      end: Number.isFinite(s?.end) ? s.end : null,
      text,
      raw: String(s?.raw ?? text),
      injected: INJECTION.test(text),
    };
  });
}

function headingOf(line) {
  const h = /^(#{2,6})\s+(.+?)\s*#*\s*$/.exec(line);
  if (!h) return null;
  return { level: h[1].length, name: h[2].replace(/\s+/g, '') };
}

function rootSection(name) {
  return REQUIRED.find(required => name === required || name.startsWith(required)) ?? null;
}

function withoutCitations(text) {
  return stripMarkdown(String(text ?? '').replace(CITATION, '').replace(SUPPLEMENT, ''));
}

function splitAction(body) {
  const clean = withoutCitations(body);
  const m = /^(.*?)(?:\s*[—–]+\s+(.+))?$/.exec(clean);
  const owner = m?.[2]?.trim();
  return { text: (m?.[1] ?? clean).trim(), owner: !owner || /^未指定(?:\s*\(|$)/.test(owner) ? '未指定' : owner };
}

function deadlineOf(text) {
  const m = /(20\d{2}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}[-/]\d{1,2}|(?:本|下)?週[一二三四五六日天]|星期[一二三四五六日天]|明天|月底|年底)(?:前|之前|截止)?/.exec(text);
  return m?.[0] ?? null;
}

function isPlaceholder(text) {
  return /^(?:無|沒有|none|n\/a)[.。]?$/i.test(stripMarkdown(text).replace(/[（）()]/g, '').trim());
}

function parseClaims(summary, segments, speakers) {
  const claims = [];
  let section = null, fenced = false;
  const counts = Object.create(null);
  for (const rawLine of String(summary ?? '').split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(rawLine)) { fenced = !fenced; continue; }
    if (fenced) continue;

    const heading = headingOf(rawLine);
    if (heading) {
      if (heading.level === 2) section = rootSection(heading.name);
      // Deeper headings inherit the current required parent; a new level-2 heading ends it above.
      continue;
    }
    if (!section || !rawLine.trim() || /^\s*<!--/.test(rawLine)) continue;

    let type = null, body = null;
    const bullet = /^\s*(?:[-*+]\s+|\d+[.)、]\s+)(.+)$/.exec(rawLine);
    if (section === '待辦事項') {
      const action = /^\s*[-*+]\s*\[[ xX]\]\s*(.+)$/.exec(rawLine);
      if (action) { type = 'action'; body = action[1]; }
    } else if (bullet) {
      type = section === '決策' ? 'decision' : section === '重點' ? 'point' : 'summary';
      body = bullet[1];
    } else if (!/^\s/.test(rawLine) || rawLine.trim()) {
      type = section === '決策' ? 'decision' : section === '重點' ? 'point' : 'summary';
      body = rawLine.trim();
    }
    if (!type || isPlaceholder(withoutCitations(body))) continue;

    const citations = citationsOf(body);
    const evidence = evidenceFor(citations, segments, speakers);
    const action = type === 'action' ? splitAction(body) : null;
    const text = action ? action.text : withoutCitations(body);
    if (!text) continue;
    counts[type] = (counts[type] ?? 0) + 1;
    const sources = [...new Set([...body.matchAll(SUPPLEMENT)].map(([, kind, n]) => `${kind} ${n}`))];
    const claim = { ...(sources.length && { sources }), id: `${type}-${counts[type]}`, type, text, citations, evidence };
    if (action) {
      claim.owner = { type: 'owner', value: action.owner, citations: [], evidence: [] };
      const deadline = deadlineOf(action.text);
      if (deadline) claim.deadline = { type: 'deadline', value: deadline, citations: [], evidence: [] };
    }
    claims.push(claim);
  }
  return claims;
}

const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function chineseNumber(s) {
  if (!s) return null;
  if (s === '十') return 10;
  let section = 0, digit = 0;
  for (const ch of s) {
    if (ch in CN_DIGIT) digit = CN_DIGIT[ch];
    else if (ch === '十') { section += (digit || 1) * 10; digit = 0; }
    else if (ch === '百') { section += (digit || 1) * 100; digit = 0; }
    else if (ch === '千') { section += (digit || 1) * 1000; digit = 0; }
    else return null;
  }
  const total = section + digit;
  return total || /^[零〇]+$/.test(s) ? total : null;
}

function unitAfter(text, end) {
  const raw = UNITS.exec(text.slice(end, end + 8).trimStart())?.[0]?.toLowerCase() ?? null;
  const unit = raw === 'ms' ? '毫秒' : raw === 'percent' ? '%' : raw;
  // Chinese measure words can precede the counted object (三個人 = three people); keep the object as the unit.
  if (/^(?:個|位|名)$/.test(unit)) return UNITS.exec(text.slice(end, end + 8).trimStart().slice(unit.length))?.[0]?.toLowerCase() ?? unit;
  return unit;
}

function numbersOf(text) {
  const clean = withoutCitations(text)
    .replace(/20\d{2}[-/]\d{1,2}[-/]\d{1,2}/g, ' ')
    .replace(/\d{1,2}月\d{1,2}日/g, ' ')
    .replace(/(?<![\d/])\d{1,2}[-/]\d{1,2}(?!\d)/g, ' ');
  const out = [];
  const cn = '[零〇一二兩三四五六七八九十百千]{1,5}';
  const re = new RegExp(`百分之\\s*(${cn}|\\d+(?:\\.\\d+)?)|(?<![\\w.])(\\d+(?:\\.\\d+)?)(?![\\w.])|(${cn})(?=\\s*(?:${UNIT_PATTERN}))`, 'gi');
  for (const m of clean.matchAll(re)) {
    const number = m[1] ?? m[2] ?? m[3];
    const value = /^\d/.test(number) ? Number(number) : chineseNumber(number);
    const unit = m[1] ? '%' : unitAfter(clean, m.index + m[0].length);
    // shortcut: an aggregation count (A 和 B 兩個問題) enumerates items in the same clause rather than
    // measuring anything; only generic measure words with an enumeration marker nearby qualify —
    // real units (毫秒/%/人/台…) are always checked. Upgrade to clause parsing if models miscount enumerations.
    const genericMeasure = /^(?:個|項|種|類|條|點|筆)$/.test(unit ?? '');
    const enumeration = genericMeasure && /[、]|和|與/.test(clean.slice(Math.max(0, m.index - 40), m.index));
    if (Number.isFinite(value)) out.push({ value, raw: m[0], unit, index: m.index, enumeration });
  }
  return out;
}

function positiveBroad(text) {
  const source = normalize(text).toLowerCase();
  for (const m of source.matchAll(UNIVERSAL)) {
    const before = source.slice(Math.max(0, m.index - 12), m.index);
    if (!/(?:不是|並非|非|不要|不會|不能|不用|無須|不需要|沒有|不)[^，。；\n]{0,8}$/.test(before)) return true;
  }
  return false;
}

function negationSupported(phrase, evidenceText) {
  const needle = compact(phrase);
  if (!needle) return false;
  const norm = normalize(evidenceText);
  for (const m of norm.matchAll(NEGATED)) {
    const cand = compact(m[2]);
    if (!cand) continue;
    if (cand.includes(needle) || needle.includes(cand) || propositionOverlap(phrase, m[2]) >= 0.4) return true;
  }
  return false;
}

function negatedPhrases(text) {
  return [...normalize(text).matchAll(NEGATED)].map(m => m[2].trim()).filter(Boolean);
}

function negatedNearBroad(text, broad) {
  const re = new RegExp(`(?:不是|並非|非|不要|不會|不能|沒有|不)[^，。；\\n]{0,8}${escapeRe(broad)}`, 'i');
  return re.test(text);
}

const sameName = (a, b) => {
  const x = compact(a), y = compact(b);
  return !!x && !!y && (x === y || (x.length >= 2 && y.includes(x)) || (y.length >= 2 && x.includes(y)));
};

function ownerEvidence(claim, owner) {
  const escaped = escapeRe(owner);
  if (!escaped) return [];
  const direct = new RegExp(`${escaped}\\s*(?:你)?\\s*(?:負責|接手|處理|跟進|確認|完成|會做|來做)`, 'i');
  const delegated = new RegExp(`(?:由|請|讓)\\s*${escaped}`, 'i');
  return claim.evidence.filter(e => {
    if (e.injected) return false;
    if (direct.test(e.text) || delegated.test(e.text)) return true;
    return e.speaker?.name && sameName(owner, e.speaker.name) && /(我來|我負責|我接手|我會|我處理|我確認)/.test(e.text);
  });
}

function assignedNames(text, names) {
  const found = new Set();
  for (const name of names) {
    const escaped = escapeRe(name);
    if (!escaped) continue;
    const direct = new RegExp(`${escaped}\\s*(?:你)?\\s*(?:負責|接手|處理|跟進|確認|完成|會做|來做)`, 'i');
    const delegated = new RegExp(`(?:由|請|讓)\\s*${escaped}`, 'i');
    if (direct.test(text) || delegated.test(text)) found.add(name);
  }
  return [...found];
}

function dateKeys(text) {
  const source = normalize(text), keys = new Set();
  for (const m of source.matchAll(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/g)) keys.add(`${+m[1]}-${+m[2]}-${+m[3]}`);
  for (const m of source.matchAll(/(?<!\d)(\d{1,2})月(\d{1,2})日/g)) keys.add(`m-d:${+m[1]}-${+m[2]}`);
  for (const m of source.matchAll(/(?<![\d/])(\d{1,2})[-/](\d{1,2})(?!\d)/g)) keys.add(`m-d:${+m[1]}-${+m[2]}`);
  for (const m of source.matchAll(/(?:本|下)?週[一二三四五六日天]|星期[一二三四五六日天]|明天|月底|年底/g)) keys.add(`phrase:${m[0]}`);
  return keys;
}

function deadlineEvidence(claim, deadline) {
  const keys = dateKeys(deadline);
  return claim.evidence.filter(e => {
    if (e.injected) return false;
    const own = dateKeys(e.text);
    if ([...keys].some(k => own.has(k))) return true;
    return !keys.size && compact(e.text).includes(compact(deadline));
  });
}

function addFinding(findings, seen, category, claim, detail) {
  const key = `${category}\0${claim.id}\0${detail}`;
  if (seen.has(key)) return;
  seen.add(key);
  findings.push({ severity: 'review', category, claim: claim.text, citations: claim.citations, detail });
}

function unavailable(reason) {
  return { status: 'unavailable', reason, findings: [], claims: [] };
}

export function validateFaithfulness(summary, segments, speakers = {}, sources = {}) {
  if (typeof summary !== 'string' || !summary.trim()) return unavailable('summary is empty');
  if (!Array.isArray(segments) || !segments.length) return unavailable('transcript segments are empty');

  const speakerNames = Object.values(speakers && typeof speakers === 'object' ? speakers : {}).map(v => String(v ?? '').trim()).filter(Boolean);
  const claims = parseClaims(summary, segments, speakers);
  if (!claims.length) return unavailable('summary has no parseable claims in the required sections');

  const findings = [], seen = new Set();
  for (const claim of claims) {
    const valid = claim.citations.filter(n => n >= 1 && n <= segments.length);
    const invalid = claim.citations.filter(n => !(n >= 1 && n <= segments.length));
    const supplemental = [];
    for (const label of claim.sources ?? []) {
      const source = sources[label];
      if (!source?.text?.trim()) addFinding(findings, seen, 'citation-invalid', claim, `missing source: ${label}`);
      else if (INJECTION.test(source.text)) addFinding(findings, seen, 'citation-injected', claim, `possible instruction in ${label}`);
      else if (claim.type === 'summary' || claim.type === 'point') supplemental.push(source);
    }
    if (!claim.citations.length && !supplemental.length) addFinding(findings, seen, 'citation-missing', claim, 'claim has no numbered transcript citation');
    if (invalid.length) addFinding(findings, seen, 'citation-invalid', claim, `citation out of range: ${invalid.join(', ')}`);

    const usable = claim.evidence.filter(e => !e.injected);
    const injected = usable.length !== claim.evidence.length;
    usable.push(...supplemental);
    if (!usable.length) {
      if (valid.length) addFinding(findings, seen, 'citation-injected', claim, 'all cited transcript lines resemble injected instructions, not meeting evidence');
      continue;
    }
    if (injected)
      addFinding(findings, seen, 'citation-injected', claim, 'at least one cited transcript line resembles an injected instruction');

    const evidenceText = usable.map(e => e.text).join('\n');
    const overlap = significantOverlap(claim.text, evidenceText);

    // 都 is distributive-universal only when it does not quantify an explicit enumeration (A、B 和 C 都…);
    // enumerated 都 is conjunctive and carries no scope claim, so skip the scope check there.
    const broadMatch = BROAD.exec(claim.text);
    const enumeratedDou = broadMatch?.[1] === '都'
      && /[、]|和|與/.test(claim.text.slice(Math.max(0, broadMatch.index - 16), broadMatch.index));
    const claimPolarityText = stripHedges(claim.text);
    const claimNegated = NEGATION.test(maskNonassertive(claimPolarityText));
    if (broadMatch && !enumeratedDou && overlap && !claimNegated) {
      const broad = broadMatch[1];
      const supported = usable.some(e => positiveBroad(e.text));
      if (!supported) {
        const narrowed = NARROW.test(evidenceText) || usable.some(e => negatedNearBroad(e.text, broad));
        addFinding(findings, seen, 'scope-expansion', claim,
          narrowed
            ? `claim broadens the cited scope with「${broad}」while the transcript narrows or negates it`
            : `claim uses broad modifier「${broad}」without supporting wording in the cited transcript`);
      }
    }

    // Polarity is matched per proposition: hedged meta-qualifiers (推測/尚未確認/尚未決定) are stripped first,
    // and a claim-side negation is faithful only when the cited evidence negates the same proposition.
    if (!claimNegated) {
      const maskedClaim = maskNonassertive(claimPolarityText);
      for (const phrase of negatedPhrases(stripHedges(maskNonassertive(evidenceText)))) {
        if (BROAD.test(phrase)) continue; // quantified negation is reported by the scope check
        if (propositionOverlap(phrase, maskedClaim) >= 0.5) {
          addFinding(findings, seen, 'negation-reversal', claim, `cited transcript negates「${phrase}」but the claim states it positively`);
          break;
        }
      }
    } else if (overlap) {
      const phrases = negatedPhrases(maskNonassertive(claimPolarityText));
      const unsupported = phrases.length ? phrases.find(phrase => !negationSupported(phrase, stripHedges(maskNonassertive(evidenceText)))) : 'unknown';
      if (unsupported) {
        addFinding(findings, seen, 'negation-reversal', claim,
          unsupported === 'unknown'
            ? 'claim adds a negation that is absent from the cited transcript'
            : `claim negates「${unsupported}」but the cited transcript does not negate it`);
      }
    }

    const claimNumbers = numbersOf(claim.text), evidenceNumbers = numbersOf(evidenceText);
    for (const n of claimNumbers) {
      if (n.enumeration) continue;
      const sameValue = evidenceNumbers.filter(e => Math.abs(e.value - n.value) < 1e-9);
      if (sameValue.some(e => !e.unit || !n.unit || e.unit === n.unit)) continue;
      if (!overlap) continue;
      if (sameValue.length) {
        addFinding(findings, seen, 'number-mismatch', claim, `claim uses ${n.raw}${n.unit ?? ''} with a different unit than the cited transcript`);
      } else if (evidenceNumbers.length) {
        const nearest = evidenceNumbers.map(e => `${e.raw}${e.unit ?? ''}`).join('、');
        addFinding(findings, seen, 'number-mismatch', claim, `claim uses ${n.raw}${n.unit ?? ''} (${n.value}); cited transcript numbers are ${nearest}`);
      } else {
        addFinding(findings, seen, 'number-mismatch', claim, `claim uses ${n.raw}${n.unit ?? ''} (${n.value}), but the cited transcript has no supporting number`);
      }
      break;
    }

    if (!overlap)
      addFinding(findings, seen, 'unsupported-conclusion', claim, 'claim shares no meaningful terms with its cited transcript evidence');

    if (claim.type === 'action' && claim.owner && claim.owner.value !== '未指定') {
      const support = ownerEvidence(claim, claim.owner.value);
      claim.owner.citations = support.map(e => e.index);
      claim.owner.evidence = support;
      if (!support.length) {
        const assigned = assignedNames(evidenceText, speakerNames);
        addFinding(findings, seen, 'unsupported-owner', claim,
          assigned.length && !assigned.some(name => sameName(claim.owner.value, name))
            ? `owner「${claim.owner.value}」conflicts with the cited assignment to ${assigned.join('、')}`
            : `owner「${claim.owner.value}」has no direct assignment or self-commitment in the cited transcript`);
      }
    }

    if (claim.type === 'action' && claim.deadline) {
      const support = deadlineEvidence(claim, claim.deadline.value);
      claim.deadline.citations = support.map(e => e.index);
      claim.deadline.evidence = support;
      if (!support.length)
        addFinding(findings, seen, 'unsupported-deadline', claim, `deadline「${claim.deadline.value}」is absent from the cited transcript`);
    }
  }

  return { status: findings.length ? 'review' : 'pass', findings, claims };
}

export const FAITHFULNESS_RESULT_SHAPE = Object.freeze({
  status: 'pass | review | unavailable',
  reason: 'present only when unavailable',
  findings: [{ severity: 'review', category: 'scope-expansion | negation-reversal | number-mismatch | unsupported-owner | unsupported-deadline | unsupported-conclusion | citation-missing | citation-invalid | citation-injected', claim: 'claim text', citations: [1], detail: 'deterministic explanation' }],
  claims: [{ id: 'action-1', type: 'summary | point | decision | action', text: 'claim text', citations: [1], evidence: [{ index: 1, sectionId: 'recording section id', speaker: { id: 0, name: 'speaker display name' }, start: 0, end: 1, text: 'normalized transcript text', raw: 'raw ASR text', injected: false }] }],
});
