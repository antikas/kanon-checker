import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createMockAccessibilityEngine } from '../../src/adapters/accessibility-engine.js';
import { createMockBrowserDriver } from '../../src/adapters/browser-driver.js';
import { createFixedClock } from '../../src/adapters/clock.js';
import { createMockFileReader, createNodeFileReader } from '../../src/adapters/file-reader.js';
import { createHttpStaticServer, createMockServer } from '../../src/adapters/static-server.js';
import { main } from '../../src/cli.js';

const root = path.resolve('/virtual/site-repo');
const BASE = 'http://127.0.0.1:4173/';
const HTML = '<!doctype html><title>x</title>';
const PAGES = ['about/index.html', 'index.html', '404.html'];

const CATALOGUE = [
  { ruleId: 'image-alt', tags: ['wcag2a'] },
  { ruleId: 'target-size', tags: ['wcag22aa'] },
  { ruleId: 'landmark-complementary-is-top-level', tags: ['best-practice', 'deprecated'] },
];

function siteFiles(rendered, extraFiles = {}) {
  const files = { 'kanon.config.json': JSON.stringify({ rendered }), 'site/assets/site.css': 'body{}', ...extraFiles };
  for (const page of PAGES) files[`site/${page}`] = HTML;
  return files;
}

const baseSection = (extra = {}) => ({ buildDir: 'site', expectedPages: ['index.html', 'about/index.html', '404.html'], ...extra });

async function run({ files = siteFiles(baseSection()), mtimes, browser = {}, axe = {}, env = {}, args = [] } = {}) {
  const browserDriver = createMockBrowserDriver(browser);
  const accessibilityEngine = createMockAccessibilityEngine({ catalogue: CATALOGUE, ...axe });
  const server = createMockServer(BASE);
  const out = new Map();
  const errors = [];
  const result = await main(['rendered', '--config', 'kanon.config.json', '--out', 'v.json', ...args], {
    fileReader: createMockFileReader(root, files, mtimes),
    clock: createFixedClock('2026-02-03T04:05:06Z'),
    writeText: (file, text) => out.set(file, text),
    cwd: root,
    kanonVersion: '1.2.3',
    engines: { node: 'mock' },
    browserDriver,
    accessibilityEngine,
    server,
    env,
    stdout: () => {},
    stderr: (line) => errors.push(line),
  });
  return { ...result, out, errors, browserDriver, accessibilityEngine, server };
}

const brief = (f) => `${f.page}@${f.width} ${f.ruleId} ${f.severity} ${f.measured}`;

const DEFECTS = {
  browser: {
    version: '156.0',
    pages: {
      'index.html': {
        consoleErrors: [{ text: 'planted' }, { text: 'Failed to load resource: the server responded with a status of 404 (Not Found)' }],
        requests: [
          { url: `${BASE}index.html`, method: 'GET', status: 200, failure: null },
          { url: `${BASE}missing.png`, method: 'GET', status: 404, failure: null },
        ],
      },
      '404.html': { 390: { consoleErrors: [{ text: 'narrow only' }] } },
    },
  },
  axe: {
    results: {
      'about/index.html': {
        violations: [
          { id: 'image-alt', tags: ['wcag2a'], nodes: 2 },
          { id: 'landmark-complementary-is-top-level', tags: ['best-practice', 'deprecated'], nodes: 1 },
        ],
        incomplete: [{ id: 'color-contrast', tags: ['wcag2aa'], nodes: 1 }],
      },
    },
  },
};

test('discovers every page including 404.html and nested pages, visits each at the default widths in light', async () => {
  const { exitCode, verdict, browserDriver, server } = await run();
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.pages, ['404.html', 'about/index.html', 'index.html']);
  assert.deepEqual(verdict.widths, [390, 1440]);
  assert.deepEqual(server.started, [path.join(root, 'site')]);
  assert.deepEqual(browserDriver.visits.map((v) => `${v.page}@${v.width}/${v.colorScheme}`), [
    '404.html@390/light', 'about/index.html@390/light', 'index.html@390/light',
    '404.html@1440/light', 'about/index.html@1440/light', 'index.html@1440/light',
  ]);
  assert.deepEqual(verdict.findings, []);
  assert.deepEqual(verdict.run.counts, { filesScanned: 0, pagesVisited: 3, widths: 2, pageLoads: 6 });
  assert.equal(verdict.run.lane, 'rendered');
  assert.equal(verdict.run.engines['axe-core'], 'mock');
});

