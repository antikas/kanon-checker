import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAxeEngine } from '../../src/adapters/accessibility-engine.js';
import { createPlaywrightBrowserDriver } from '../../src/adapters/browser-driver.js';
import { createFixedClock } from '../../src/adapters/clock.js';
import { createNodeFileReader } from '../../src/adapters/file-reader.js';
import { createHttpStaticServer } from '../../src/adapters/static-server.js';
import { main } from '../../src/cli.js';
import { resolveBrowser } from '../../src/config.js';
import { AXE_BLOCKING_TAGS, AXE_WARNING_TAGS, axeRunOptions } from '../../src/rendered/rules.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = path.join(repo, 'fixtures', 'rendered');
const env = { KANON_BROWSER: process.env.KANON_BROWSER };

// [page, ruleId, severity, count] per width, sorted as the verdict sorts findings.
const BASE_FINDINGS = [
  ['best-practice.html', 'axe.landmark-complementary-is-top-level', 'warning', 1],
  ['console.html', 'console.error', 'blocking', 1],
  ['image-alt.html', 'axe.image-alt', 'blocking', 1],
  ['missing-image.html', 'network.failed', 'blocking', 1],
];
const OTHER_FINDINGS = [
  ['arial.html', 'font.fallback', 'blocking', 1],
  ['arial.html', 'token.font-family', 'blocking', 1],
  ['clipped.html', 'layout.clipped', 'blocking', 1],
  ['font-missing.html', 'font.fallback', 'blocking', 2],
  ['font-missing.html', 'font.load-failed', 'blocking', 1],
  ['off-token-colour.html', 'token.colour', 'blocking', 1],
  ['off-token-size.html', 'token.font-size', 'blocking', 1],
  ['small-button.html', 'target.min', 'blocking', 1],
  ['target-size.html', 'axe.target-size', 'blocking', 1],
  ['target-size.html', 'target.min', 'blocking', 2],
];
const EXPECTED = {
  390: [...BASE_FINDINGS, ...OTHER_FINDINGS, ['long-headline.html', 'headline.lines', 'warning', 1], ['overflow.html', 'layout.overflow', 'blocking', 1]],
  1440: [...BASE_FINDINGS, ...OTHER_FINDINGS],
};

