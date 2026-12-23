import { makeFinding } from '../verdict.js';

export const AXE_BLOCKING_TAGS = Object.freeze(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
export const AXE_WARNING_TAGS = Object.freeze(['best-practice']);
export const AXE_BLOCKING_RULES = Object.freeze(['target-size']);

export const RULES = Object.freeze({
  'console.error': { severity: 'blocking', expected: 'no console errors', fixClass: 'script' },
  'network.failed': { severity: 'blocking', expected: 'every request succeeds with HTTP status below 400', fixClass: 'resource' },
});
export const AXE_EXPECTED = '0 nodes';
export const AXE_FIX_CLASS = 'accessibility';

const hasAny = (tags, wanted) => tags.some((tag) => wanted.includes(tag));

// One options object carries both the tag filter and the rule switches: axe takes a single
// options value, so setting rules separately would replace runOnly.
// catalogue: [{ ruleId, tags }] as the engine reports it. axe skips rules tagged `deprecated`
// under a tag filter; those carrying a selected tag are switched on so the filter means what it says.
export function axeRunOptions(catalogue) {
  const selected = [...AXE_BLOCKING_TAGS, ...AXE_WARNING_TAGS];
  const rules = {};
  for (const id of AXE_BLOCKING_RULES) rules[id] = { enabled: true };
  for (const { ruleId, tags } of catalogue) {
    if (tags.includes('deprecated') && !tags.includes('experimental') && hasAny(tags, selected)) rules[ruleId] = { enabled: true };
  }
  const sortedRules = {};
  for (const id of Object.keys(rules).sort()) sortedRules[id] = rules[id];
  return { runOnly: { type: 'tag', values: selected }, rules: sortedRules };
}

export function axeSeverity(id, tags) {
  if (AXE_BLOCKING_RULES.includes(id) || hasAny(tags, AXE_BLOCKING_TAGS)) return 'blocking';
  return 'warning';
}

// result: { violations: [{ id, tags, nodes }], incomplete: [{ id, tags, nodes }] }, nodes a count.
export function axeFindings(page, width, result) {
  const findings = result.violations.map((v) => makeFinding({
    ruleId: `axe.${v.id}`,
    severity: axeSeverity(v.id, v.tags),
    page,
    width,
    measured: v.nodes,
    expected: AXE_EXPECTED,
    fixClass: AXE_FIX_CLASS,
  }));
  const incomplete = result.incomplete.map((v) => ({ ruleId: `axe.${v.id}`, page, width, nodes: v.nodes }));
  return { findings, incomplete };
}

// Chromium reports every failed subresource as a console error too; network.failed owns those.
export function isResourceLoadError(text) {
  return /^Failed to load resource\b/.test(text);
}

function withoutOrigin(text, baseUrl) {
  const origin = new URL(baseUrl).origin;
  return text.split(origin).join('');
}

export function consoleFindings(page, width, messages, baseUrl) {
  const rule = RULES['console.error'];
  return messages
    .filter((m) => !isResourceLoadError(m.text))
    .map((m) => makeFinding({
      ruleId: 'console.error',
      severity: rule.severity,
      page,
      width,
      measured: withoutOrigin(m.text, baseUrl) || '(empty message)',
      expected: rule.expected,
      fixClass: rule.fixClass,
    }));
}

// requests: [{ url, method, status, failure }]; status is null when no response arrived.
export function networkFindings(page, width, requests, baseUrl) {
  const rule = RULES['network.failed'];
  const out = [];
  for (const r of requests) {
    let measured;
    if (r.failure) measured = `${r.method} ${withoutOrigin(r.url, baseUrl)} failed: ${r.failure}`;
    else if (Number.isInteger(r.status) && r.status >= 400) measured = `${r.method} ${withoutOrigin(r.url, baseUrl)} ${r.status}`;
    else continue;
    out.push(makeFinding({ ruleId: 'network.failed', severity: rule.severity, page, width, measured, expected: rule.expected, fixClass: rule.fixClass }));
  }
  return out;
}