test('every rule through the mock adapters, with exact counts', async () => {
  const { exitCode, verdict } = await run(DEFECTS);
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.findings.map(brief), [
    '404.html@390 console.error blocking narrow only',
    'about/index.html@390 axe.image-alt blocking 2',
    'about/index.html@390 axe.landmark-complementary-is-top-level warning 1',
    'about/index.html@1440 axe.image-alt blocking 2',
    'about/index.html@1440 axe.landmark-complementary-is-top-level warning 1',
    'index.html@390 console.error blocking planted',
    'index.html@390 network.failed blocking GET /missing.png 404',
    'index.html@1440 console.error blocking planted',
    'index.html@1440 network.failed blocking GET /missing.png 404',
  ]);
  assert.deepEqual(verdict.summary, { blocking: 7, warning: 2, allowed: 0 });
  assert.deepEqual(verdict.incomplete, [
    { ruleId: 'axe.color-contrast', page: 'about/index.html', width: 390, nodes: 1 },
    { ruleId: 'axe.color-contrast', page: 'about/index.html', width: 1440, nodes: 1 },
  ]);
  const finding = verdict.findings[1];
  assert.equal(finding.expected, '0 nodes');
  assert.equal(finding.fixClass, 'accessibility');
});

test('gate mode exits 1 on blocking findings and 0 on warnings only', async () => {
  assert.equal((await run({ ...DEFECTS, args: ['--gate'] })).exitCode, 1);
  const warnOnly = { results: { 'index.html': { violations: [{ id: 'region', tags: ['best-practice'], nodes: 1 }] } } };
  const { exitCode, verdict } = await run({ axe: warnOnly, args: ['--gate'] });
  assert.equal(verdict.summary.warning, 2);
  assert.equal(exitCode, 0);
});

test('the tag filter and the rule options both reach the engine on every analysis', async () => {
  const { accessibilityEngine } = await run();
  assert.equal(accessibilityEngine.calls.length, 6);
  for (const call of accessibilityEngine.calls) {
    assert.deepEqual(call.options.runOnly, { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] });
    assert.deepEqual(call.options.rules, { 'landmark-complementary-is-top-level': { enabled: true }, 'target-size': { enabled: true } });
  }
});

test('configured widths and colour scheme reach the browser', async () => {
  const { browserDriver } = await run({ files: siteFiles(baseSection({ widths: [320], colorScheme: 'dark' })) });
  assert.deepEqual(browserDriver.visits.map((v) => [v.width, v.colorScheme, v.height]), [[320, 'dark', 900], [320, 'dark', 900], [320, 'dark', 900]]);
});

test('browser selection: chrome by default, rendered.browser, then KANON_BROWSER overrides', async () => {
  assert.deepEqual((await run()).browserDriver.launched, ['chrome']);
  const configured = siteFiles(baseSection({ browser: 'chromium' }));
  assert.deepEqual((await run({ files: configured })).browserDriver.launched, ['chromium']);
  assert.deepEqual((await run({ files: configured, env: { KANON_BROWSER: 'chrome' } })).browserDriver.launched, ['chrome']);
  assert.deepEqual((await run({ env: { KANON_BROWSER: 'chromium' } })).browserDriver.launched, ['chromium']);
  const { verdict } = await run({ env: { KANON_BROWSER: 'chromium' }, browser: { version: '156.0.8078.4' } });
  assert.equal(verdict.run.engines.browser, 'chromium 156.0.8078.4');
});

test('an unknown browser value exits 2 without launching', async () => {
  for (const options of [
    { files: siteFiles(baseSection({ browser: 'firefox' })) },
    { env: { KANON_BROWSER: 'edge' } },
    { files: siteFiles(baseSection({ browser: 'chromium' })), env: { KANON_BROWSER: 'Chrome' } },
  ]) {
    const { exitCode, errors, out, browserDriver } = await run(options);
    assert.equal(exitCode, 2);
    assert.match(errors.join('\n'), /(rendered\.browser|KANON_BROWSER) must be one of chrome, chromium/);
    assert.deepEqual(browserDriver.launched, []);
    assert.equal(out.size, 0);
  }
});

