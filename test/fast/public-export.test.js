import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const exporter = path.join(root, 'scripts/export_public.mjs');
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
gitEnv.GIT_CONFIG_NOSYSTEM = '1'; gitEnv.GIT_CONFIG_GLOBAL = path.devNull;
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: gitEnv });
const gitBytes = (repo, args, input) => {
  const result = spawnSync('git', args, { cwd: repo, env: gitEnv, input });
  assert.equal(result.status, 0, String(result.stderr));
  return result.stdout;
};
// Any Windows account may create a junction, but its target must be absolute. Elsewhere Node ignores the type and makes a symbolic link.
const linkDirectory = (target, link) => fs.symlinkSync(path.resolve(target), link, 'junction');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]).sort();

const approvedBinaries = new Map([
  ['fixtures/rendered/site/assets/fonts/fixture-serif.ttf', '8f2c103bfa3fd5de71f1b92b18f21906b5a26871fb7e19a9a4c9af539c3cc7ab'],
]);
// This file is part of the candidate it scans: a pattern or sample here must never match itself.
const privateShapes = {
  dash: /[\u2013\u2014]/,
  tracker: /(?<![0-9a-z])(?:kan|abp)-[0-9a-z]+/i,
  event: /(?<![a-z])(?:item|note|dep)\.(?:created|claimed|completed|blocked|parked|added|claim_released)(?![a-z])/i,
  campaign: /\d{8}T\d{6}Z-[0-9a-f]{6}/i,
  personalPath: /[\\/](?:home|users)[\\/]+[^\s\\/]|[\\/]mnt[\\/]+[a-z][\\/]|(?<![0-9a-z])[a-z]:[\\/]+(?:users|src)[\\/]|~[\\/]+(?:knowledge|src)(?![a-z])/i,
  // One digit repeated is the synthetic object id used by fixtures.
  commit: /(?<![0-9a-f])(?!([0-9a-f])\1{39})[0-9a-f]{40}(?![0-9a-f])/i,
  labelledCommit: /(?:commit|revision|(?<![a-z])(?:rev|sha))[\s"'`:=_-]+(?!([0-9a-f])\1*(?![0-9a-f]))[0-9a-f]{7,64}(?![0-9a-f])/i,
};
const syntheticObject = '0123456789'.repeat(4);
const shapesIn = (text) => Object.keys(privateShapes).filter((label) => privateShapes[label].test(text));

function scanFile(name, contents, approved = approvedBinaries) {
  const findings = shapesIn(`/${name}`).map((label) => `path ${label}`);
  if (approved.get(name) === sha256(contents)) return findings;
  if (contents.includes(0)) findings.push('unapproved binary');
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(contents);
  } catch { findings.push('invalid UTF-8'); }
  return [...findings, ...shapesIn(contents.toString('utf8')).map((label) => `content ${label}`)];
}
const scanTree = (dir) => Object.fromEntries(walk(dir).map((name) => [name, scanFile(name, fs.readFileSync(path.join(dir, name)))]).filter(([, findings]) => findings.length));

function withRepo(body) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-fixture-')));
  try {
    const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
    const git = (...args) => { const r = run('git', args, repo); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
    const write = (name, data) => { const target = path.join(repo, name); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, data); };
    const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); return git('rev-parse', 'HEAD'); };
    const exportTo = (revision, dest, manifest = 'manifest.json', from = repo) => run(process.execPath, [exporter, '--repo', from, '--revision', revision, '--manifest', manifest, '--destination', dest], root);
    return body({ tmp, repo, git, write, commit, exportTo });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