function table(findings) {
  const counts = new Map();
  for (const f of findings) {
    const key = `${f.page} ${f.ruleId} ${f.severity}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, n]) => `${key} ${n}`).sort();
}

test('the fixture site gives exactly the expected findings at 390 and 1440, in under 90 seconds', async () => {
  const written = new Map();
  const errors = [];
  const started = Date.now();
  const { exitCode, verdict } = await main(['rendered', '--config', path.join(fixture, 'rendered.config.json'), '--out', 'v.json', '--gate'], {
    fileReader: createNodeFileReader(),
    clock: createFixedClock('2026-01-01T00:00:00Z'),
    writeText: (file, text) => written.set(file, text),
    cwd: repo,
    kanonVersion: '0.0.0-test',
    engines: { node: 'test' },
    browserDriver: createPlaywrightBrowserDriver(),
    accessibilityEngine: createAxeEngine(),
    server: createHttpStaticServer(),
    env,
    stdout: () => {},
    stderr: (line) => errors.push(line),
  });
  const seconds = (Date.now() - started) / 1000;
  assert.deepEqual(errors, []);
  assert.equal(exitCode, 1);
  assert.equal(verdict.pages.length, 16);
  for (const width of [390, 1440]) {
    const atWidth = verdict.findings.filter((f) => f.width === width);
    assert.deepEqual(table(atWidth), EXPECTED[width].map(([page, rule, severity, n]) => `${page} ${rule} ${severity} ${n}`).sort(), `width ${width}`);
    assert.ok(atWidth.filter((f) => f.ruleId.startsWith('axe.') && f.ruleId !== 'axe.target-size').every((f) => f.measured === 1), `axe node counts at ${width}`);
  }
  const summary = (width) => ({
    blocking: verdict.findings.filter((f) => f.width === width && f.severity === 'blocking').length,
    warning: verdict.findings.filter((f) => f.width === width && f.severity === 'warning').length,
  });
  assert.deepEqual(summary(390), { blocking: 16, warning: 2 });
  assert.deepEqual(summary(1440), { blocking: 15, warning: 1 });
  assert.deepEqual(verdict.summary, { blocking: 31, warning: 3, allowed: 0 });
  const otherFindings = verdict.findings.filter((f) => !BASE_FINDINGS.some(([page]) => page === f.page));
  assert.deepEqual([390, 1440].map((w) => otherFindings.filter((f) => f.width === w && f.severity === 'blocking').length), [13, 12]);
  assert.deepEqual(otherFindings.filter((f) => f.severity === 'warning').map((f) => `${f.page}@${f.width}`), ['long-headline.html@390']);
  for (const page of ['clean.html', 'scroll-table.html', 'sr-only.html']) {
    assert.deepEqual(verdict.findings.filter((f) => f.page === page), [], page);
  }
  assert.equal(verdict.findings.find((f) => f.ruleId === 'network.failed').measured, 'GET /assets/missing.png 404');
  assert.ok(seconds < 90, `took ${seconds} s`);
});

test('the tag filter and the rule options both take effect in axe', async () => {
  const driver = createPlaywrightBrowserDriver();
  const engine = createAxeEngine();
  const options = axeRunOptions(engine.ruleCatalogue());
  const site = await createHttpStaticServer().start(path.join(fixture, 'site'));
  const session = await driver.launch(resolveBrowser(undefined, env.KANON_BROWSER));
  try {
    const visit = await session.open(`${site.baseUrl}best-practice.html`, { width: 390, height: 900, colorScheme: 'light' });
    try {
      const result = await engine.analyze(visit.page, options);
      assert.deepEqual(result.toolOptions.runOnly, options.runOnly);
      assert.deepEqual(result.toolOptions.rules, options.rules);
      const selected = [...AXE_BLOCKING_TAGS, ...AXE_WARNING_TAGS];
      const tagsOf = new Map(engine.ruleCatalogue().map((r) => [r.ruleId, r.tags]));
      const outside = result.rulesRun.filter((id) => !tagsOf.get(id).some((t) => selected.includes(t)) && !options.rules[id]);
      assert.deepEqual(outside, [], 'rules outside the tag filter ran');
      assert.ok(!result.rulesRun.includes('hidden-content'), 'an experimental rule ran');
      for (const id of ['target-size', 'landmark-complementary-is-top-level', 'image-alt', 'region']) {
        assert.ok(result.rulesRun.includes(id), `${id} did not run`);
      }
      assert.deepEqual(result.violations.map((v) => v.id), ['landmark-complementary-is-top-level']);
    } finally {
      await visit.close();
    }
  } finally {
    await session.close();
    await site.close();
  }
});

test('token values resolve through the browser at each width, and the web font is told apart from a platform font of the same face', async () => {
  const driver = createPlaywrightBrowserDriver();
  const site = await createHttpStaticServer().start(path.join(fixture, 'site'));
  const session = await driver.launch(resolveBrowser(undefined, env.KANON_BROWSER));
  const tokens = [
    { name: '--size-body', value: '1rem' },
    { name: '--size-h1', value: 'clamp(1.75rem, 1.2rem + 2vw, 2.5rem)' },
    { name: '--colour-ink', value: '#1a1a1a' },
    { name: '--font-body', value: '"Fixture Serif", serif' },
  ];
  try {
    const seen = {};
    for (const width of [390, 1440]) {
      const visit = await session.open(`${site.baseUrl}clean.html`, { width, height: 900, colorScheme: 'light' });
      try {
        const m = await visit.measure({ tokens });
        seen[width] = Object.fromEntries(m.tokens.map((t) => [t.name, t]));
        const h1 = m.text.find((t) => t.element === 'main > h1');
        assert.equal(h1.platformFonts.length, 1);
        assert.equal(h1.platformFonts[0].isCustomFont, true);
        assert.notEqual(h1.platformFonts[0].familyName, 'Fixture Serif');
        assert.deepEqual(m.fontFaces.map((f) => f.status), ['loaded']);
      } finally {
        await visit.close();
      }
    }
    assert.equal(seen[390]['--size-body'].fontSize, 18);
    assert.equal(seen[1440]['--size-body'].fontSize, 18);
    assert.equal(seen[390]['--size-h1'].fontSize, 31.5);
    assert.equal(seen[1440]['--size-h1'].fontSize, 45);
    assert.equal(seen[390]['--colour-ink'].colour, 'rgb(26, 26, 26)');
    assert.equal(seen[390]['--colour-ink'].fontSize, null);
    assert.equal(seen[390]['--font-body'].fontFamily, '"Fixture Serif", serif');
    assert.equal(seen[390]['--font-body'].colour, null);
  } finally {
    await session.close();
    await site.close();
  }
});

function httpRequest(baseUrl, requestPath, method = 'GET') {
  const { hostname, port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: requestPath, method, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

// Any Windows account may create a junction, but its target must be absolute. Elsewhere Node ignores the type and makes a symbolic link.
const linkDirectory = (target, link) => fs.symlinkSync(path.resolve(target), link, 'junction');

test('loopback HTTP server boundary holds without a browser', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-http-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const site = path.join(base, 'site');
  fs.mkdirSync(path.join(site, 'about'), { recursive: true });
  fs.mkdirSync(path.join(base, 'outside'));
  fs.writeFileSync(path.join(site, 'index.html'), 'home');
  fs.writeFileSync(path.join(site, 'about', 'index.html'), 'about');
  fs.writeFileSync(path.join(base, 'outside', 'index.html'), 'secret');
  linkDirectory(path.join(base, 'outside'), path.join(site, 'dir'));
  linkDirectory(path.join(site, 'about'), path.join(site, 'inner'));
  linkDirectory(path.join(base, 'nowhere'), path.join(site, 'gone'));
  assert.equal(fs.readFileSync(path.join(site, 'dir', 'index.html'), 'utf8'), 'secret');
  const refused = ['/dir', '/dir/', '/dir/index.html', '/gone/', '/..%2Foutside%2Findex.html', '/%', '//', '/missing.html'];
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(base, 'outside', 'index.html'), path.join(site, 'file.html'), 'file');
    refused.push('/file.html');
  }

  const server = await createHttpStaticServer().start(site);
  t.after(() => server.close());
  for (const method of ['GET', 'HEAD']) {
    for (const [url, body] of [['/', 'home'], ['/index.html', 'home'], ['/about/', 'about'], ['/inner/', 'about'], ['/inner/index.html', 'about']]) {
      const res = await httpRequest(server.baseUrl, url, method);
      assert.equal(res.status, 200, `${method} ${url}`);
      assert.equal(res.headers['content-length'], String(body.length));
      assert.equal(res.body, method === 'HEAD' ? '' : body);
    }
    for (const url of refused) {
      const res = await httpRequest(server.baseUrl, url, method);
      assert.equal(res.status, 404, `${method} ${url}`);
      assert.doesNotMatch(res.body, /secret/);
    }
  }
  assert.equal((await httpRequest(server.baseUrl, '/')).body, 'home');
});