test('a browser that will not launch exits 2', async () => {
  const { exitCode, errors, out } = await run({ browser: { failLaunch: 'Chromium distribution "chrome" is not found' } });
  assert.equal(exitCode, 2);
  assert.match(errors.join('\n'), /browser chrome failed to launch: Chromium distribution "chrome" is not found/);
  assert.equal(out.size, 0);
});

test('an extra page missing from expectedPages exits 2', async () => {
  const { exitCode, errors, browserDriver } = await run({ files: siteFiles(baseSection(), { 'site/extra.html': HTML }) });
  assert.equal(exitCode, 2);
  assert.match(errors.join('\n'), /not in rendered\.expectedPages: extra\.html/);
  assert.deepEqual(browserDriver.launched, []);
});

test('scan tool errors exit 2', async () => {
  const cases = [
    [siteFiles(baseSection({ expectedPages: ['index.html', 'about/index.html', '404.html', 'gone.html'] })), /expected but not built: gone\.html/],
    [{ 'kanon.config.json': JSON.stringify({ rendered: baseSection() }), 'site/a.css': '' }, /no \.html pages/],
    [{ 'kanon.config.json': JSON.stringify({ rendered: baseSection() }), 'other/index.html': HTML }, /buildDir is not a directory/],
    [{ 'kanon.config.json': JSON.stringify({ static: {} }) }, /no "rendered" section/],
    [siteFiles({ buildDir: 'site' }), /expectedPages must be a non-empty/],
    [siteFiles(baseSection({ widths: [] })), /rendered\.widths/],
    [siteFiles(baseSection({ colorScheme: 'sepia' })), /rendered\.colorScheme/],
    [siteFiles(baseSection({ sourceGlobs: ['src/**/*.astro'] })), /sourceGlobs matched no files/],
  ];
  for (const [files, message] of cases) {
    const { exitCode, errors, out } = await run({ files });
    assert.equal(exitCode, 2, message.source);
    assert.match(errors.join('\n'), message);
    assert.equal(out.size, 0);
  }
});

test('a build older than its sources exits 2; a fresh build passes', async () => {
  const files = siteFiles(baseSection({ sourceGlobs: ['src/**/*.astro'] }), { 'src/pages/index.astro': '---\n---' });
  const buildTimes = Object.fromEntries(Object.keys(files).filter((f) => f.startsWith('site/')).map((f) => [f, 1000]));
  const stale = await run({ files, mtimes: { ...buildTimes, 'src/pages/index.astro': 2000 } });
  assert.equal(stale.exitCode, 2);
  assert.match(stale.errors.join('\n'), /stale build/);
  const fresh = await run({ files, mtimes: { ...buildTimes, 'src/pages/index.astro': 500 } });
  assert.equal(fresh.exitCode, 0);
});

test('two runs under a fixed clock give byte-identical JSON', async () => {
  const a = await run(DEFECTS);
  const b = await run(DEFECTS);
  assert.equal(a.text, b.text);
  assert.deepEqual([...a.out.keys()], [path.join(root, 'v.json')]);
});

const TOKENS_CSS = ':root { --ink: #1a1a1a; --paper: #fdfcf8; --font: "Fixture Serif", serif; --body: 1rem; --h1: clamp(1.75rem, 1.2rem + 2vw, 2.5rem); --link: var(--ink); }';
const RESOLVED = [
  { name: '--ink', colour: 'rgb(26, 26, 26)', fontSize: null, fontFamily: null },
  { name: '--paper', colour: 'rgb(253, 252, 248)', fontSize: null, fontFamily: null },
  { name: '--font', colour: null, fontSize: null, fontFamily: '"Fixture Serif", serif' },
  { name: '--body', colour: null, fontSize: 18, fontFamily: null },
];
const FACE = [{ family: '"Fixture Serif"', status: 'loaded' }];
const WEB_FONT = [{ familyName: 'DejaVu Serif', isCustomFont: true, glyphCount: 10 }];
const textAt = (element, over = {}) => ({
  element, hidden: false, color: 'rgb(26, 26, 26)', background: 'rgb(253, 252, 248)', fontSize: 18, fontFamily: '"Fixture Serif", serif', platformFonts: WEB_FONT, ...over,
});
const probed = (over) => ({ tokens: RESOLVED, fontFaces: FACE, text: [textAt('main > h1')], ...over });

