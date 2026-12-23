import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFixedClock } from '../../src/adapters/clock.js';
import { createNodeFileReader } from '../../src/adapters/file-reader.js';
import { main } from '../../src/cli.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixtures = path.join(repo, 'fixtures', 'static');
const FIXED = '2026-01-01T00:00:00.000Z';

async function run(configName, extra = []) {
  const written = new Map();
  const errors = [];
  const result = await main(['static', '--config', path.join(fixtures, configName), '--out', 'verdict.json', ...extra], {
    fileReader: createNodeFileReader(),
    clock: createFixedClock(FIXED),
    writeText: (file, text) => written.set(file, text),
    cwd: os.tmpdir(),
    kanonVersion: '0.0.0-test',
    engines: { node: 'test' },
    stdout: () => {},
    stderr: (line) => errors.push(line),
  });
  return { ...result, written, errors };
}

const brief = (f) => `${f.ruleId} ${f.file}:${f.line}`;

test('defective fixture yields exactly the 7 planted defects', async () => {
  const { exitCode, verdict } = await run('defective.config.json');
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.findings.map(brief), [
    'static.colour-literal defective/src/components/Badge.astro:8',
    'static.px-font-size defective/src/components/Badge.astro:9',
    'static.font-family-literal defective/src/components/Badge.astro:10',
    'static.inline-style defective/src/components/Card.astro:7',
    'static.colour-literal defective/src/components/Card.astro:14',
    'static.colour-literal defective/src/components/Card.astro:15',
    'static.colour-literal defective/src/components/Card.astro:16',
  ]);
  assert.deepEqual(verdict.findings.map((f) => f.measured), [
    '#c00', '14px', '"Helvetica Neue"',
    'style="color: var(--colour-ink); margin-block: var(--space-2)"',
    '#fafafa', '#e0e0e0', 'rgb(20, 20, 20)',
  ]);
  assert.deepEqual(verdict.summary, { blocking: 7, warning: 0, allowed: 0 });
  assert.deepEqual(verdict.run.counts, { filesMatched: 3, filesExempt: 1, filesScanned: 2, pagesVisited: 0 });
});

test('defective fixture in gate mode exits 1', async () => {
  const { exitCode, verdict } = await run('defective.config.json', ['--gate']);
  assert.equal(verdict.run.mode, 'gate');
  assert.equal(exitCode, 1);
});

test('clean fixture yields 0, including its sans-serif copy string and #fff comment', async () => {
  const clean = path.join(fixtures, 'clean', 'src');
  assert.match(fs.readFileSync(path.join(clean, 'components', 'Notice.tsx'), 'utf8'), /'[^'\n]*sans-serif[^'\n]*'/);
  assert.match(fs.readFileSync(path.join(clean, 'styles', 'site.css'), 'utf8'), /color: var\(--colour-ink\) \/\* was #fff \*\/;/);
  const { exitCode, verdict } = await run('clean.config.json', ['--gate']);
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.findings, []);
  assert.deepEqual(verdict.allowed, []);
  assert.deepEqual(verdict.run.counts, { filesMatched: 4, filesExempt: 1, filesScanned: 3, pagesVisited: 0 });
});