test('exports immutable tracked files and rejects unsafe manifests and destinations', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-export-'));
  try {
    const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
    const git = (...args) => { const r = run('git', args, repo); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
    fs.writeFileSync(path.join(repo, 'input.txt'), 'tracked\n');
    fs.writeFileSync(path.join(repo, 'manifest.json'), JSON.stringify({ files: [{ source: 'input.txt', destination: 'output.txt' }, { source: 'input.txt', destination: 'Dir/a' }, { source: 'input.txt', destination: 'Dir/b' }] }));
    git('add', '.'); git('commit', '-qm', 'fixture');
    const rev = git('rev-parse', 'HEAD');
    const exportTo = (dest, manifest = 'manifest.json') => run(process.execPath, [exporter, '--repo', repo, '--revision', rev, '--manifest', manifest, '--destination', dest], root);
    fs.writeFileSync(path.join(repo, 'input.txt'), 'untracked change\n');
    const a = path.join(tmp, 'a'); const b = path.join(tmp, 'b');
    assert.equal(exportTo(a).status, 0); assert.equal(exportTo(b).status, 0);
    assert.equal(fs.readFileSync(path.join(a, 'output.txt'), 'utf8'), 'tracked\n');
    assert.equal(fs.readFileSync(path.join(a, 'Dir', 'b'), 'utf8'), 'tracked\n');
    assert.equal(fs.readFileSync(path.join(a, 'MANIFEST.sha256'), 'utf8'), fs.readFileSync(path.join(b, 'MANIFEST.sha256'), 'utf8'));
    git('add', 'input.txt'); git('commit', '-qm', 'replacement');
    const replacement = git('rev-parse', 'HEAD');
    git('replace', rev, replacement);
    const replaced = path.join(tmp, 'replaced');
    assert.equal(exportTo(replaced).status, 0);
    assert.equal(fs.readFileSync(path.join(replaced, 'output.txt'), 'utf8'), 'tracked\n');
    git('replace', '-d', rev);
    assert.notEqual(exportTo(a).status, 0);
    const parent = path.join(tmp, 'parent'); fs.mkdirSync(path.join(parent, 'nested'), { recursive: true });
    linkDirectory(parent, path.join(tmp, 'parent-link'));
    linkDirectory(path.join(tmp, 'nowhere'), path.join(tmp, 'dangling-link'));
    for (const [link, ...rest] of [['parent-link', 'candidate'], ['parent-link', 'nested', 'candidate'], ['dangling-link', 'candidate']]) {
      const res = exportTo(path.join(tmp, link, ...rest));
      assert.equal(res.status, 2, link);
      assert.match(res.stderr, /linked destination parent/);
    }
    assert.deepEqual(walk(parent), []);
    assert.equal(fs.existsSync(path.join(tmp, 'nowhere')), false);
    assert.equal(exportTo(path.join(parent, 'nested', 'candidate')).status, 0);

    const unsafe = {
      escape: [[{ source: 'input.txt', destination: '../outside' }], /unsafe path/],
      missing: [[{ source: 'missing', destination: 'missing' }], /missing or non-regular input: missing/],
      collision: [[{ source: 'input.txt', destination: 'x' }, { source: 'input.txt', destination: 'x' }], /destination collision/],
      directoryCase: [[{ source: 'input.txt', destination: 'Dir/a' }, { source: 'input.txt', destination: 'dir/b' }], /destination collision/],
      link: [[{ source: 'link', destination: 'link' }], /missing or non-regular input: link/],
    };
    if (process.platform !== 'win32') {
      fs.symlinkSync('input.txt', path.join(repo, 'checkout-link'));
      unsafe['checkout-link'] = [[{ source: 'checkout-link', destination: 'link' }], /missing or non-regular input: checkout-link/];
    }
    for (const [name, [entries]] of Object.entries(unsafe)) fs.writeFileSync(path.join(repo, `${name}.json`), JSON.stringify({ files: entries }));
    git('add', '.');
    // The link exists only in the index, so any later `git add` would stage its deletion.
    const target = gitBytes(repo, ['hash-object', '-w', '--stdin'], 'input.txt').toString().trim();
    git('update-index', '--add', '--cacheinfo', `120000,${target},link`);
    assert.equal(git('ls-files', '--stage', '--', 'link'), `120000 ${target} 0\tlink`);
    git('commit', '-qm', 'unsafe fixtures');
    const unsafeRev = git('rev-parse', 'HEAD');
    for (const name of Object.keys(unsafe).filter((key) => key.endsWith('link'))) assert.equal(git('ls-tree', unsafeRev, '--', name), `120000 blob ${target}\t${name}`);
    const exportUnsafe = (name, dest) => run(process.execPath, [exporter, '--repo', repo, '--revision', unsafeRev, '--manifest', `${name}.json`, '--destination', dest], root);
    for (const [name, [, pattern]] of Object.entries(unsafe)) {
      const res = exportUnsafe(name, path.join(tmp, name));
      assert.equal(res.status, 2, name);
      assert.match(res.stderr, pattern);
      assert.equal(fs.existsSync(path.join(tmp, name)), false, name);
    }
    assert.equal(exportUnsafe('manifest', path.join(tmp, 'beside-unsafe')).status, 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('package manifest produces identical public candidates and supports the CLI fixtures', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-package-'));
  try {
    const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
    const git = (...args) => { const r = run('git', args, repo); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'scripts/public-manifest.json')));
    for (const { source } of manifest.files) {
      const target = path.join(repo, source);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, source), target);
    }
    git('add', '.'); git('commit', '-qm', 'fixture');
    const revision = git('rev-parse', 'HEAD');
    const a = path.join(tmp, 'a'); const b = path.join(tmp, 'b');
    for (const dest of [a, b]) {
      const result = run(process.execPath, [exporter, '--repo', repo, '--revision', revision, '--manifest', 'scripts/public-manifest.json', '--destination', dest], root);
      assert.equal(result.status, 0, result.stderr);
    }
    const names = walk(a); assert.deepEqual(names, walk(b));
    const destinations = manifest.files.map(({ destination }) => destination);
    assert.deepEqual(names, [...destinations, 'MANIFEST.sha256'].sort());
    for (const { source } of manifest.files) assert.ok(destinations.includes(source), `candidate cannot repeat its own export without ${source}`);
    for (const name of approvedBinaries.keys()) assert.ok(names.includes(name), name);
    for (const name of names) {
      const contents = fs.readFileSync(path.join(a, name));
      assert.deepEqual(contents, fs.readFileSync(path.join(b, name)), name);
    }
    assert.deepEqual(scanTree(a), {}); assert.deepEqual(scanTree(b), {});

    const reportFixture = 'fixtures/report/rendered.verdict.json';
    const verdict = JSON.parse(fs.readFileSync(path.join(repo, reportFixture), 'utf8'));
    verdict.run.baseCommit = syntheticObject;
    fs.writeFileSync(path.join(repo, reportFixture), JSON.stringify(verdict, null, 2));
    git('add', '.'); git('commit', '-qm', 'planted report identifier');
    const planted = path.join(tmp, 'planted');
    const plantedResult = run(process.execPath, [exporter, '--repo', repo, '--revision', git('rev-parse', 'HEAD'), '--manifest', 'scripts/public-manifest.json', '--destination', planted], root);
    assert.equal(plantedResult.status, 0, plantedResult.stderr);
    assert.deepEqual(scanTree(planted), { [reportFixture]: ['content commit', 'content labelledCommit'] });

    linkDirectory(path.join(root, 'node_modules'), path.join(a, 'node_modules'));
    const gate = run(process.execPath, ['src/kanon.js', 'static', '--config', 'fixtures/static/clean.config.json', '--gate', '--out', path.join(tmp, 'verdict.json')], a);
    assert.equal(gate.status, 0, gate.stderr);
    const report = run(process.execPath, ['src/kanon.js', 'report', '--verdict', 'fixtures/report/rendered.verdict.json', '--out', path.join(tmp, 'report.md')], a);
    assert.equal(report.status, 0, report.stderr);
    assert.match(fs.readFileSync(path.join(tmp, 'report.md'), 'utf8'), /## Totals/);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('candidate scan finds planted private shapes in exported paths and contents', () => withRepo(({ tmp, write, commit, exportTo }) => {
  const samples = [
    ['ka' + 'n-0z0z', ['tracker']],
    ['AB' + 'P-1A1A', ['tracker']],
    ['item' + '.claimed', ['event']],
    ['run-20260101T000000Z' + '-0a1b2c', ['campaign']],
    [syntheticObject, ['commit']],
    ['commit' + '-0a1b2c3', ['labelledCommit']],
    ['ho' + 'me/example/notes', ['personalPath']],
    ['mn' + 't/c/example', ['personalPath']],
    ['wide\u2014dash', ['dash']],
  ];
  const contentOnly = [
    ['C:\\Us' + 'ers\\example', ['personalPath']],
    ['D:' + '/src/example', ['personalPath']],
    ['~' + '/knowledge/plans', ['personalPath']],
    ['"base' + `Commit": "${syntheticObject}"`, ['commit', 'labelledCommit']],
    ['revision ' + '0a1b2c3d', ['labelledCommit']],
  ];
  const expected = { 'MANIFEST.sha256': Object.keys(privateShapes).map((label) => `content ${label}`) }; const files = [];
  const plant = (destination, data, findings) => {
    const source = `input-${files.length}`;
    write(source, data); files.push({ source, destination });
    if (findings.length) expected[destination] = findings;
  };
  for (const [index, [sample, labels]] of [...samples, ...contentOnly].entries()) {
    const text = `Καλημέρα /${sample} end\n`;
    const content = labels.map((label) => `content ${label}`);
    plant(`text-${index}.txt`, text, content);
    plant(`nul-${index}.dat`, `\0${text}`, ['unapproved binary', ...content]);
  }
  for (const [index, [sample, labels]] of samples.entries()) {
    const paths = labels.map((label) => `path ${label}`);
    plant(`p${index}/${sample}.txt`, 'plain\n', paths);
    plant(`q${index}/${sample}.dat`, 'plain\0', [...paths, 'unapproved binary']);
  }
  plant('invalid.txt', Buffer.concat([Buffer.from([0xff]), Buffer.from('/ka' + 'n-0z0z')]), ['invalid UTF-8', 'content tracker']);
  plant('Ordinary/Καλημέρα.txt', `Synthetic fixture 123, kanon-1, font-face, ${'a'.repeat(40)}, commit ${'0'.repeat(12)}, item.mode, /homepage/x\n`, []);
  write('manifest.json', JSON.stringify({ files }));
  const out = path.join(tmp, 'out');
  const result = exportTo(commit(), out);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(scanTree(out), expected);
}));