const PROBES = {
  pages: {
    'index.html': {
      390: {
        measurement: probed({
          viewport: { scrollWidth: 567, clientWidth: 390 },
          overflowOffenders: [{ element: 'main > div', left: 27, right: 567 }],
          headlines: [{ element: 'main > h1', tag: 'h1', lines: 3 }],
          targets: [{ element: 'button', width: 16, height: 16, inlineLink: false }, { element: 'p > a', width: 50, height: 20, inlineLink: true }],
        }),
      },
      1440: { measurement: probed({ targets: [{ element: 'button', width: 16, height: 16, inlineLink: false }] }) },
    },
    'about/index.html': {
      measurement: probed({
        clipped: [{ element: 'p.clip', hidden: false }, { element: 'span.sr-only', hidden: true }],
        text: [
          textAt('main > h1'),
          textAt('p.plum', { color: 'rgb(59, 42, 92)' }),
          textAt('p.odd', { fontSize: 15 }),
          textAt('p.arial', { fontFamily: 'Arial', platformFonts: [{ familyName: 'Liberation Sans', isCustomFont: false, glyphCount: 9 }] }),
          textAt('span.sr-only', { hidden: true, color: 'buttontext', fontSize: 13.333, fontFamily: 'Arial', platformFonts: undefined }),
        ],
      }),
    },
    '404.html': {
      measurement: probed({
        fontFaces: [{ family: 'Fixture Serif', status: 'error' }],
        text: [
          textAt('main > h1', { platformFonts: [{ familyName: 'DejaVu Serif', isCustomFont: false, glyphCount: 9 }] }),
          textAt('main > p', { platformFonts: [{ familyName: 'DejaVu Serif', isCustomFont: false, glyphCount: 9 }] }),
        ],
      }),
    },
  },
};
const probeSection = (extra = {}) => baseSection({ tokenStylesheets: ['src/tokens.css'], targetMin: 44, ...extra });

test('layout, token and font probes through the mock adapters, with exact counts', async () => {
  const files = siteFiles(probeSection(), { 'src/tokens.css': TOKENS_CSS });
  const { exitCode, verdict, browserDriver } = await run({ files, browser: PROBES });
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.findings.map(brief), [
    '404.html@390 font.fallback blocking main > h1 rendered by DejaVu Serif (platform font); FontFace "Fixture Serif" error',
    '404.html@390 font.fallback blocking main > p rendered by DejaVu Serif (platform font); FontFace "Fixture Serif" error',
    '404.html@390 font.load-failed blocking FontFace "Fixture Serif" status error',
    '404.html@1440 font.fallback blocking main > h1 rendered by DejaVu Serif (platform font); FontFace "Fixture Serif" error',
    '404.html@1440 font.fallback blocking main > p rendered by DejaVu Serif (platform font); FontFace "Fixture Serif" error',
    '404.html@1440 font.load-failed blocking FontFace "Fixture Serif" status error',
    'about/index.html@390 font.fallback blocking p.arial rendered by Liberation Sans (platform font); family "Arial" is not a token web font',
    'about/index.html@390 layout.clipped blocking p.clip: text cut off by its overflow box',
    'about/index.html@390 token.colour blocking p.plum color rgb(59, 42, 92)',
    'about/index.html@390 token.font-family blocking p.arial Arial',
    'about/index.html@390 token.font-size blocking p.odd 15px',
    'about/index.html@1440 font.fallback blocking p.arial rendered by Liberation Sans (platform font); family "Arial" is not a token web font',
    'about/index.html@1440 layout.clipped blocking p.clip: text cut off by its overflow box',
    'about/index.html@1440 token.colour blocking p.plum color rgb(59, 42, 92)',
    'about/index.html@1440 token.font-family blocking p.arial Arial',
    'about/index.html@1440 token.font-size blocking p.odd 15px',
    'index.html@390 headline.lines warning main > h1 3 lines',
    'index.html@390 layout.overflow blocking document scrollWidth 567px > clientWidth 390px; offenders: main > div (right edge 567px)',
    'index.html@390 target.min blocking button 16px x 16px',
    'index.html@1440 target.min blocking button 16px x 16px',
  ]);
  assert.deepEqual(verdict.summary, { blocking: 19, warning: 1, allowed: 0 });
  assert.equal(verdict.targetMin, 44);
  assert.equal(verdict.headlineMaxLines, 2);
  assert.equal(browserDriver.measures.length, 6);
  for (const call of browserDriver.measures) {
    assert.deepEqual(call.input.tokens, [
      { name: '--ink', value: '#1a1a1a' },
      { name: '--paper', value: '#fdfcf8' },
      { name: '--font', value: '"Fixture Serif", serif' },
      { name: '--body', value: '1rem' },
      { name: '--h1', value: 'clamp(1.75rem, 1.2rem + 2vw, 2.5rem)' },
      { name: '--link', value: '#1a1a1a' },
    ]);
  }
});

