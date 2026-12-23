import { createRequire } from 'node:module';
import { measurePage } from '../rendered/measure.js';
import { emptyMeasurement } from '../rendered/probes.js';

const require = createRequire(import.meta.url);

const MARKER = 'data-kanon-text';

async function measureWithFonts(context, page, { tokens }) {
  const measurement = await page.evaluate(measurePage, { tokens, marker: MARKER });
  const cdp = await context.newCDPSession(page);
  try {
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    for (const entry of measurement.text) {
      if (entry.mark === undefined) continue;
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: `[${MARKER}="${entry.mark}"]` });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      entry.platformFonts = fonts
        .map((f) => ({ familyName: f.familyName, isCustomFont: f.isCustomFont, glyphCount: f.glyphCount }))
        .sort((a, b) => b.glyphCount - a.glyphCount || (a.familyName < b.familyName ? -1 : 1));
      delete entry.mark;
    }
  } finally {
    await cdp.detach();
  }
  await page.evaluate((marker) => document.querySelectorAll(`[${marker}]`).forEach((el) => el.removeAttribute(marker)), MARKER);
  return measurement;
}

// Browser-driver port:
//   engines: { name: version } for the run header
//   launch(name: 'chrome' | 'chromium') -> session { version, open(url, { width, height, colorScheme }) -> visit, close() }
//   visit: { page, consoleErrors: [{ text }], requests: [{ url, method, status, failure }], measure({ tokens }), close() }
//   measure resolves to the measurePage result with platformFonts: [{ familyName, isCustomFont, glyphCount }]
//   added to each visible text element.
// `page` is opaque to the lane; only the accessibility engine adapter of the same family reads it.
export function createPlaywrightBrowserDriver() {
  return {
    engines: { playwright: require('playwright/package.json').version },
    async launch(name) {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch(name === 'chrome' ? { channel: 'chrome' } : {});
      return {
        version: browser.version(),
        async open(url, { width, height, colorScheme }) {
          // axe refuses pages made with browser.newPage(); a page needs an explicit context.
          const context = await browser.newContext({ viewport: { width, height }, colorScheme });
          const consoleErrors = [];
          const requests = [];
          try {
            const page = await context.newPage();
            page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push({ text: m.text() }); });
            page.on('pageerror', (e) => consoleErrors.push({ text: `Uncaught ${e.name}: ${e.message}` }));
            page.on('response', (r) => requests.push({ url: r.url(), method: r.request().method(), status: r.status(), failure: null }));
            page.on('requestfailed', (r) => requests.push({ url: r.url(), method: r.method(), status: null, failure: r.failure()?.errorText ?? 'failed' }));
            await page.goto(url, { waitUntil: 'load' });
            await page.waitForLoadState('networkidle');
            await page.evaluate(() => document.fonts.ready.then(() => undefined));
            return { page, consoleErrors, requests, measure: (input) => measureWithFonts(context, page, input), close: () => context.close() };
          } catch (err) {
            await context.close();
            throw err;
          }
        },
        close: () => browser.close(),
      };
    },
  };
}

// pages: { 'page.html': { consoleErrors, requests, measurement } or { [width]: { consoleErrors, requests, measurement } } },
// measurement as measure() resolves it, defaulting to an empty one. measure calls are recorded.
// Records launches and visits; failLaunch makes launch reject as an absent browser would.
export function createMockBrowserDriver({ pages = {}, version = 'mock', failLaunch = null } = {}) {
  const launched = [];
  const visits = [];
  const measures = [];
  return {
    engines: { 'browser-driver': 'mock' },
    launched,
    visits,
    measures,
    async launch(name) {
      launched.push(name);
      if (failLaunch) throw new Error(failLaunch);
      return {
        version,
        async open(url, viewport) {
          const key = decodeURIComponent(new URL(url).pathname.slice(1));
          visits.push({ page: key, ...viewport });
          const entry = pages[key] ?? {};
          const atWidth = entry[viewport.width] ?? entry;
          return {
            page: { key, width: viewport.width },
            consoleErrors: [...(atWidth.consoleErrors ?? [])],
            requests: [...(atWidth.requests ?? [])],
            measure: async (input) => {
              measures.push({ page: key, width: viewport.width, input });
              return structuredClone({ ...emptyMeasurement(), ...(atWidth.measurement ?? {}) });
            },
            close: async () => {},
          };
        },
        close: async () => {},
      };
    },
  };
}