test('token stylesheet holds exactly 20 hex custom properties and no font stacks or px sizes', async () => {
  const lines = fs.readFileSync(path.join(fixtures, 'tokens', 'tokens.css'), 'utf8').split(/\r?\n/);
  assert.equal(lines.filter((l) => /^\s*--[\w-]+:\s*#[0-9a-f]+;$/i.test(l)).length, 20);
  assert.equal(lines.filter((l) => /font|px/i.test(l)).length, 0);
});

test('token stylesheet yields 0 while exempt and exactly its 20 hex lines once the exemption is removed', async () => {
  assert.equal((await run('clean.config.json')).verdict.findings.length, 0);
  const { verdict } = await run('clean-unexempt.config.json');
  assert.equal(verdict.findings.length, 20);
  assert.ok(verdict.findings.every((f) => f.ruleId === 'static.colour-literal' && f.file === 'tokens/tokens.css'));
  assert.deepEqual(verdict.findings.map((f) => f.line), Array.from({ length: 20 }, (_, k) => k + 2));
});

test('one allow-list entry moves exactly one finding to allowed', async () => {
  const { exitCode, verdict } = await run('allow.config.json');
  assert.equal(exitCode, 0);
  assert.equal(verdict.findings.length, 6);
  assert.equal(verdict.allowed.length, 1);
  assert.equal(brief(verdict.allowed[0]), 'static.font-family-literal defective/src/components/Badge.astro:10');
  assert.match(verdict.allowed[0].reason, /brand review/);
  assert.deepEqual(verdict.unusedAllowEntries, []);
  assert.deepEqual(verdict.summary, { blocking: 6, warning: 0, allowed: 1 });
});

test('a config whose globs match nothing exits 2 and writes no verdict', async () => {
  const { exitCode, written, errors } = await run('empty.config.json');
  assert.equal(exitCode, 2);
  assert.equal(written.size, 0);
  assert.match(errors.join('\n'), /matched no files/);
});

test('with the clock fixed, two runs produce byte-identical JSON', async () => {
  const a = (await run('defective.config.json')).text;
  const b = (await run('defective.config.json')).text;
  assert.equal(a, b);
  assert.equal(JSON.parse(a).run.generatedAt, FIXED);
});

test('the command-line entry writes byte-identical verdicts under KANON_FIXED_CLOCK', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-static-'));
  try {
    const outputs = [];
    for (const name of ['a.json', 'b.json']) {
      const out = path.join(dir, name);
      const res = spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), 'static', '--config', path.join(fixtures, 'defective.config.json'), '--out', out], {
        env: { ...process.env, KANON_FIXED_CLOCK: FIXED },
        encoding: 'utf8',
      });
      assert.equal(res.status, 0, res.stderr);
      outputs.push(fs.readFileSync(out));
    }
    assert.ok(outputs[0].equals(outputs[1]));
    const verdict = JSON.parse(outputs[0].toString('utf8'));
    assert.equal(verdict.schema, 'kanon.verdict.v1');
    assert.equal(verdict.findings.length, 7);

    const empty = spawnSync(process.execPath, [path.join(repo, 'src', 'kanon.js'), 'static', '--config', path.join(fixtures, 'empty.config.json'), '--out', path.join(dir, 'c.json')], { encoding: 'utf8' });
    assert.equal(empty.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a directory that cannot be listed exits 2 despite a matching sibling, and excluded directories are never listed', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-listing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const rel of ['src/ok/a.css', 'src/locked/b.css', 'src/node_modules/c.css', 'src/.git/d.css']) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), 'a { color: #fff; }\n');
  }
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ static: { root: 'src', sourceGlobs: ['**/*.css'] } }));

  const scan = async (failing) => {
    const readdirSync = fs.readdirSync;
    const listing = t.mock.method(fs, 'readdirSync', (target, ...rest) => {
      if (failing.includes(path.basename(String(target)))) throw Object.assign(new Error('EACCES: permission denied, scandir'), { code: 'EACCES' });
      return readdirSync(target, ...rest);
    });
    const written = [];
    const errors = [];
    try {
      const result = await main(['static', '--config', 'c.json', '--out', 'v.json'], {
        fileReader: createNodeFileReader(),
        clock: createFixedClock(FIXED),
        writeText: (file) => written.push(file),
        cwd: dir,
        kanonVersion: '0.0.0-test',
        engines: { node: 'test' },
        stdout: () => {},
        stderr: (line) => errors.push(line),
      });
      return { ...result, written, errors: errors.join('\n') };
    } finally {
      listing.mock.restore();
    }
  };

  const normal = await scan(['node_modules', '.git']);
  assert.equal(normal.exitCode, 0, normal.errors);
  assert.deepEqual(normal.verdict.findings.map(brief), ['static.colour-literal locked/b.css:1', 'static.colour-literal ok/a.css:1']);
  assert.equal(normal.written.length, 1);

  const failed = await scan(['locked']);
  assert.equal(failed.exitCode, 2);
  assert.deepEqual(failed.written, []);
  assert.ok(failed.errors.includes(`cannot list directory ${path.join(dir, 'src', 'locked')}`), failed.errors);
});