test('probe limits: targetMin defaults to 24 and headlineMaxLines to 2, both configurable', async () => {
  const files = siteFiles(probeSection({ targetMin: undefined }), { 'src/tokens.css': TOKENS_CSS });
  const defaults = await run({ files, browser: PROBES });
  assert.equal(defaults.verdict.targetMin, 24);
  assert.deepEqual(defaults.verdict.findings.filter((f) => f.ruleId === 'target.min').map((f) => f.width), [390, 1440]);
  const loose = await run({ files: siteFiles(probeSection({ targetMin: 12, headlineMaxLines: 3 }), { 'src/tokens.css': TOKENS_CSS }), browser: PROBES });
  assert.deepEqual(loose.verdict.findings.filter((f) => ['target.min', 'headline.lines'].includes(f.ruleId)), []);
});

test('without a token stylesheet the token and font rules do not apply', async () => {
  const bare = { pages: { 'index.html': { measurement: { text: [textAt('p', { color: 'rgb(1, 2, 3)', platformFonts: [] })], fontFaces: [{ family: 'X', status: 'error' }] } } } };
  const { verdict, browserDriver } = await run({ browser: bare });
  assert.deepEqual(verdict.findings, []);
  assert.deepEqual(browserDriver.measures[0].input, { tokens: [] });
});

test('probe configuration errors exit 2', async () => {
  const cases = [
    [siteFiles(probeSection()), /cannot read token stylesheet/],
    [siteFiles(probeSection(), { 'src/tokens.css': 'body { color: red; }' }), /declare no custom properties/],
    [siteFiles(probeSection({ targetMin: 0 }), { 'src/tokens.css': TOKENS_CSS }), /rendered\.targetMin/],
    [siteFiles(probeSection({ targetMin: '44px' }), { 'src/tokens.css': TOKENS_CSS }), /rendered\.targetMin/],
    [siteFiles(probeSection({ headlineMaxLines: 1.5 }), { 'src/tokens.css': TOKENS_CSS }), /rendered\.headlineMaxLines/],
    [siteFiles(probeSection({ tokenStylesheets: [''] }), { 'src/tokens.css': TOKENS_CSS }), /rendered\.tokenStylesheets/],
  ];
  for (const [files, message] of cases) {
    const { exitCode, errors, out, browserDriver } = await run({ files });
    assert.equal(exitCode, 2, message.source);
    assert.match(errors.join('\n'), message);
    assert.equal(out.size, 0);
    assert.deepEqual(browserDriver.launched, []);
  }
});

// Starts the real server adapter over a stand-in for http.createServer, so no socket is opened.
async function captureHandler(t, rootDir) {
  let handler;
  const listened = [];
  t.mock.method(http, 'createServer', (fn) => {
    handler = fn;
    return {
      once() {},
      listen(port, host, ready) { listened.push([port, host]); ready(); },
      address: () => ({ port: 4321 }),
      closeAllConnections() {},
      close(done) { done(); },
    };
  });
  await createHttpStaticServer().start(rootDir);
  assert.deepEqual(listened, [[0, '127.0.0.1']]);
  return (url, method = 'GET') => {
    const seen = { status: null, headers: {}, body: null };
    const res = {
      writeHead(status, headers = {}) { seen.status = status; seen.headers = headers; return res; },
      end(body) { seen.body = body === undefined ? null : String(body); return res; },
    };
    handler({ method, url }, res);
    return seen;
  };
}

