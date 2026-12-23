import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  axeFindings, axeRunOptions, axeSeverity, consoleFindings, isResourceLoadError, networkFindings,
} from '../../src/rendered/rules.js';

const BASE = 'http://127.0.0.1:5000/';

test('axe severity: WCAG A/AA tags and target-size block, best-practice warns', () => {
  for (const tag of ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']) assert.equal(axeSeverity('x', ['cat.x', tag]), 'blocking', tag);
  assert.equal(axeSeverity('target-size', ['cat.sensory-and-visual-cues']), 'blocking');
  assert.equal(axeSeverity('region', ['cat.keyboard', 'best-practice']), 'warning');
  assert.equal(axeSeverity('both', ['best-practice', 'wcag2a']), 'blocking');
});

test('axe run options carry the tag filter and the rule switches together', () => {
  const options = axeRunOptions([
    { ruleId: 'image-alt', tags: ['wcag2a'] },
    { ruleId: 'landmark-complementary-is-top-level', tags: ['best-practice', 'deprecated'] },
    { ruleId: 'old-wcag', tags: ['wcag2a', 'deprecated'] },
    { ruleId: 'hidden-content', tags: ['best-practice', 'experimental'] },
    { ruleId: 'obsolete', tags: ['wcag2a-obsolete', 'deprecated'] },
  ]);
  assert.deepEqual(options.runOnly, { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] });
  assert.deepEqual(options.rules, {
    'landmark-complementary-is-top-level': { enabled: true },
    'old-wcag': { enabled: true },
    'target-size': { enabled: true },
  });
});

test('axe findings: one per rule, page and width with the node count; incomplete is listed only', () => {
  const { findings, incomplete } = axeFindings('a.html', 390, {
    violations: [
      { id: 'image-alt', tags: ['wcag2a'], nodes: 3 },
      { id: 'landmark-complementary-is-top-level', tags: ['best-practice'], nodes: 1 },
      { id: 'target-size', tags: ['wcag22aa'], nodes: 2 },
    ],
    incomplete: [{ id: 'color-contrast', tags: ['wcag2aa'], nodes: 4 }],
  });
  assert.deepEqual(findings.map((f) => [f.ruleId, f.severity, f.page, f.width, f.measured]), [
    ['axe.image-alt', 'blocking', 'a.html', 390, 3],
    ['axe.landmark-complementary-is-top-level', 'warning', 'a.html', 390, 1],
    ['axe.target-size', 'blocking', 'a.html', 390, 2],
  ]);
  assert.deepEqual(incomplete, [{ ruleId: 'axe.color-contrast', page: 'a.html', width: 390, nodes: 4 }]);
});

test('console.error: one per message, resource-load errors excluded, origin stripped', () => {
  assert.equal(isResourceLoadError('Failed to load resource: the server responded with a status of 404 (Not Found)'), true);
  assert.equal(isResourceLoadError('Failed to load the widget'), false);
  const findings = consoleFindings('c.html', 1440, [
    { text: 'boom' },
    { text: 'Failed to load resource: net::ERR_CONNECTION_REFUSED' },
    { text: `Uncaught TypeError: x is undefined at ${BASE}assets/app.js:3` },
  ], BASE);
  assert.deepEqual(findings.map((f) => [f.ruleId, f.severity, f.measured]), [
    ['console.error', 'blocking', 'boom'],
    ['console.error', 'blocking', 'Uncaught TypeError: x is undefined at /assets/app.js:3'],
  ]);
});

test('network.failed: a failed request or a status of 400 or above', () => {
  const findings = networkFindings('n.html', 390, [
    { url: `${BASE}n.html`, method: 'GET', status: 200, failure: null },
    { url: `${BASE}moved`, method: 'GET', status: 399, failure: null },
    { url: `${BASE}missing.png`, method: 'GET', status: 404, failure: null },
    { url: `${BASE}bad`, method: 'GET', status: 400, failure: null },
    { url: `${BASE}api`, method: 'POST', status: 500, failure: null },
    { url: `${BASE}font.woff2`, method: 'GET', status: null, failure: 'net::ERR_ABORTED' },
  ], BASE);
  assert.deepEqual(findings.map((f) => [f.ruleId, f.severity, f.measured]), [
    ['network.failed', 'blocking', 'GET /missing.png 404'],
    ['network.failed', 'blocking', 'GET /bad 400'],
    ['network.failed', 'blocking', 'POST /api 500'],
    ['network.failed', 'blocking', 'GET /font.woff2 failed: net::ERR_ABORTED'],
  ]);
});
