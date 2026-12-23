import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createFixedClock } from '../../src/adapters/clock.js';
import { createMockFileReader } from '../../src/adapters/file-reader.js';
import { main } from '../../src/cli.js';
import { scanSource } from '../../src/static/scan.js';

const hits = (file, src) => scanSource(file, src).map((h) => `${h.line} ${h.ruleId} ${h.measured}`);

test('css: each colour form is a colour literal; comments, strings and url() are not', () => {
  const src = [
    '/* #fff rgb(1,2,3) */',
    'a {',
    '  color: #ABCDEF;',
    '  background: rgba(0, 0, 0, 0.5);',
    '  border-color: hsl(10 20% 30%);',
    '  outline-color: oklch(70% 0.1 200);',
    '  content: "#fff rgb(0,0,0)";',
    '  fill: url(#a1b2c3);',
    '  border-color: var(--c) /* #222 */;',
    '  box-shadow: 0 0 0 1px #000, 0 1px 2px #000; /* #111 */',
    '}',
  ].join('\n');
  assert.deepEqual(hits('a.css', src), [
    '3 static.colour-literal #ABCDEF',
    '4 static.colour-literal rgba(0, 0, 0, 0.5)',
    '5 static.colour-literal hsl(10 20% 30%)',
    '6 static.colour-literal oklch(70% 0.1 200)',
    '10 static.colour-literal #000',
  ]);
});

test('css: selectors and at-rule preludes are not declarations', () => {
  const src = '@media (min-width: 40em) {\n  a:hover, #fff-id { color: var(--c); }\n}\n@import url("x.css");\n';
  assert.deepEqual(hits('a.css', src), []);
});

test('css: px font sizes, including the font shorthand; other units and other properties are fine', () => {
  const src = [
    'p {',
    '  font-size: 15px;',
    '  font-size: 1.125rem;',
    '  font-size: clamp(1rem, 0.9rem + 1vw, 1.5rem);',
    '  margin: 16px;',
    '  font: 600 12px/1.4 var(--font-body);',
    '  --size-1: 14px;',
    '}',
  ].join('\n');
  assert.deepEqual(hits('a.css', src), [
    '2 static.px-font-size 15px',
    '6 static.px-font-size 12px',
  ]);
});

test('css: font-family names are literals; generic and global keywords and token references are not', () => {
  const src = [
    'p {',
    '  font-family: var(--font-body), sans-serif;',
    '  font-family: serif;',
    '  font-family: system-ui, monospace;',
    '  font-family: inherit;',
    '  font-family: Inter, sans-serif;',
    '  font-family: var(--font-body, Georgia);',
    '  font: italic 1rem/1.5 "Source Serif", serif;',
    '  font: caption;',
    '}',
  ].join('\n');
  assert.deepEqual(hits('a.css', src), [
    '6 static.font-family-literal Inter',
    '7 static.font-family-literal Georgia',
    '8 static.font-family-literal "Source Serif"',
  ]);
});

test('css: one finding per rule and line', () => {
  assert.deepEqual(hits('a.css', 'a { border: 1px solid #000; outline: 1px solid #111; color: #000 }'), [
    '1 static.colour-literal #000, #111',
  ]);
});

test('scss line comments are masked', () => {
  assert.deepEqual(hits('a.scss', 'a {\n  // was #fff\n  color: var(--c);\n}\n'), []);
});

test('astro: frontmatter, prose, comments and scripts are not declarations; style blocks and attributes are', () => {
  const src = [
    '---',
    'const bg = "#fff";',
    '---',
    '<!-- <p style="color: #fff"> -->',
    '<p>Set in a sans-serif face, #fff on rgb(0,0,0), 12px.</p>',
    '<script>const c = "#fff"; el.style.color = "rgb(0,0,0)";</script>',
    '<p style={`color: ${c}; background: #eee`}>x</p>',
    '<p style={{ color: "#123456" }}>x</p>',
    '{items.map((i) => <li style="color: var(--c)">{i}</li>)}',
    '<style lang="scss">',
    '  // #000',
    '  p { color: #abc; }',
    '</style>',
  ].join('\n');
  assert.deepEqual(hits('A.astro', src), [
    '7 static.inline-style style={`color: ${c}; background: #eee`}',
    '7 static.colour-literal #eee',
    '8 static.inline-style style={{ color: "#123456" }}',
    '8 static.colour-literal #123456',
    '9 static.inline-style style="color: var(--c)"',
    '12 static.colour-literal #abc',
  ]);
});

test('tsx: style objects are declarations; copy strings, JSX text, comments and regexes are not', () => {
  const src = [
    "const copy = 'A sans-serif face, #fff on rgb(0,0,0)';",
    'const re = /#fff/g;',
    'const lt = a < b ? 1 : 2;',
    'export const X = <T,>(p: T) => (',
    '  <div className="x">',
    "    <p>Don't use #fff or font-family: Arial here.</p>",
    "    {/* style={{ color: '#fff' }} */}",
    '    <p style={{ color: big ? "#fff" : "#000", fontSize: 14, fontFamily: "Inter, sans-serif" }}>a</p>',
    '    <p style={{ color: tokens.ink, fontSize: "var(--size-1)", "--accent": `#${hex}` }}>b</p>',
    '    <p style="font-size: 12px">c</p>',
    '  </div>',
    ');',
  ].join('\n');
  assert.deepEqual(hits('X.tsx', src), [
    '8 static.inline-style style={{ color: big ? "#fff" : "#000", fontSize: 14, fontFamily: "Inter, sans-serif" }}',
    '8 static.colour-literal #fff, #000',
    '8 static.px-font-size 14 (unitless, rendered as px)',
    '8 static.font-family-literal Inter',
    '9 static.inline-style style={{ color: tokens.ink, fontSize: "var(--size-1)", "--accent": `#${hex}` }}',
    '10 static.inline-style style="font-size: 12px"',
    '10 static.px-font-size 12px',
  ]);
});