test('only an expected digest at its approved path exempts binary contents', () => {
  const [[name, digest]] = approvedBinaries;
  const font = fs.readFileSync(path.join(root, name));
  assert.equal(sha256(font), digest);
  assert.deepEqual(scanFile(name, font), []);
  assert.ok(scanFile('fixtures/other.ttf', font).includes('unapproved binary'));
  assert.ok(scanFile(name, Buffer.concat([font, Buffer.from('/ka' + 'n-0z0z')])).includes('content tracker'));
  const privateName = 'ka' + 'n-0z0z.ttf';
  assert.deepEqual(scanFile(privateName, font, new Map([[privateName, digest]])), ['path tracker']);
});

test('refuses unsafe or ambiguous manifest paths and leaves no output', () => withRepo(({ tmp, git, write, commit, exportTo }) => {
  write('input', 'data'); write('\ufffd', 'replacement');
  const unsafe = {
    'lone high surrogate': '\ud800/a', 'lone low surrogate': 'dir/\udfff', 'Git directory': '.git/config', 'nested Git directory': 'sub/.GIT/hooks/x',
    'Git file': 'sub/.git', 'Git directory with ignorable character': 'sub/.g\u200cit/config', 'Git short name': 'git~1/config', 'Git trailing dot': '.git./config',
    traversal: 'a/../b', parent: '../outside', 'current directory': './a', 'empty segment': 'a//b', 'invisible segment': 'a/\u200b/b', absolute: '/absolute', drive: 'C:/x', backslash: 'a\\b', stream: 'a:stream',
    'device name': 'con', 'device name with extension': 'dir/NUL.txt', 'superscript device name': 'COM\u00b9.log', 'short name': 'LONGNA~1.TXT',
    'trailing dot': 'trail.', 'trailing space': 'trail /x', wildcard: 'what?', control: 'bell\u0007', 'C1 control': 'next\u0085line',
  };
  const collisions = {
    'surrogate directories': ['\ud800/a', '\ud801/b'], 'directory case': ['Dir/a', 'dir/b'], 'directory normalisation': ['caf\u00e9/a', 'cafe\u0301/b'],
    'directory case folding': ['stra\u00dfe/a', 'STRASSE/b'], 'directory ignorable character': ['a\u200db/a', 'ab/b'], 'file normalisation': ['\u00e9', 'e\u0301'],
    'file and directory': ['x', 'x/y'], 'checksum file': ['manifest.SHA256'],
  };
  const safeNames = ['Καλημέρα/日本語 notes.txt', 'Καλημέρα/caf\u00e9', 'team \u{1f469}\u200d\u{1f4bb}.txt', '.gitkeep', 'sub/.gitignore', '.github/config.yml', 'console.txt', 'com10', 'com0', 'a~b'];
  const cases = [];
  const addCase = (name, manifest, pattern) => { const file = `case-${cases.length}.json`; write(file, manifest); cases.push({ name, file, pattern }); };
  for (const [name, value] of Object.entries(unsafe)) {
    addCase(`destination ${name}`, JSON.stringify({ files: [{ source: 'input', destination: value }] }), /unsafe path/);
    addCase(`source ${name}`, JSON.stringify({ files: [{ source: value, destination: 'output' }] }), /unsafe path/);
  }
  for (const [name, values] of Object.entries(collisions)) addCase(name, JSON.stringify({ files: values.map((destination) => ({ source: 'input', destination })) }), /unsafe path|destination collision/);
  const invalid = (before, after) => Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)]);
  addCase('invalid UTF-8 source', invalid('{"files":[{"source":"', '","destination":"output"}]}'), /manifest is not valid UTF-8/);
  addCase('invalid UTF-8 destination', invalid('{"files":[{"source":"input","destination":"', '"}]}'), /manifest is not valid UTF-8/);
  write('safe.json', JSON.stringify({ files: safeNames.map((destination) => ({ source: 'input', destination })) }));
  write('unicode-source.json', JSON.stringify({ files: [{ source: '\ufffd', destination: 'output' }] }));
  const revision = commit();
  const accepted = path.join(tmp, 'accepted');
  const result = exportTo(revision, accepted, 'safe.json');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(walk(accepted), [...safeNames, 'MANIFEST.sha256'].sort());
  assert.equal(exportTo(revision, path.join(tmp, 'unicode'), 'unicode-source.json').status, 0);
  const wrong = [];
  for (const [index, { name, file, pattern }] of cases.entries()) {
    const out = path.join(tmp, `refused-${index}`);
    const refused = exportTo(revision, out, file);
    if (refused.status !== 2 || !pattern.test(refused.stderr) || fs.existsSync(out)) wrong.push(`${name}: exit ${refused.status}, output ${fs.existsSync(out)}, ${refused.stderr.trim()}`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(git('status', '--porcelain'), '');
}));

