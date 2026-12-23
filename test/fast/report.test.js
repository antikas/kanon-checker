import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockAccessibilityEngine } from '../../src/adapters/accessibility-engine.js';
import { createMockBrowserDriver } from '../../src/adapters/browser-driver.js';
import { createFixedClock, createSystemClock } from '../../src/adapters/clock.js';
import { createMockFileReader, createNodeFileReader } from '../../src/adapters/file-reader.js';
import { createMockServer } from '../../src/adapters/static-server.js';
import { main } from '../../src/cli.js';
import { countedLocationOf, locationOf, renderReport } from '../../src/report/render.js';
import { serializeVerdict } from '../../src/verdict.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const renderedFixture = path.join(repo, 'fixtures', 'report', 'rendered.verdict.json');
const FIXED = '2026-01-01T00:00:00.000Z';

const noClock = { now: () => { throw new Error('the report must not read the clock'); } };

async function staticDefectiveVerdict() {
  const result = await main(['static', '--config', path.join(repo, 'fixtures', 'static', 'defective.config.json'), '--out', 'v.json'], {
    fileReader: createNodeFileReader(),
    clock: createFixedClock(FIXED),
    writeText: () => {},
    cwd: os.tmpdir(),
    kanonVersion: '0.0.0-test',
    engines: { node: 'test' },
    stdout: () => {},
    stderr: () => {},
  });
  return JSON.parse(result.text);
}

function renderedVerdict() {
  return JSON.parse(fs.readFileSync(renderedFixture, 'utf8'));
}

