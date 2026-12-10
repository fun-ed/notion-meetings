// TCP glossary candidates: local, read-only scan of allowlisted tracked paths in
// app-eks / infra / common-helm-charts / common-images. Nothing here reads file
// contents, touches the network, or writes anything — only scripts/sync-tcp-glossary.js
// writes the private output file into DATA_DIR (never knowledge.json).
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileP = promisify(execFile);

export const REPO_NAMES = ['app-eks', 'infra', 'common-helm-charts', 'common-images'];

// Identifiers are single path segments of infra naming style. Anything else is out of scope.
const IDENT = /^[a-z][a-z0-9-]*[a-z0-9]$/;

// Each rule matches a tracked file path relative to the repo root and captures one
// identifier segment. Only the exact layouts confirmed by bounded directory listings
// are allowlisted — no recursive descent into config, values, or secret-bearing trees.
const RULES = [
  { repo: 'app-eks', kind: 'chart', re: /^(?:mgcp|v1sae)\/charts\/([a-z0-9-]+)\// },
  { repo: 'infra', kind: 'deploy-component', re: /^deploy\/([a-z0-9-]+)\// },
  { repo: 'infra', kind: 'service-scope', re: /^service\/(?:global|regional)\/([a-z0-9-]+)\// },
  { repo: 'common-helm-charts', kind: 'helm-chart', re: /^(?:internal|external)\/([a-z0-9-]+)\// },
  // Image identifiers are the leaf directory of org/image trees (e.g. images/<org>/<image>/...).
  { repo: 'common-images', kind: 'image', re: /^images\/[a-z0-9-]+\/([a-z0-9-]+)\// },
];

// Mirrors server.js: source checkouts default to <repo>/data, compiled binaries to ~/.notion-meetings.
const COMPILED = import.meta.url.includes('/$bunfs/');
const ROOT = path.dirname(new URL(import.meta.url).pathname);
export function defaultDataDir() {
  return process.env.DATA_DIR ?? (COMPILED ? path.join(os.homedir(), '.notion-meetings') : path.join(ROOT, 'data'));
}

export function tcpGlossaryFile(dataDir = defaultDataDir()) {
  return path.join(dataDir, 'tcp-glossary.json');
}

export function defaultRepoRoot() {
  return process.env.TCP_REPO_ROOT ?? path.join(os.homedir(), 'trendmicro-code');
}

async function trackedFiles(dir) {
  try {
    const { stdout } = await execFileP('git', ['ls-files', '-z'], { cwd: dir, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split('\0').filter(Boolean);
  } catch {
    return null; // not a git worktree or git missing: the repo contributes nothing
  }
}

// Scaffolding directories confirmed in the layouts that are not component names.
const EXCLUDE = new Set(['repositories']);

export function candidatesFromPaths(repo, files) {
  const found = new Map(); // ident -> {kinds:Set, examples:n} — examples count only, paths stay in memory
  const rules = RULES.filter(r => r.repo === repo);
  let matched = 0;
  for (const file of files) {
    for (const rule of rules) {
      const m = rule.re.exec(file);
      if (!m) continue;
      matched += 1;
      const ident = m[1];
      if (!IDENT.test(ident) || EXCLUDE.has(ident)) break;
      const entry = found.get(ident) ?? { kinds: new Set(), files: 0 };
      entry.kinds.add(rule.kind);
      entry.files += 1;
      found.set(ident, entry);
      break; // one identifier per file path; rules are mutually exclusive by layout
    }
  }
  const candidates = [...found.entries()].map(([term, v]) => ({
    term,
    kinds: [...v.kinds].sort(),
    repos: [repo],
  }));
  return { candidates, matchedFiles: matched };
}

// Scan one repo's tracked paths. Read-only; never opens file contents.
export async function scanRepo(dir) {
  const files = await trackedFiles(dir);
  if (files === null) return { ok: false, files: 0, candidates: [], matchedFiles: 0 };
  const { candidates, matchedFiles } = candidatesFromPaths(path.basename(dir), files);
  return { ok: true, files: files.length, candidates, matchedFiles };
}

function fold(s) {
  return s.trim().toLowerCase();
}

// Auto-alignment is deliberately narrow: an exact, case-insensitive string equality with
// an approved term or with exactly one approved term's alias. No prefix stripping, no
// substring matching, no alias-of-alias chaining — those would be scope expansion.
export function buildAlignments(approvedEntries) {
  const terms = new Map(); // folded term -> canonical spelling
  const aliasOwner = new Map(); // folded alias -> canonical term; ambiguous aliases are removed
  for (const entry of approvedEntries) {
    const term = typeof entry?.term === 'string' ? entry.term.trim() : '';
    if (!term) continue;
    terms.set(fold(term), term);
    for (const alias of Array.isArray(entry.aliases) ? entry.aliases : []) {
      if (typeof alias !== 'string' || !alias.trim()) continue;
      const key = fold(alias);
      if (terms.has(key)) continue; // an alias equal to some term is owned by that term
      if (aliasOwner.has(key) && aliasOwner.get(key) !== term) aliasOwner.set(key, null); // ambiguous
      else if (!aliasOwner.has(key)) aliasOwner.set(key, term);
    }
  }
  for (const [key, owner] of aliasOwner) if (owner === null) aliasOwner.delete(key);
  return { terms, aliasOwner };
}

export function alignCandidate(term, alignments) {
  const key = fold(term);
  if (alignments.terms.has(key)) {
    return { approved: true, alignedTo: alignments.terms.get(key), via: 'term' };
  }
  const owner = alignments.aliasOwner.get(key);
  if (owner) return { approved: true, alignedTo: owner, via: 'alias' };
  return { approved: false, alignedTo: null, via: null };
}

// Full scan across the four repos, merged and aligned against approved terms.
// `approvedEntries` are knowledge.json glossary entries (the only approval source).
export async function scanTcpGlossary({ root = defaultRepoRoot(), approved = [] } = {}) {
  const alignments = buildAlignments(approved);
  const repos = {};
  const merged = new Map(); // folded term -> {term, repos:Set, kinds:Set, scannedFiles, approved...}
  for (const repo of REPO_NAMES) {
    const dir = path.join(root, repo);
    let stat = null;
    try { stat = await fsp.stat(dir); } catch { /* absent */ }
    if (!stat?.isDirectory()) {
      repos[repo] = { present: false, ok: false, files: 0, candidates: 0, matchedFiles: 0 };
      continue;
    }
    const scanned = await scanRepo(dir);
    repos[repo] = { present: true, ok: scanned.ok, files: scanned.files, candidates: scanned.candidates.length, matchedFiles: scanned.matchedFiles };
    for (const cand of scanned.candidates) {
      const key = fold(cand.term);
      const entry = merged.get(key) ?? { term: cand.term, repos: new Set(), kinds: new Set() };
      for (const r of cand.repos) entry.repos.add(r);
      for (const k of cand.kinds) entry.kinds.add(k);
      merged.set(key, entry);
    }
  }
  const entries = [...merged.values()]
    .map(e => {
      const a = alignCandidate(e.term, alignments);
      return {
        term: e.term,
        aliases: [],
        approved: a.approved,
        alignedTo: a.alignedTo,
        via: a.via,
        repos: [...e.repos].sort(),
        kinds: [...e.kinds].sort(),
      };
    })
    .sort((x, y) => x.term.localeCompare(y.term));
  return { entries, repos };
}

// Aggregate counts only — never per-term values, so logs and tests cannot leak private identifiers.
export function aggregateCounts(result) {
  const entries = result.entries;
  const repoCounts = {};
  for (const [repo, info] of Object.entries(result.repos)) repoCounts[repo] = { ...info };
  return {
    reposScanned: Object.values(result.repos).filter(r => r.present && r.ok).length,
    reposMissingOrUnreadable: Object.values(result.repos).filter(r => !r.present || !r.ok).length,
    candidatesTotal: entries.length,
    candidatesApproved: entries.filter(e => e.approved).length,
    candidatesUnapproved: entries.filter(e => !e.approved).length,
    alignedByAlias: entries.filter(e => e.approved && e.alignedTo && fold(e.alignedTo) !== fold(e.term)).length,
    repos: repoCounts,
  };
}

// Stable load contract for server integration:
//   const { glossary, generatedAt } = await loadTcpGlossary();
// glossary entries: {term, meaning?, aliases: string[], approved, alignedTo, repos, kinds}.
// Server prompt paths (phraseList, correction, summary) MUST filter to `approved` entries —
// unapproved candidates never leave this machine. A missing or broken file must not stop
// transcription or summaries: the fallback is an empty glossary with generatedAt null.
export async function loadTcpGlossary(file = tcpGlossaryFile()) {
  const empty = { version: 1, generatedAt: null, glossary: [] };
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (!Array.isArray(parsed?.glossary)) return empty;
    return { version: 1, generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : null, glossary: parsed.glossary };
  } catch {
    return empty;
  }
}

const BOUNDARY = 'A-Za-z0-9_-';
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Deterministic local rewrite, applied after OpenCC and before LLM correction.
// Only a scanned identifier that exactly aligns (case-insensitive, whole string) to
// the alias of exactly one approved knowledge term is rewritten to that term — and
// only as a standalone token (no alphanumeric/underscore/hyphen on either side).
// No fuzzy or substring matching, no prefix stripping, no cascading: one combined
// single-pass regex, replacements never re-scanned. Pure string work, no I/O, no network.
//
// createTcpGlossaryAligner compiles the mapping and regex once per glossary version,
// so long meetings do not rebuild them per segment. The returned aligner is pure:
//   const align = createTcpGlossaryAligner(knowledge.glossary, tcpGlossary.glossary);
//   const { text, replacements } = align(segmentText);
// replacements is aggregate per-segment counts: [{surface, approved, count}].
export function createTcpGlossaryAligner(approvedKnowledgeEntries, scannedGlossaryEntries) {
  const alignments = buildAlignments(Array.isArray(approvedKnowledgeEntries) ? approvedKnowledgeEntries : []);
  const surfaces = new Map(); // folded surface -> {surface, approved} | null when conflicting
  for (const entry of Array.isArray(scannedGlossaryEntries) ? scannedGlossaryEntries : []) {
    if (typeof entry?.term !== 'string' || !entry.term.trim()) continue;
    const a = alignCandidate(entry.term, alignments);
    if (!a.approved || a.via !== 'alias') continue; // exact approved terms need no rewrite
    const key = fold(entry.term);
    const existing = surfaces.get(key);
    if (existing && existing.approved !== a.alignedTo) surfaces.set(key, null); // conflicting targets: skip
    else if (!existing) surfaces.set(key, { surface: entry.term, approved: a.alignedTo });
  }
  const active = [...surfaces.values()].filter(Boolean).sort((x, y) => y.surface.length - x.surface.length);
  if (!active.length) return text => ({ text, replacements: [] });
  const lookup = new Map(active.map(e => [fold(e.surface), e]));
  const pattern = new RegExp(
    `(?<![${BOUNDARY}])(${active.map(e => escapeRe(e.surface)).join('|')})(?![${BOUNDARY}])`,
    'gi',
  );
  return text => {
    if (typeof text !== 'string' || !text) return { text, replacements: [] };
    pattern.lastIndex = 0;
    const counts = new Map();
    const rewritten = text.replace(pattern, match => {
      const target = lookup.get(fold(match));
      if (!target || match === target.approved) return match; // already canonical: nothing to fix
      const k = `${target.surface}→${target.approved}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      return target.approved;
    });
    return {
      text: rewritten,
      replacements: [...counts.entries()].map(([k, count]) => {
        const [surface, approved] = k.split('→');
        return { surface, approved, count };
      }),
    };
  };
}

// One-shot convenience wrapper; batch use should compile once with createTcpGlossaryAligner.
export function applyTcpGlossary(text, approvedKnowledgeEntries, scannedGlossaryEntries) {
  return createTcpGlossaryAligner(approvedKnowledgeEntries, scannedGlossaryEntries)(text);
}
