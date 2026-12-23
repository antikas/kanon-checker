import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// Accessibility-engine port:
//   name, version
//   ruleCatalogue() -> [{ ruleId, tags }]
//   analyze(page, options) -> { violations: [{ id, tags, nodes }], incomplete: [{ id, tags, nodes }], rulesRun: [id], toolOptions }
// `nodes` is a count; `options` reaches the engine whole.
const summarise = (list) => list.map((r) => ({ id: r.id, tags: [...r.tags], nodes: r.nodes.length }));

export function createAxeEngine() {
  const axe = () => require('axe-core');
  return {
    name: 'axe-core',
    get version() { return axe().version; },
    ruleCatalogue: () => axe().getRules().map((r) => ({ ruleId: r.ruleId, tags: [...r.tags] })),
    async analyze(page, options) {
      const { default: AxeBuilder } = await import('@axe-core/playwright');
      // AxeBuilder#options replaces whatever withTags or disableRules set, so only options() is used.
      const results = await new AxeBuilder({ page }).options(options).analyze();
      const rulesRun = ['violations', 'incomplete', 'passes', 'inapplicable'].flatMap((k) => results[k].map((r) => r.id)).sort();
      return { violations: summarise(results.violations), incomplete: summarise(results.incomplete), rulesRun, toolOptions: results.toolOptions };
    },
  };
}

// results: { 'page.html': { violations, incomplete } or { [width]: { violations, incomplete } } }, nodes as counts.
export function createMockAccessibilityEngine({ results = {}, catalogue = [] } = {}) {
  const calls = [];
  return {
    name: 'axe-core',
    version: 'mock',
    calls,
    ruleCatalogue: () => catalogue.map((r) => ({ ruleId: r.ruleId, tags: [...r.tags] })),
    async analyze(page, options) {
      calls.push({ page: page.key, width: page.width, options });
      const entry = results[page.key] ?? {};
      const atWidth = entry[page.width] ?? entry;
      const violations = atWidth.violations ?? [];
      const incomplete = atWidth.incomplete ?? [];
      return { violations, incomplete, rulesRun: [...violations, ...incomplete].map((r) => r.id).sort(), toolOptions: options };
    },
  };
}