test('requires the real Git root and a destination outside the source checkout and Git metadata', () => withRepo(({ tmp, repo, git, write, commit, exportTo }) => {
  write('input', 'data'); write('nested/input', 'data');
  write('manifest.json', JSON.stringify({ files: [{ source: 'input', destination: 'output' }] }));
  const revision = commit();
  const linkedRepo = path.join(tmp, 'repo-link'); linkDirectory(repo, linkedRepo);
  const worktree = path.join(tmp, 'worktree'); git('worktree', 'add', '-q', '--detach', worktree);
  const separate = path.join(tmp, 'separate'); const metadata = path.join(tmp, 'metadata');
  git('clone', '-q', '--no-hardlinks', '--separate-git-dir', metadata, repo, separate);
  const planted = path.join(tmp, 'other', '.git'); fs.mkdirSync(planted, { recursive: true });
  const sentinel = path.join(planted, 'sentinel'); const sentinelBytes = Buffer.from([0x6b, 0x00, 0xff, 0x0a]); fs.writeFileSync(sentinel, sentinelBytes);
  const unplanted = path.join(tmp, 'unplanted'); fs.mkdirSync(unplanted);

  for (const [name, from] of Object.entries({ root: repo, 'root alias': linkedRepo, worktree, 'separate metadata': separate })) {
    const out = path.join(tmp, `repo-sibling-${name}`);
    const result = exportTo(revision, out, 'manifest.json', from);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.equal(fs.readFileSync(path.join(out, 'output'), 'utf8'), 'data');
  }
  const refusals = {
    'nested source': [path.join(repo, 'nested'), path.join(tmp, 'nested-out'), /not the Git root/],
    'nested source alias': [path.join(linkedRepo, 'nested'), path.join(tmp, 'nested-out'), /not the Git root/],
    'metadata source': [path.join(repo, '.git'), path.join(tmp, 'nested-out'), /./],
    'inside checkout': [repo, path.join(repo, 'candidate'), /destination inside/],
    'inside nested checkout directory': [repo, path.join(repo, 'nested', 'candidate'), /destination inside/],
    'inside checkout named by alias': [linkedRepo, path.join(repo, 'candidate'), /destination inside/],
    'linked path into checkout': [repo, path.join(linkedRepo, 'candidate'), /linked destination parent/],
    'inside metadata': [repo, path.join(repo, '.git', 'candidate'), /destination inside/],
    'inside common metadata': [worktree, path.join(repo, '.git', 'candidate'), /destination inside/],
    'inside separate metadata': [separate, path.join(metadata, 'candidate'), /destination inside/],
    'inside other metadata': [repo, path.join(planted, 'candidate'), /destination inside/],
    'named as metadata': [repo, path.join(unplanted, 'new', '..', '.GIT'), /destination inside/],
  };
  const wrong = [];
  for (const [name, [from, out, pattern]] of Object.entries(refusals)) {
    // A case-insensitive filesystem opens an existing entry under any casing, and the cleanup below would then delete it.
    const entries = fs.readdirSync(path.dirname(out)).map((entry) => entry.toLowerCase());
    assert.ok(!entries.includes(path.basename(out).toLowerCase()), `${name}: destination already exists when case is ignored`);
    const result = exportTo(revision, out, 'manifest.json', from);
    if (result.status !== 2 || !pattern.test(result.stderr) || fs.existsSync(out)) wrong.push(`${name}: exit ${result.status}, output ${fs.existsSync(out)}, ${result.stderr.trim()}`);
    fs.rmSync(out, { recursive: true, force: true });
    assert.deepEqual(fs.readdirSync(planted), ['sentinel'], `${name}: planted metadata changed`);
    assert.deepEqual(fs.readFileSync(sentinel), sentinelBytes, `${name}: sentinel changed`);
  }
  assert.deepEqual(wrong, []);
  assert.equal(git('status', '--porcelain'), '');
}));

