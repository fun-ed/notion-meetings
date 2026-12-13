const rules = {
  'source-locator-v1': {
    name: '來源定位', kind: 'script',
    run: ({ locator }, source) => ({ passed: locator === source.locator, observed: locator || '缺少來源定位' }),
  },
  'document-shape-v1': {
    name: '文件欄位檢查', kind: 'script',
    run: ({ title, locator }) => {
      const missing = [!title?.trim() && '標題', !locator?.trim() && '來源定位'].filter(Boolean);
      return { passed: !missing.length, observed: missing.length ? `缺少${missing.join('、')}` : '標題與定位齊全' };
    },
  },
  'citation-match-v1': {
    name: '引用對照', kind: 'eval',
    run: ({ citation }, source) => {
      const score = Number(citation?.sourceId === source.id) + Number(citation?.locator === source.locator);
      return { passed: score === 2, observed: `${score}/2`, score, threshold: 2 };
    },
  },
};

export const conditionChecks = {
  scriptCheck: { 'document-shape-v1': rules['document-shape-v1'].name },
  evalCheck: { 'citation-match-v1': rules['citation-match-v1'].name },
};

export function factoryOutput({ title, source }, number) {
  // The first fixture omits its reference. The corrected fixture restores it from the approved source.
  return { title, locator: number > 1 ? source.locator : '',
    citation: number > 1 ? { sourceId: source.id, locator: source.locator } : null };
}

export function runFactoryChecks(item, { candidate, implementationApproval, settings }) {
  const { scriptCheck, evalCheck } = implementationApproval.basis;
  const selected = new Set(['source-locator-v1', settings.eval === 'trace-v1' && 'citation-match-v1', scriptCheck, evalCheck].filter(Boolean));
  const output = candidate.output ?? factoryOutput(item, candidate.number);
  return [...selected].map(id => {
    const { name, kind, run } = rules[id];
    const { passed, ...details } = run(output, item.source);
    return { id, name, kind, outcome: passed ? 'pass' : 'fail', ...details };
  });
}
