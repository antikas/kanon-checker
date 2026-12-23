import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixedClock } from '../../src/adapters/clock.js';
import { globToRegExp } from '../../src/glob.js';
import { buildVerdict, exitCodeFor, makeFinding, serializeVerdict, VERDICT_SCHEMA } from '../../src/verdict.js';

const base = { ruleId: 'r', severity: 'blocking', measured: 'm', expected: 'e', fixClass: 'f' };
const run = (mode) => ({
  lane: 'static', mode, kanonVersion: '0.0.0', engines: { z: '1', a: '2' }, baseCommit: null,
  generatedAt: '2026-01-01T00:00:00.000Z', counts: { filesScanned: 1, pagesVisited: 0 },
});

test('a finding carries rule id, severity, location, measured, expected and fix class', () => {
  assert.deepEqual(Object.keys(makeFinding({ ...base, file: 'a', line: 1 })), ['ruleId', 'severity', 'file', 'line', 'measured', 'expected', 'fixClass']);
  assert.deepEqual(Object.keys(makeFinding({ ...base, page: 'p.html', width: 390 })), ['ruleId', 'severity', 'page', 'width', 'measured', 'expected', 'fixClass']);
  assert.throws(() => makeFinding({ ...base, severity: 'info', file: 'a', line: 1 }));
  assert.throws(() => makeFinding({ ...base, file: 'a', line: 0 }));
  assert.throws(() => makeFinding({ ...base, file: 'a', line: 1, page: 'p', width: 1 }));
  assert.throws(() => makeFinding({ ...base, file: 'a', line: 1, fixClass: '' }));
});

test('verdict is versioned, sorted and summarised; exit codes follow the mode', () => {
  const findings = [
    makeFinding({ ...base, file: 'b', line: 1 }),
    makeFinding({ ...base, file: 'a', line: 9, severity: 'warning' }),
    makeFinding({ ...base, file: 'a', line: 2 }),
  ];
  const report = buildVerdict({ run: run('report'), findings });
  assert.equal(report.schema, VERDICT_SCHEMA);
  assert.deepEqual(Object.keys(report.run.engines), ['a', 'z']);
  assert.deepEqual(report.findings.map((f) => `${f.file}:${f.line}`), ['a:2', 'a:9', 'b:1']);
  assert.deepEqual(report.summary, { blocking: 2, warning: 1, allowed: 0 });
  assert.equal(exitCodeFor(report), 0);
  assert.equal(exitCodeFor(buildVerdict({ run: run('gate'), findings })), 1);
  assert.equal(exitCodeFor(buildVerdict({ run: run('gate'), findings: [findings[1]] })), 0);
  assert.equal(serializeVerdict(report), serializeVerdict(buildVerdict({ run: run('report'), findings: [...findings].reverse() })));
});

test('fixed clock is fixed', () => {
  const clock = createFixedClock('2026-01-01T00:00:00Z');
  assert.equal(clock.now(), clock.now());
  assert.throws(() => createFixedClock('not a time'));
});

test('globs', () => {
  const re = globToRegExp('src/**/*.{astro,tsx}');
  assert.ok(re.test('src/a.astro'));
  assert.ok(re.test('src/x/y/b.tsx'));
  assert.ok(!re.test('src/a.css'));
  assert.ok(!re.test('srcx/a.astro'));
  assert.ok(globToRegExp('./tokens/*.css').test('tokens/t.css'));
  assert.ok(!globToRegExp('tokens/*.css').test('tokens/x/t.css'));
});