test('lane runner writes its normal verdict under a path with spaces', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon runner with spaces '));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts')); fs.mkdirSync(path.join(tmp, 'test/fast'), { recursive: true });
    fs.copyFileSync(path.join(root, 'scripts/run-tests.mjs'), path.join(tmp, 'scripts/run-tests.mjs'));
    // An inherited test context makes a nested node --test report to this process instead of printing counts.
    const env = { ...gitEnv }; delete env.NODE_TEST_CONTEXT;
    const lane = (body) => {
      fs.writeFileSync(path.join(tmp, 'test/fast/sample.test.js'), `require('node:test').test('sample', () => { ${body} });\n`);
      const result = spawnSync(process.execPath, [path.join(tmp, 'scripts/run-tests.mjs'), 'fast'], { cwd: os.tmpdir(), encoding: 'utf8', env });
      const { duration_s: duration, ...verdict } = JSON.parse(fs.readFileSync(path.join(tmp, '.kanon-test/verdict-fast.json'), 'utf8'));
      assert.equal(typeof duration, 'number');
      return { status: result.status, verdict };
    };
    const verdict = {
      repo: 'kanon', lane: 'fast', command: 'node --test --test-timeout=30000 --test-reporter=tap <1 files>', exit_code: 0,
      counts: { passed: 1, failed: 0, errors: 0, skipped: 0 }, skips: [],
      not_exercised: [{ scope: 'deep lane', reason: 'browser integration; runs at acceptance via npm run test:deep' }],
      timeout: { per_test_s: 30, global_s: 180, fired: false }, verdict: 'green',
    };
    assert.deepEqual(lane(''), { status: 0, verdict });
    assert.deepEqual(lane("throw new Error('planted')"), { status: 1, verdict: { ...verdict, exit_code: 1, counts: { ...verdict.counts, passed: 0, failed: 1 }, verdict: 'red' } });
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('rejects invalid UTF-8 tree names instead of aliasing a selected path', () => withRepo(({ tmp, repo, git, exportTo }) => {
  const blob = (data) => gitBytes(repo, ['hash-object', '-w', '--stdin'], data).toString().trim();
  const entry = (name, data) => Buffer.concat([Buffer.from(`100644 blob ${blob(data)}\t`), Buffer.from(name), Buffer.from([0])]);
  const selected = [entry('\ufffd', 'selected'), entry('manifest.json', JSON.stringify({ files: [{ source: '\ufffd', destination: 'output' }] }))];
  const invalid = entry(Buffer.from([0xff]), 'other');
  const revisionOf = (entries) => git('commit-tree', '-m', 'fixture', gitBytes(repo, ['mktree', '-z'], Buffer.concat(entries)).toString().trim());

  const plain = revisionOf(selected);
  const planted = revisionOf([...selected, invalid]);
  assert.equal(gitBytes(repo, ['ls-tree', '-z', plain]).includes(invalid), false);
  assert.equal(gitBytes(repo, ['ls-tree', '-z', planted]).includes(invalid), true);

  const accepted = exportTo(plain, path.join(tmp, 'accepted'));
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(fs.readFileSync(path.join(tmp, 'accepted', 'output'), 'utf8'), 'selected');
  const refused = exportTo(planted, path.join(tmp, 'refused'));
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /tree listing is not valid UTF-8/);
  assert.equal(fs.existsSync(path.join(tmp, 'refused')), false);
}));

test('exporter ignores inherited Git repository overrides', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kanon-git-env-'));
  try {
    const repo = path.join(tmp, 'repo'); fs.mkdirSync(repo);
    const git = (...args) => { const r = run('git', args, repo); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
    fs.writeFileSync(path.join(repo, 'input'), 'correct');
    fs.writeFileSync(path.join(repo, 'manifest.json'), JSON.stringify({ files: [{ source: 'input', destination: 'output' }] }));
    git('add', '.'); git('commit', '-qm', 'fixture');
    const result = spawnSync(process.execPath, [exporter, '--repo', repo, '--revision', git('rev-parse', 'HEAD'), '--manifest', 'manifest.json', '--destination', path.join(tmp, 'out')], { cwd: root, encoding: 'utf8', env: { ...process.env, GIT_DIR: path.join(tmp, 'missing'), GIT_WORK_TREE: tmp, GIT_INDEX_FILE: path.join(tmp, 'index') } });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(tmp, 'out/output'), 'utf8'), 'correct');
    assert.equal(fs.existsSync(path.join(tmp, 'index')), false);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});