function tempTree(t, files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-serve-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(base, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return base;
}

test('static server serves regular files and directory indexes for GET and HEAD', async (t) => {
  const base = tempTree(t, { 'site/index.html': 'home', 'site/about/index.html': 'about', 'site/a b.css': 'p{}', 'site/..note.txt': 'note', 'site/empty.txt': '' });
  const request = await captureHandler(t, path.join(base, 'site'));
  const cases = [
    ['/', 'home', 'text/html; charset=utf-8'],
    ['/index.html?v=1', 'home', 'text/html; charset=utf-8'],
    ['/about', 'about', 'text/html; charset=utf-8'],
    ['/about/', 'about', 'text/html; charset=utf-8'],
    ['/a%20b.css', 'p{}', 'text/css; charset=utf-8'],
    ['/..note.txt', 'note', 'text/plain; charset=utf-8'],
    ['/empty.txt', '', 'text/plain; charset=utf-8'],
  ];
  for (const [url, body, type] of cases) {
    for (const method of ['GET', 'HEAD']) {
      const res = request(url, method);
      assert.equal(res.status, 200, `${method} ${url}`);
      assert.equal(res.headers['content-type'], type);
      assert.equal(res.headers['content-length'], body.length);
      assert.equal(res.body, method === 'HEAD' ? null : body);
    }
  }
  assert.equal(request('/', 'POST').status, 405);
});

// Any Windows account may create a junction, but its target must be absolute. Elsewhere Node ignores the type and makes a symbolic link.
const linkDirectory = (target, link) => fs.symlinkSync(path.resolve(target), link, 'junction');

test('static server refuses links that leave the physical build directory', async (t) => {
  const base = tempTree(t, {
    'site/index.html': 'home',
    'site/real/index.html': 'real',
    'site/linked-index/keep.txt': 'keep',
    'outside/index.html': 'secret',
    'outside/deep/page.html': 'secret',
    'site-other/index.html': 'secret',
  });
  const site = path.join(base, 'site');
  const outside = path.join(base, 'outside');
  linkDirectory(outside, path.join(site, 'dir'));
  linkDirectory(outside, path.join(site, 'real', 'nested'));
  linkDirectory(path.join(base, 'site-other'), path.join(site, 'sibling'));
  linkDirectory(path.join(base, 'nowhere'), path.join(site, 'gone'));
  linkDirectory(path.join(site, 'real'), path.join(site, 'inner'));
  linkDirectory(site, path.join(base, 'root-link'));
  linkDirectory(base, path.join(base, 'alias'));
  const reachable = ['dir/index.html', 'dir/deep/page.html', 'real/nested/index.html', 'inner/nested/deep/page.html', 'sibling/index.html'];
  const refused = [...reachable.map((name) => `/${name}`), '/dir', '/dir/', '/real/nested/', '/inner/nested/', '/sibling/', '/gone', '/gone/', '/gone/index.html'];
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(outside, 'index.html'), path.join(site, 'file.html'), 'file');
    fs.symlinkSync(path.join(outside, 'index.html'), path.join(site, 'linked-index', 'index.html'), 'file');
    fs.symlinkSync(path.join(base, 'nowhere'), path.join(site, 'dangling.html'), 'file');
    reachable.push('file.html', 'linked-index/index.html');
    refused.push('/file.html', '/linked-index/', '/linked-index/index.html', '/dangling.html');
  }
  for (const name of reachable) assert.equal(fs.readFileSync(path.join(site, name), 'utf8'), 'secret', name);
  assert.ok(fs.lstatSync(path.join(site, 'gone')).isSymbolicLink());

  for (const served of [site, path.join(base, 'root-link'), path.join(base, 'alias', 'site')]) {
    const request = await captureHandler(t, served);
    assert.equal(request('/').body, 'home');
    assert.equal(request('/real/').body, 'real');
    assert.equal(request('/inner/').body, 'real');
    assert.equal(request('/inner/index.html').body, 'real');
    for (const url of refused) {
      for (const method of ['GET', 'HEAD']) {
        const res = request(url, method);
        assert.equal(res.status, 404, `${method} ${url}`);
        assert.doesNotMatch(String(res.body), /secret/);
      }
    }
    http.createServer.mock.restore();
  }
});