test('ts files are scanned without JSX', () => {
  assert.deepEqual(hits('a.ts', 'const x = <any>y; const s = "#fff";'), []);
});

test('an unsupported file type is a tool error', () => {
  assert.throws(() => scanSource('a.vue', ''), /unsupported source file type/);
});

async function runMock(files, extra = []) {
  const root = path.resolve('/virtual/repo');
  const out = new Map();
  const errors = [];
  const result = await main(['static', '--config', 'kanon.config.json', '--out', 'v.json', ...extra], {
    fileReader: createMockFileReader(root, files),
    clock: createFixedClock('2026-02-03T04:05:06Z'),
    writeText: (file, text) => out.set(file, text),
    cwd: root,
    kanonVersion: '1.2.3',
    engines: { node: 'mock' },
    stdout: () => {},
    stderr: (line) => errors.push(line),
  });
  return { ...result, out, errors, root };
}

const config = (staticSection) => JSON.stringify({ static: staticSection });

test('lane through mock adapters: header, exemption, allow-list and base commit', async () => {
  const { exitCode, verdict, out, root } = await runMock({
    'kanon.config.json': config({ sourceGlobs: ['src/**/*.css'], tokenStylesheets: ['src/tokens.css'], allowList: 'allow.json' }),
    'allow.json': JSON.stringify({ entries: [
      { rule: 'static.colour-literal', file: 'src/a.css', line: 1, reason: 'approved' },
      { rule: 'static.colour-literal', file: 'src/a.css', line: 9, reason: 'stale' },
    ] }),
    'src/tokens.css': ':root { --c: #fff; }',
    'src/a.css': 'a { color: #000; }\nb { color: #111; }',
    '.git/HEAD': 'ref: refs/heads/main\n',
    '.git/refs/heads/main': 'a'.repeat(40) + '\n',
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(verdict.run, {
    lane: 'static',
    mode: 'report',
    kanonVersion: '1.2.3',
    engines: { node: 'mock' },
    baseCommit: 'a'.repeat(40),
    generatedAt: '2026-02-03T04:05:06.000Z',
    counts: { filesMatched: 2, filesExempt: 1, filesScanned: 1, pagesVisited: 0 },
  });
  assert.deepEqual(verdict.findings.map((f) => f.line), [2]);
  assert.deepEqual(verdict.allowed.map((f) => [f.line, f.reason]), [[1, 'approved']]);
  assert.deepEqual(verdict.unusedAllowEntries, [{ rule: 'static.colour-literal', file: 'src/a.css', line: 9 }]);
  assert.deepEqual([...out.keys()], [path.join(root, 'v.json')]);
});

test('tool errors exit 2', async () => {
  const cases = [
    [{ 'kanon.config.json': '{' }, /not valid JSON/],
    [{ 'kanon.config.json': config({}) }, /sourceGlobs/],
    [{ 'kanon.config.json': config({ sourceGlobs: ['src/*.css'] }), 'src/a.txt': '' }, /matched no files/],
    [{ 'kanon.config.json': config({ sourceGlobs: ['src/*.css'], tokenStylesheets: ['src/t.css'] }), 'src/a.css': '' }, /token stylesheet does not exist/],
    [{ 'kanon.config.json': config({ sourceGlobs: ['src/*.css'], tokenStylesheets: ['src/a.css'] }), 'src/a.css': '' }, /nothing was scanned/],
    [{ 'kanon.config.json': config({ sourceGlobs: ['src/*'] }), 'src/a.vue': '' }, /unsupported source file type/],
    [{
      'kanon.config.json': config({ sourceGlobs: ['src/*.css'], allowList: 'allow.json' }),
      'allow.json': JSON.stringify({ entries: [{ rule: 'static.colour-literal', file: 'src/a.css', line: 1 }] }),
      'src/a.css': '',
    }, /reason is required/],
  ];
  for (const [files, message] of cases) {
    const { exitCode, errors, out } = await runMock(files);
    assert.equal(exitCode, 2, message.source);
    assert.match(errors.join('\n'), message);
    assert.equal(out.size, 0);
  }
});

test('missing or unknown commands exit 2', async () => {
  assert.equal((await runMock({})).exitCode, 2);
  assert.equal((await main(['report'], { stderr: () => {} })).exitCode, 2);
  assert.equal((await main(['bogus'], { stderr: () => {} })).exitCode, 2);
  assert.equal((await main(['static'], { stderr: () => {} })).exitCode, 2);
  assert.equal((await main(['rendered'], { stderr: () => {} })).exitCode, 2);
});