// Splits a markdown table row on unescaped pipes and undoes the cell escaping.
function parseRow(line) {
  assert.ok(line.startsWith('|') && line.endsWith('|'), `not a table row: ${line}`);
  const cells = [];
  let current = '';
  for (let i = 1; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      current += line[i + 1];
      i += 1;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  return cells.map((c) => c.replace(/<br>/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}

// The table that starts at the first line after `heading`, as { header, rows }.
function tableAfter(lines, heading, from = 0) {
  const at = lines.indexOf(heading, from);
  assert.notEqual(at, -1, `missing heading ${heading}`);
  let i = at + 1;
  while (i < lines.length && !lines[i].startsWith('|')) i += 1;
  const header = parseRow(lines[i]);
  const rows = [];
  for (i += 2; i < lines.length && lines[i].startsWith('|'); i += 1) rows.push(parseRow(lines[i]));
  return { header, rows, rawRows: lines.slice(at, i).filter((l) => l.startsWith('|')).slice(2) };
}

function sections(markdown) {
  const lines = markdown.split('\n');
  const starts = lines.map((l, i) => (l.startsWith('## ') ? i : -1)).filter((i) => i >= 0);
  return starts.map((start, k) => ({ title: lines[start], lines: lines.slice(start, starts[k + 1] ?? lines.length) }));
}

function expectedCounts(findings) {
  const map = new Map();
  for (const f of findings) {
    const key = `${f.ruleId} ${f.severity}`;
    if (!map.has(key)) map.set(key, { findings: 0, locations: new Set() });
    map.get(key).findings += 1;
    map.get(key).locations.add(f.file !== undefined ? f.file : `${f.page}@${f.width}`);
  }
  const out = {};
  for (const [key, v] of map) out[key] = { findings: v.findings, locations: v.locations.size };
  return out;
}

function parsedCounts(lines) {
  const { rows } = tableAfter(lines, '### Counts');
  return countsFromRows(rows);
}

function countsFromRows(rows) {
  const out = {};
  let total;
  for (const [rule, severity, findings, locations] of rows) {
    if (rule === 'Total') total = { findings: Number(findings), locations: Number(locations) };
    else out[`${rule} ${severity}`] = { findings: Number(findings), locations: Number(locations) };
  }
  return { perRule: out, total };
}

function sum(findings, severity) {
  return findings.filter((f) => f.severity === severity).length;
}

test('count tables parsed back from the report equal the counts computed from the JSON', async () => {
  const verdicts = [await staticDefectiveVerdict(), renderedVerdict()];
  const markdown = renderReport(verdicts);
  const [staticSection, renderedSection, totals] = sections(markdown);
  assert.equal(staticSection.title, '## Verdict 1: static');
  assert.equal(renderedSection.title, '## Verdict 2: rendered');
  assert.equal(totals.title, '## Totals');

  for (const [section, verdict] of [[staticSection, verdicts[0]], [renderedSection, verdicts[1]]]) {
    const { perRule, total } = parsedCounts(section.lines);
    assert.deepEqual(perRule, expectedCounts(verdict.findings));
    assert.equal(total.findings, verdict.findings.length);
    assert.ok(section.lines.includes(`Summary: ${sum(verdict.findings, 'blocking')} blocking, ${sum(verdict.findings, 'warning')} warning, ${verdict.allowed.length} allowed.`));
  }

  const { perRule, total } = countsFromRows(tableAfter(totals.lines, '## Totals').rows);
  const all = verdicts.flatMap((v) => v.findings);
  assert.deepEqual(perRule, expectedCounts(all));
  assert.equal(total.findings, all.length);
  assert.ok(totals.lines.includes(`Summary: ${sum(all, 'blocking')} blocking, ${sum(all, 'warning')} warning, 0 allowed.`));

  assert.equal(parsedCounts(staticSection.lines).total.findings, 7);
  assert.equal(parsedCounts(renderedSection.lines).total.findings, 34);
});

test('adding one finding in memory changes exactly that rule and the totals by one', async () => {
  const before = await staticDefectiveVerdict();
  const after = structuredClone(before);
  after.findings.push({ ...after.findings.find((f) => f.ruleId === 'static.px-font-size'), line: 99, measured: '11px' });
  const parse = (v) => {
    const [section, totals] = sections(renderReport([v]));
    return { section: parsedCounts(section.lines), totals: countsFromRows(tableAfter(totals.lines, '## Totals').rows) };
  };
  const a = parse(before);
  const b = parse(after);
  for (const key of Object.keys(a.section.perRule)) {
    const delta = key === 'static.px-font-size blocking' ? 1 : 0;
    assert.equal(b.section.perRule[key].findings, a.section.perRule[key].findings + delta, key);
  }
  assert.equal(b.section.total.findings, a.section.total.findings + 1);
  assert.equal(b.totals.total.findings, a.totals.total.findings + 1);
  const [afterSection, afterTotals] = sections(renderReport([after]));
  assert.ok(afterSection.lines.includes('Summary: 8 blocking, 0 warning, 0 allowed.'));
  assert.ok(afterTotals.lines.includes('Summary: 8 blocking, 0 warning, 0 allowed.'));
});

test('every finding appears in exactly one row of its rule table', async () => {
  for (const verdict of [await staticDefectiveVerdict(), renderedVerdict()]) {
    const lines = renderReport([verdict]).split('\n');
    const ruleIds = [...new Set(verdict.findings.map((f) => f.ruleId))];
    let tableRows = 0;
    for (const ruleId of ruleIds) {
      const { header, rows } = tableAfter(lines, `### Findings: ${ruleId.replace(/[\\|`*_[\]]/g, (c) => `\\${c}`)}`);
      assert.deepEqual(header, ['Location', 'Measured', 'Expected', 'Fix class']);
      const own = verdict.findings.filter((f) => f.ruleId === ruleId);
      const key = (cells) => JSON.stringify(cells);
      const expected = own.map((f) => key([locationOf(f), typeof f.measured === 'string' ? f.measured : JSON.stringify(f.measured), f.expected, f.fixClass])).sort();
      assert.deepEqual(rows.map(key).sort(), expected, ruleId);
      for (const f of own) {
        const loc = locationOf(f);
        assert.equal(rows.filter((r) => r[0] === loc).length, own.filter((g) => locationOf(g) === loc).length);
      }
      tableRows += rows.length;
    }
    assert.equal(tableRows, verdict.findings.length);
  }
});

test('a measured value with a pipe, a backtick and a newline keeps the row as wide as the header', async () => {
  const verdict = await staticDefectiveVerdict();
  const hostile = 'style={`--card-accent: var(${app.accentToken})`} | a\nb\r\nc \\| d';
  verdict.findings.push({ ...verdict.findings[3], line: 40, measured: hostile });
  const lines = renderReport([verdict]).split('\n');
  const { header, rows, rawRows } = tableAfter(lines, '### Findings: static.inline-style');
  assert.equal(rows.length, 2);
  for (const r of rows) assert.equal(r.length, header.length);
  assert.ok(rawRows.every((l) => !l.includes('\n') && !l.includes('\r')));
  assert.equal(rows.find((r) => r[0].endsWith(':40'))[1], hostile.replace(/\r\n/g, '\n'));
});

test('the same input gives byte-identical LF output without reading the clock', async () => {
  const verdicts = [await staticDefectiveVerdict(), renderedVerdict()];
  const a = renderReport(verdicts);
  const b = renderReport(structuredClone(verdicts));
  assert.equal(a, b);
  assert.ok(!a.includes('\r'));
  assert.ok(a.endsWith('\n'));

  const root = path.join(os.tmpdir(), 'kanon-report-det');
  const files = { 's.json': serializeVerdict(verdicts[0]).replace(/\n/g, '\r\n'), 'r.json': serializeVerdict(verdicts[1]) };
  const outs = [];
  for (let k = 0; k < 2; k += 1) {
    const written = new Map();
    const result = await main(['report', '--verdict', 's.json', '--verdict', 'r.json', '--out', 'out.md'], {
      fileReader: createMockFileReader(root, files), clock: noClock, writeText: (f, t) => written.set(f, t), cwd: root, stdout: () => {}, stderr: () => {},
    });
    assert.equal(result.exitCode, 0);
    outs.push(written.get(path.join(root, 'out.md')));
  }
  assert.equal(outs[0], outs[1]);
  assert.equal(outs[0], a);
});

test('verdicts appear in the order of the --verdict flags', async () => {
  const root = path.join(os.tmpdir(), 'kanon-report-order');
  const files = { 's.json': serializeVerdict(await staticDefectiveVerdict()), 'r.json': fs.readFileSync(renderedFixture, 'utf8') };
  const run = async (argv) => {
    const written = new Map();
    await main(['report', ...argv], { fileReader: createMockFileReader(root, files), clock: noClock, writeText: (f, t) => written.set(f, t), cwd: root, stdout: () => {}, stderr: () => {} });
    return [...written.values()][0];
  };
  const titles = (md) => sections(md).map((s) => s.title);
  assert.deepEqual(titles(await run(['--verdict', 'r.json', '--verdict', 's.json'])), ['## Verdict 1: rendered', '## Verdict 2: static', '## Totals']);
  assert.deepEqual(titles(await run(['--verdict', 's.json', '--verdict', 'r.json'])), ['## Verdict 1: static', '## Verdict 2: rendered', '## Totals']);
});

test('allowed findings, unused allow-list entries and axe incomplete appear only when present', async () => {
  const result = await main(['static', '--config', path.join(repo, 'fixtures', 'static', 'allow.config.json'), '--out', 'v.json'], {
    fileReader: createNodeFileReader(), clock: createFixedClock(FIXED), writeText: () => {}, cwd: os.tmpdir(), kanonVersion: 't', engines: {}, stdout: () => {}, stderr: () => {},
  });
  const allowedVerdict = JSON.parse(result.text);
  const withAllowed = renderReport([allowedVerdict]).split('\n');
  const { rows } = tableAfter(withAllowed, '### Allowed');
  assert.equal(rows.length, 1);
  assert.match(rows[0][3], /brand review/);
  assert.ok(!withAllowed.includes('### Unused allow-list entries'));
  assert.ok(!withAllowed.includes('### axe incomplete (not counted)'));

  allowedVerdict.unusedAllowEntries = [{ rule: 'static.colour-literal', file: 'x.css', line: 3 }];
  assert.deepEqual(tableAfter(renderReport([allowedVerdict]).split('\n'), '### Unused allow-list entries').rows, [['static.colour-literal', 'x.css:3']]);

  const rendered = renderedVerdict();
  const renderedLines = renderReport([rendered]).split('\n');
  assert.equal(tableAfter(renderedLines, '### axe incomplete (not counted)').rows.length, rendered.incomplete.length);
  assert.ok(!renderedLines.includes('### Allowed'));
  assert.ok(!renderReport([await staticDefectiveVerdict()]).split('\n').includes('### Allowed'));
});

test('the run header carries lane, mode, version, engines, base commit, generated time and counts', () => {
  const v = renderedVerdict();
  const lines = renderReport([v]).split('\n');
  const { rows } = tableAfter(lines, '## Verdict 1: rendered');
  const fields = Object.fromEntries(rows);
  assert.equal(fields.Lane, 'rendered');
  assert.equal(fields.Mode, v.run.mode);
  assert.equal(fields['kanon version'], v.run.kanonVersion);
  assert.match(fields.Engines, /axe-core 4\.14\.1/);
  assert.equal(fields['Base commit'], v.run.baseCommit);
  assert.equal(fields.Generated, v.run.generatedAt);
  assert.match(fields.Counts, /pagesVisited 16/);
});

test('tool errors exit 2 and write nothing', async () => {
  const root = path.join(os.tmpdir(), 'kanon-report-errors');
  const files = {
    'bad.json': '{ not json',
    'other.json': JSON.stringify({ schema: 'kanon.verdict.v2', run: { lane: 'static' }, findings: [] }),
    'ok.json': fs.readFileSync(renderedFixture, 'utf8'),
  };
  const cases = [
    [[], /--verdict is required/],
    [['--verdict', 'missing.json'], /cannot read verdict/],
    [['--verdict', 'bad.json'], /not valid JSON/],
    [['--verdict', 'other.json'], /schema is "kanon\.verdict\.v2"/],
    [['--verdict', 'ok.json', '--verdict', 'other.json'], /schema/],
  ];
  for (const [argv, message] of cases) {
    const written = new Map();
    const errors = [];
    const result = await main(['report', ...argv], {
      fileReader: createMockFileReader(root, files), clock: noClock, writeText: (f, t) => written.set(f, t), cwd: root, stdout: () => {}, stderr: (l) => errors.push(l),
    });
    assert.equal(result.exitCode, 2, argv.join(' '));
    assert.equal(written.size, 0);
    assert.match(errors.join('\n'), message);
  }
});

test('the command-line entry writes .kanon/report.md when --out is omitted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-report-'));
  try {
    const res = spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), 'report', '--verdict', renderedFixture], { cwd: dir, encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    const text = fs.readFileSync(path.join(dir, '.kanon', 'report.md'), 'utf8');
    assert.equal(text, renderReport([renderedVerdict()]));

    const none = spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), 'report'], { cwd: dir, encoding: 'utf8' });
    assert.equal(none.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('distinct locations count a file, or a page and width', () => {
  assert.equal(countedLocationOf({ file: 'a.css', line: 3 }), countedLocationOf({ file: 'a.css', line: 9 }));
  assert.notEqual(countedLocationOf({ page: 'a.html', width: 390 }), countedLocationOf({ page: 'a.html', width: 1440 }));
});

test('the command-line report rejects invalid findings, locations and lanes with exit 2 and no report', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-report-invalid-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kanon = (...args) => spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), ...args], { cwd: dir, encoding: 'utf8' });
  const report = (...names) => kanon('report', ...names.flatMap((name) => ['--verdict', name]), '--out', 'out.md');

  const generated = kanon('static', '--config', path.join(repo, 'fixtures', 'static', 'allow.config.json'), '--out', 'static.json');
  assert.equal(generated.status, 0, generated.stderr);
  const staticVerdict = JSON.parse(fs.readFileSync(path.join(dir, 'static.json'), 'utf8'));
  assert.equal(staticVerdict.allowed.length, 1);

  const page = { file: undefined, line: undefined, page: 'index.html', width: 390 };
  const file = { page: undefined, width: undefined, file: 'a.css', line: 1 };
  const shared = [
    ['no severity', { severity: undefined }, /severity/],
    ['unknown severity', { severity: 'info' }, /severity/],
    ['no ruleId', { ruleId: undefined }, /ruleId/],
    ['both locations', { file: 'a.css', line: 1, page: 'index.html', width: 390 }, /both file\/line and page\/width/],
    ['no location', { file: undefined, line: undefined, page: undefined, width: undefined }, /page/],
  ];
  const suites = [
    ['static', staticVerdict, ['findings', 'allowed'], [
      ...shared,
      ['line zero', { line: 0 }, /line/],
      ['text line', { line: '4' }, /line/],
      ['empty file', { file: '' }, /file/],
      ['rendered location', page, /static lane/],
    ]],
    ['rendered', renderedVerdict(), ['findings', 'allowed'], [
      ...shared,
      ['no width', { width: undefined }, /width/],
      ['fractional width', { width: 390.5 }, /width/],
      ['static location', file, /rendered lane/],
    ]],
  ];
  for (const [lane, valid, lists, cases] of suites) {
    for (const list of lists) {
      for (const [name, change, message] of cases) {
        const verdict = structuredClone(valid);
        const base = verdict[list][0] ?? { ...verdict.findings[0], reason: 'reviewed' };
        verdict[list] = [{ ...base, ...change }];
        fs.writeFileSync(path.join(dir, 'invalid.json'), JSON.stringify(verdict));
        const res = report('static.json', 'invalid.json');
        const label = `${lane} ${list}: ${name}`;
        assert.equal(res.status, 2, label);
        assert.match(res.stderr, message, label);
        assert.doesNotMatch(res.stderr, /internal error/, label);
        assert.ok(res.stderr.includes(`${list}[0]`), label);
        assert.ok(!fs.existsSync(path.join(dir, 'out.md')), label);
      }
    }
  }
  for (const lane of ['', 'visual', 'constructor']) {
    fs.writeFileSync(path.join(dir, 'invalid.json'), JSON.stringify({ ...staticVerdict, run: { ...staticVerdict.run, lane } }));
    const res = report('invalid.json');
    assert.equal(res.status, 2, `lane ${lane}`);
    assert.match(res.stderr, /run\.lane/);
    assert.ok(!fs.existsSync(path.join(dir, 'out.md')));
  }

  const ok = report('static.json', renderedFixture);
  assert.equal(ok.status, 0, ok.stderr);
  const text = fs.readFileSync(path.join(dir, 'out.md'), 'utf8');
  assert.equal(text, renderReport([staticVerdict, renderedVerdict()]));
  assert.deepEqual(tableAfter(text.split('\n'), '### Allowed').rows.map((r) => r[3]), [staticVerdict.allowed[0].reason]);
});

test('the report validates every rendered section and never touches an existing report on failure', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-report-sections-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kanon = (...args) => spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), ...args], { cwd: dir, encoding: 'utf8' });
  const write = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  const generated = kanon('static', '--config', path.join(repo, 'fixtures', 'static', 'allow.config.json'), '--out', 'static.json');
  assert.equal(generated.status, 0, generated.stderr);
  const staticVerdict = JSON.parse(fs.readFileSync(path.join(dir, 'static.json'), 'utf8'));
  staticVerdict.unusedAllowEntries = [{ rule: 'static.colour-literal', file: 'x.css', line: 3 }];
  const rendered = renderedVerdict();
  assert.ok(rendered.incomplete.length > 0);

  const run = (change) => (v) => { v.run = { ...v.run, ...change }; };
  const counts = (change) => (v) => { v.run.counts = { ...v.run.counts, ...change }; };
  const first = (list, change) => (v) => { v[list][0] = { ...v[list][0], ...change }; };
  const only = (list, ...entries) => (v) => { v[list] = entries; };
  const both = [
    ['lane-only header', (v) => { v.run = { lane: v.run.lane }; }, /run\.mode/],
    ['no mode', run({ mode: undefined }), /run\.mode/],
    ['unknown mode', run({ mode: 'audit' }), /run\.mode/],
    ['no kanon version', run({ kanonVersion: undefined }), /run\.kanonVersion/],
    ['blank kanon version', run({ kanonVersion: ' ' }), /run\.kanonVersion/],
    ['numeric kanon version', run({ kanonVersion: 1 }), /run\.kanonVersion/],
    ['no engines', run({ engines: undefined }), /run\.engines/],
    ['null engines', run({ engines: null }), /run\.engines/],
    ['engine list', run({ engines: ['node'] }), /run\.engines/],
    ['null engine version', run({ engines: { node: null } }), /run\.engines\["node"\]/],
    ['blank engine version', run({ engines: { node: '' } }), /run\.engines\["node"\]/],
    ['object engine version', run({ engines: { node: {} } }), /run\.engines\["node"\]/],
    ['blank engine name', run({ engines: { '': '1' } }), /run\.engines/],
    ['no base commit', run({ baseCommit: undefined }), /run\.baseCommit/],
    ['blank base commit', run({ baseCommit: '' }), /run\.baseCommit/],
    ['numeric base commit', run({ baseCommit: 7 }), /run\.baseCommit/],
    ['no time', run({ generatedAt: undefined }), /run\.generatedAt/],
    ['prose time', run({ generatedAt: 'yesterday' }), /run\.generatedAt/],
    ['date without time', run({ generatedAt: '2026-01-01' }), /run\.generatedAt/],
    ['time without zone', run({ generatedAt: '2026-01-01T00:00:00.000' }), /run\.generatedAt/],
    ['impossible date', run({ generatedAt: '2026-02-30T00:00:00.000Z' }), /run\.generatedAt/],
    ['impossible month', run({ generatedAt: '2026-13-01T00:00:00.000Z' }), /run\.generatedAt/],
    ['no counts', run({ counts: undefined }), /run\.counts/],
    ['count list', run({ counts: [] }), /run\.counts/],
    ['no filesScanned', counts({ filesScanned: undefined }), /run\.counts\.filesScanned/],
    ['no pagesVisited', counts({ pagesVisited: undefined }), /run\.counts\.pagesVisited/],
    ['negative count', counts({ filesScanned: -1 }), /run\.counts\.filesScanned/],
    ['fractional count', counts({ pagesVisited: 1.5 }), /run\.counts\.pagesVisited/],
    ['text count', counts({ filesScanned: '3' }), /run\.counts\.filesScanned/],
    ['null extra count', counts({ other: null }), /run\.counts\.other/],
    ['null findings entry', only('findings', null), /findings\[0\]/],
    ['null allowed entry', only('allowed', null), /allowed\[0\]/],
    ['null unused entry', only('unusedAllowEntries', null), /unusedAllowEntries\[0\]/],
    ['empty unused entry', only('unusedAllowEntries', {}), /unusedAllowEntries\[0\]/],
    ['null incomplete entry', only('incomplete', null), /incomplete\[0\]/],
    ['empty incomplete entry', only('incomplete', {}), /incomplete\[0\]/],
    ['null allowed', (v) => { v.allowed = null; }, /allowed must be an array/],
    ['null unused list', (v) => { v.unusedAllowEntries = null; }, /unusedAllowEntries must be an array/],
    ['null incomplete list', (v) => { v.incomplete = null; }, /incomplete must be an array/],
  ];
  const suites = [
    ['static', staticVerdict, [
      ...both,
      ['no filesMatched', counts({ filesMatched: undefined }), /run\.counts\.filesMatched/],
      ['no filesExempt', counts({ filesExempt: undefined }), /run\.counts\.filesExempt/],
      ['absent reason', first('allowed', { reason: undefined }), /allowed\[0\]\.reason/],
      ['null reason', first('allowed', { reason: null }), /allowed\[0\]\.reason/],
      ['blank reason', first('allowed', { reason: ' \n' }), /allowed\[0\]\.reason/],
      ['object reason', first('allowed', { reason: {} }), /allowed\[0\]\.reason/],
      ['unused without rule', first('unusedAllowEntries', { rule: undefined }), /unusedAllowEntries\[0\]\.rule/],
      ['unused numeric rule', first('unusedAllowEntries', { rule: 5 }), /unusedAllowEntries\[0\]\.rule/],
      ['unused without file', first('unusedAllowEntries', { file: undefined }), /unusedAllowEntries\[0\].*file/],
      ['unused without line', first('unusedAllowEntries', { line: undefined }), /unusedAllowEntries\[0\].*line/],
      ['unused line zero', first('unusedAllowEntries', { line: 0 }), /unusedAllowEntries\[0\].*line/],
      ['unused with both locations', first('unusedAllowEntries', { page: 'a.html', width: 390 }), /unusedAllowEntries\[0\].*both/],
      ['unused at a page', only('unusedAllowEntries', { rule: 'r', page: 'a.html', width: 390 }), /unusedAllowEntries\[0\].*static lane/],
      ['malformed second unused entry', (v) => { v.unusedAllowEntries.push({ rule: 'r', file: 'a.css' }); }, /unusedAllowEntries\[1\].*line/],
      ['incomplete in the static lane', only('incomplete', { ruleId: 'axe.x', page: 'a.html', width: 390, nodes: 1 }), /incomplete.*rendered lane/],
    ]],
    ['rendered', rendered, [
      ...both,
      ['no widths', counts({ widths: undefined }), /run\.counts\.widths/],
      ['no pageLoads', counts({ pageLoads: undefined }), /run\.counts\.pageLoads/],
      ['absent reason', (v) => { v.allowed = [v.findings[0]]; }, /allowed\[0\]\.reason/],
      ['incomplete without ruleId', first('incomplete', { ruleId: undefined }), /incomplete\[0\]\.ruleId/],
      ['incomplete without page', first('incomplete', { page: undefined }), /incomplete\[0\].*page/],
      ['incomplete without width', first('incomplete', { width: undefined }), /incomplete\[0\].*width/],
      ['incomplete text width', first('incomplete', { width: '390' }), /incomplete\[0\].*width/],
      ['incomplete without nodes', first('incomplete', { nodes: undefined }), /incomplete\[0\]\.nodes/],
      ['incomplete text nodes', first('incomplete', { nodes: '1' }), /incomplete\[0\]\.nodes/],
      ['incomplete negative nodes', first('incomplete', { nodes: -1 }), /incomplete\[0\]\.nodes/],
      ['incomplete with both locations', first('incomplete', { file: 'a.css', line: 1 }), /incomplete\[0\].*both/],
      ['incomplete at a file', only('incomplete', { ruleId: 'axe.x', file: 'a.css', line: 1, nodes: 1 }), /incomplete\[0\].*rendered lane/],
      ['unused entry in the rendered lane', only('unusedAllowEntries', { rule: 'r', file: 'a.css', line: 1 }), /unusedAllowEntries.*static lane/],
    ]],
  ];
  const sentinel = 'an earlier report\n';
  const inProcess = async (...args) => {
    const errors = [];
    const { exitCode } = await main(args, {
      fileReader: createNodeFileReader(), clock: noClock, writeText: (file, text) => fs.writeFileSync(file, text), cwd: dir, stdout: () => {}, stderr: (line) => errors.push(line),
    });
    return { status: exitCode, stderr: errors.join('\n') };
  };
  const throughProcess = new Set(['lane-only header', 'null unused entry', 'null incomplete entry', 'absent reason']);
  const wrong = [];
  for (const [lane, valid, cases] of suites) {
    for (const [name, mutate, message] of cases) {
      const verdict = structuredClone(valid);
      mutate(verdict);
      write('invalid.json', verdict);
      for (const before of [null, sentinel]) {
        const target = path.join(dir, 'out.md');
        fs.rmSync(target, { force: true });
        if (before !== null) fs.writeFileSync(target, before);
        const report = throughProcess.has(name) ? kanon : inProcess;
        const res = await report('report', '--verdict', 'static.json', '--verdict', 'invalid.json', '--out', 'out.md');
        const intact = (fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null) === before;
        const diagnosed = res.stderr.includes('invalid.json') && message.test(res.stderr) && !/internal error/.test(res.stderr);
        if (res.status !== 2 || !intact || !diagnosed) wrong.push(`${lane} ${name}: exit ${res.status}, output ${intact ? 'intact' : 'changed'}, ${res.stderr.split('\n')[0]}`);
      }
    }
  }
  assert.deepEqual(wrong, []);

  const optional = structuredClone(staticVerdict);
  for (const list of ['allowed', 'unusedAllowEntries']) delete optional[list];
  Object.assign(optional.run, { baseCommit: null, engines: {} });
  const empty = { ...structuredClone(rendered), allowed: [], unusedAllowEntries: [], incomplete: [] };
  const zeroNodes = structuredClone(rendered);
  zeroNodes.incomplete[0].nodes = 0;
  const controls = { 'static.json': staticVerdict, 'rendered.json': rendered, 'optional.json': optional, 'empty.json': empty, 'zero.json': zeroNodes };
  for (const [name, verdict] of Object.entries(controls)) write(name, verdict);
  const ok = kanon('report', ...Object.keys(controls).flatMap((name) => ['--verdict', name]), '--out', 'ok.md');
  assert.equal(ok.status, 0, ok.stderr);
  const text = fs.readFileSync(path.join(dir, 'ok.md'), 'utf8');
  assert.equal(text, renderReport(Object.values(controls)));
  assert.doesNotMatch(text, /undefined/);
});

test('verdicts straight from both real lanes are accepted, with and without optional parts', async () => {
  const root = path.join(os.tmpdir(), 'kanon-report-producers');
  const finding = { rule: 'static.colour-literal', file: 'src/a.css', line: 1, reason: 'reviewed' };
  const files = {
    'static.config.json': JSON.stringify({ static: { sourceGlobs: ['src/*.css'], allowList: 'allow.json' } }),
    'allow.json': JSON.stringify({ entries: [finding, { ...finding, line: 9 }] }),
    'src/a.css': 'a { color: #123456; }\n',
    'rendered.config.json': JSON.stringify({ rendered: { buildDir: 'site', expectedPages: ['index.html'], widths: [390] } }),
    'site/index.html': '<!doctype html><title>x</title>',
  };
  const produce = async (lane, clock, engines, mode = []) => {
    const written = [];
    const result = await main([lane, '--config', `${lane}.config.json`, '--out', 'v.json', ...mode], {
      fileReader: createMockFileReader(root, files), clock, writeText: (file, text) => written.push(text), cwd: root, kanonVersion: '1.2.3', engines,
      browserDriver: createMockBrowserDriver(), server: createMockServer(), env: {},
      accessibilityEngine: createMockAccessibilityEngine({ results: { 'index.html': { incomplete: [{ id: 'color-contrast', tags: ['wcag2aa'], nodes: 2 }] } } }),
      stdout: () => {}, stderr: (line) => written.push(line),
    });
    assert.equal(result.exitCode, 0, written.join('\n'));
    return written[0];
  };
  const verdicts = {
    'v0.json': await produce('static', createSystemClock(), {}),
    'v1.json': await produce('static', createFixedClock(FIXED), { node: 'test' }, ['--gate']),
    'v2.json': await produce('rendered', createSystemClock(), {}),
  };
  const [first, , last] = Object.values(verdicts).map((text) => JSON.parse(text));
  assert.equal(first.run.baseCommit, null);
  assert.deepEqual(first.run.engines, {});
  assert.deepEqual(first.unusedAllowEntries, [{ rule: 'static.colour-literal', file: 'src/a.css', line: 9 }]);
  assert.deepEqual(last.incomplete, [{ ruleId: 'axe.color-contrast', page: 'index.html', width: 390, nodes: 2 }]);
  const out = [];
  const result = await main(['report', ...Object.keys(verdicts).flatMap((name) => ['--verdict', name])], {
    fileReader: createMockFileReader(root, verdicts), clock: noClock, writeText: (file, text) => out.push(text), cwd: root, stdout: () => {}, stderr: (line) => out.push(line),
  });
  assert.equal(result.exitCode, 0, out.join('\n'));
  assert.equal(out.length, 1);
  assert.doesNotMatch(out[0], /undefined/);
});
