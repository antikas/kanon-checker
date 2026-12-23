// Lane wrapper: bounds a test run and guarantees a verdict file (test-lane standard).
// Usage: node scripts/run-tests.mjs <fast|deep>
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LANES = {
  fast: { dir: 'test/fast', perTestMs: 30_000, globalMs: 180_000 },
  deep: { dir: 'test/deep', perTestMs: 120_000, globalMs: 300_000 },
};

const lane = process.argv[2];
const config = LANES[lane];
if (!config) {
  console.error(`unknown lane: ${lane ?? '(none)'}; expected one of ${Object.keys(LANES).join(', ')}`);
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verdictDir = path.join(root, '.kanon-test');
const verdictPath = path.join(verdictDir, `verdict-${lane}.json`);

function listTests(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listTests(full));
    else if (entry.name.endsWith('.test.js')) out.push(full);
  }
  return out.sort();
}

function writeVerdict(fields) {
  fs.mkdirSync(verdictDir, { recursive: true });
  const verdict = {
    repo: 'kanon',
    lane,
    command: fields.command,
    duration_s: fields.durationS,
    exit_code: fields.exitCode,
    counts: fields.counts,
    skips: fields.skips,
    not_exercised: fields.notExercised,
    timeout: { per_test_s: config.perTestMs / 1000, global_s: config.globalMs / 1000, fired: fields.timedOut },
    verdict: fields.exitCode === 0 && fields.counts.failed === 0 && !fields.timedOut && fields.counts.passed > 0 ? 'green' : 'red',
  };
  fs.writeFileSync(verdictPath, JSON.stringify(verdict, null, 2) + '\n');
  return verdict;
}

const notExercised = lane === 'fast'
  ? [{ scope: 'deep lane', reason: 'browser integration; runs at acceptance via npm run test:deep' }]
  : [];
const files = listTests(path.join(root, config.dir));
const started = Date.now();

if (files.length === 0) {
  const verdict = writeVerdict({
    command: `node --test (no files under ${config.dir})`,
    durationS: 0,
    exitCode: 2,
    counts: { passed: 0, failed: 0, errors: 1, skipped: 0 },
    skips: [],
    notExercised,
    timedOut: false,
  });
  console.error(`no test files under ${config.dir}; verdict ${verdict.verdict}`);
  process.exit(2);
}

const args = ['--test', `--test-timeout=${config.perTestMs}`, '--test-reporter=tap', ...files];
const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (chunk) => { output += chunk; process.stdout.write(chunk); });
child.stderr.on('data', (chunk) => { output += chunk; process.stderr.write(chunk); });

let timedOut = false;
const killer = setTimeout(() => {
  timedOut = true;
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
  else child.kill('SIGKILL');
}, config.globalMs);

child.on('close', (code) => {
  clearTimeout(killer);
  const count = (name) => Number((output.match(new RegExp(`^# ${name} (\\d+)`, 'm')) || [])[1] ?? 0);
  const skips = [...output.matchAll(/^ok \d+ - (.+?) # SKIP ?(.*)$/gm)].map((m) => ({ test: m[1], reason: m[2] }));
  const exitCode = timedOut ? 124 : (code ?? 1);
  const verdict = writeVerdict({
    command: `node ${args.slice(0, 3).join(' ')} <${files.length} files>`,
    durationS: Math.round((Date.now() - started) / 100) / 10,
    exitCode,
    counts: { passed: count('pass'), failed: count('fail'), errors: count('cancelled'), skipped: count('skipped') },
    skips,
    notExercised,
    timedOut,
  });
  console.log(`verdict ${verdict.verdict}: ${verdictPath}`);
  process.exit(verdict.verdict === 'green' ? 0 : (exitCode === 0 ? 1 : exitCode));
});