test('enumeration follows a linked root and omits every linked entry below it', (t) => {
  const base = tempTree(t, { 'site/index.html': 'home', 'site/real/index.html': 'real', 'outside/page.html': 'secret' });
  const site = path.join(base, 'site');
  linkDirectory(path.join(base, 'outside'), path.join(site, 'dir'));
  linkDirectory(path.join(site, 'real'), path.join(site, 'inner'));
  linkDirectory(path.join(base, 'nowhere'), path.join(site, 'gone'));
  linkDirectory(site, path.join(base, 'alias'));
  if (process.platform !== 'win32') fs.symlinkSync(path.join(base, 'outside', 'page.html'), path.join(site, 'file.html'), 'file');
  const fileReader = createNodeFileReader();
  for (const dir of [site, path.join(base, 'alias')]) {
    assert.deepEqual(fileReader.listFiles(dir), [path.join(dir, 'index.html'), path.join(dir, 'real', 'index.html')]);
  }
  assert.equal(fileReader.stat(path.join(site, 'dir')), 'dir');
  assert.equal(fileReader.readText(path.join(site, 'dir', 'page.html')), 'secret');
});

test('static server refuses malformed, escaping, missing and unreadable requests without throwing', async (t) => {
  const base = tempTree(t, { 'site/index.html': 'home', 'site/busy.html': 'busy', 'secret.html': 'secret' });
  fs.mkdirSync(path.join(base, 'site', 'bare'));
  const request = await captureHandler(t, path.join(base, 'site'));
  for (const url of ['//', 'http://[', '/%', '/%E0%A4%A', '/%00', '/..%2Fsecret.html', '/%2e%2e%2fsecret.html', '/..%5Csecret.html', '/missing.html', '/bare/']) {
    assert.equal(request(url).status, 404, url);
  }
  const readFileSync = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.basename(String(file)) === 'busy.html') throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    return readFileSync(file, ...rest);
  });
  assert.equal(request('/busy.html').status, 404);
  assert.equal(request('/').status, 200);
});

test('a build or source directory that cannot be listed exits 2 before any browser starts', async (t) => {
  const base = tempTree(t, {
    'kanon.config.json': JSON.stringify({ rendered: { buildDir: 'site', expectedPages: ['index.html'], sourceRoot: 'src', sourceGlobs: ['**/*.css'] } }),
    'src/a.css': 'body{}',
    'src/locked/b.css': 'body{}',
    'site/index.html': HTML,
    'site/hidden/page.html': HTML,
  });
  const readdirSync = fs.readdirSync;
  for (const blocked of [path.join(base, 'site', 'hidden'), path.join(base, 'src', 'locked')]) {
    if (blocked.endsWith('locked')) fs.rmSync(path.join(base, 'site', 'hidden'), { recursive: true });
    const listing = t.mock.method(fs, 'readdirSync', (dir, ...rest) => {
      if (dir === blocked) throw Object.assign(new Error('EACCES: permission denied, scandir'), { code: 'EACCES' });
      return readdirSync(dir, ...rest);
    });
    const browserDriver = createMockBrowserDriver({});
    const errors = [];
    const written = [];
    const result = await main(['rendered', '--config', 'kanon.config.json', '--out', 'v.json'], {
      fileReader: createNodeFileReader(),
      clock: createFixedClock('2026-02-03T04:05:06Z'),
      writeText: (file) => written.push(file),
      cwd: base,
      kanonVersion: '1.2.3',
      engines: { node: 'mock' },
      browserDriver,
      accessibilityEngine: createMockAccessibilityEngine({ catalogue: CATALOGUE }),
      server: createMockServer(BASE),
      stdout: () => {},
      stderr: (line) => errors.push(line),
    });
    listing.mock.restore();
    assert.equal(result.exitCode, 2, blocked);
    assert.ok(errors.join('\n').includes(`cannot list directory ${blocked}`), errors.join('\n'));
    assert.deepEqual(written, []);
    assert.deepEqual(browserDriver.launched, []);
  }
});
