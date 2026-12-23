import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  clippedFindings, emptyMeasurement, fontFallbackFindings, fontLoadFindings, headlineFindings, overflowFindings,
  probeFindings, targetFindings, tokenFindings,
} from '../../src/rendered/probes.js';
import { familyList, parseTokenDeclarations, substituteTokenReferences, tokenSet } from '../../src/rendered/tokens.js';

const brief = (f) => `${f.ruleId} ${f.severity} ${f.measured}`;

const INK = 'rgb(26, 26, 26)';
const PAPER = 'rgb(253, 252, 248)';
const STACK = '"Fixture Serif", serif';
const RESOLVED = [
  { name: '--colour-ink', colour: INK, fontSize: null, fontFamily: 'black-ish' },
  { name: '--colour-paper', colour: PAPER, fontSize: null, fontFamily: null },
  { name: '--font-body', colour: null, fontSize: null, fontFamily: STACK },
  { name: '--size-body', colour: null, fontSize: 18, fontFamily: null },
  { name: '--size-h1', colour: null, fontSize: 31.5, fontFamily: null },
];
const WEB = [{ familyName: 'DejaVu Serif', isCustomFont: true, glyphCount: 20 }];
const PLATFORM = [{ familyName: 'DejaVu Serif', isCustomFont: false, glyphCount: 20 }];
const text = (over = {}) => ({
  element: 'main > p', hidden: false, color: INK, background: PAPER, fontSize: 18, fontFamily: STACK, platformFonts: WEB, ...over,
});
const measurement = (over = {}) => ({
  ...emptyMeasurement(), tokens: RESOLVED, fontFaces: [{ family: '"Fixture Serif"', status: 'loaded' }], ...over,
});

test('token stylesheet: every custom property, comments and !important stripped, var() substituted', () => {
  const css = `/* --commented: red; */
:root { --ink: #1a1a1a; --size: clamp(1rem, 0.5rem + 2vw, 2rem) !important; --font: "A; B", serif; }
@media (prefers-color-scheme: dark) { :root { --ink: #eee; } }
.x { --link: var(--ink); --alias: var(--missing, var(--size)); --broken: var(--missing); --kw: inherit; color: red; }`;
  const declared = parseTokenDeclarations(css);
  assert.deepEqual(declared.map((d) => d.name), ['--ink', '--size', '--font', '--ink', '--link', '--alias', '--broken', '--kw']);
  assert.equal(declared[2].value, '"A; B", serif');
  assert.deepEqual(substituteTokenReferences(declared), [
    { name: '--ink', value: '#1a1a1a' },
    { name: '--size', value: 'clamp(1rem, 0.5rem + 2vw, 2rem)' },
    { name: '--font', value: '"A; B", serif' },
    { name: '--ink', value: '#eee' },
    { name: '--link', value: '#1a1a1a' },
    { name: '--alias', value: 'clamp(1rem, 0.5rem + 2vw, 2rem)' },
  ]);
  assert.deepEqual(substituteTokenReferences([{ name: '--a', value: 'var(--b)' }, { name: '--b', value: 'var(--a)' }]), []);
});

test('token set: a value valid as a colour or size is not also a font family; families are first non-generic names', () => {
  const set = tokenSet([...RESOLVED, { name: '--font-system', colour: null, fontSize: null, fontFamily: 'system-ui, sans-serif' }]);
  assert.deepEqual([...set.colours], [INK, PAPER]);
  assert.deepEqual(set.fontSizes, [18, 31.5]);
  assert.deepEqual([...set.fontFamilies], [STACK, 'system-ui, sans-serif']);
  assert.deepEqual([...set.families], ['Fixture Serif']);
  assert.deepEqual(familyList(`"A \\"B\\"", 'C D',  serif`), ['A "B"', 'C D', 'serif']);
});

test('layout.overflow: one per page and width, listing the offenders', () => {
  assert.deepEqual(overflowFindings('o.html', 1440, measurement({ viewport: { scrollWidth: 1440, clientWidth: 1440 } })), []);
  const findings = overflowFindings('o.html', 390, measurement({
    viewport: { scrollWidth: 567, clientWidth: 390 },
    overflowOffenders: [{ element: 'main > div', left: 27, right: 567 }, { element: 'footer', left: 0, right: 400.5 }],
  }));
  assert.deepEqual(findings.map(brief), [
    'layout.overflow blocking document scrollWidth 567px > clientWidth 390px; offenders: main > div (right edge 567px), footer (right edge 400.5px)',
  ]);
  assert.equal(findings[0].expected, 'no horizontal document overflow (WCAG 1.4.10)');
});

test('layout.clipped: one per clipping box; a visually hidden box is excluded', () => {
  const findings = clippedFindings('c.html', 390, measurement({ clipped: [{ element: 'main > p', hidden: false }, { element: 'span', hidden: true }] }));
  assert.deepEqual(findings.map(brief), ['layout.clipped blocking main > p: text cut off by its overflow box']);
});

test('target.min: below the configured minimum on either axis; only inline links in running text are exempt', () => {
  const targets = [
    { element: 'button:nth-of-type(1)', width: 16, height: 16, inlineLink: false },
    { element: 'button:nth-of-type(2)', width: 44, height: 44, inlineLink: false },
    { element: 'a.pill', width: 80, height: 30, inlineLink: false },
    { element: 'p > a', width: 60, height: 27, inlineLink: true },
  ];
  assert.deepEqual(targetFindings('t.html', 390, { targets }, 44).map(brief), [
    'target.min blocking button:nth-of-type(1) 16px x 16px',
    'target.min blocking a.pill 80px x 30px',
  ]);
  assert.deepEqual(targetFindings('t.html', 390, { targets }, 24).map(brief), ['target.min blocking button:nth-of-type(1) 16px x 16px']);
});

test('headline.lines: a warning above the configured maximum', () => {
  const headlines = [{ element: 'h1', tag: 'h1', lines: 3 }, { element: 'h2', tag: 'h2', lines: 2 }];
  const findings = headlineFindings('h.html', 390, { headlines }, 2);
  assert.deepEqual(findings.map(brief), ['headline.lines warning h1 3 lines']);
  assert.equal(findings[0].expected, 'at most 2 lines');
  assert.deepEqual(headlineFindings('h.html', 390, { headlines }, 3), []);
});

test('token rules: colour (text and effective background), size within tolerance and family stack, per element', () => {
  const findings = tokenFindings('t.html', 390, measurement({
    text: [
      text(),
      text({ element: 'h1', fontSize: 31.52 }),
      text({ element: 'p.plum', color: 'rgb(59, 42, 92)' }),
      text({ element: 'p.card', background: 'rgb(255, 255, 255)' }),
      text({ element: 'p.odd', fontSize: 15 }),
      text({ element: 'p.arial', fontFamily: 'Arial' }),
      text({ element: 'p.ink-name', fontFamily: 'black-ish' }),
      text({ element: 'span.sr-only', hidden: true, color: 'buttontext', fontSize: 13.333, fontFamily: 'Arial' }),
    ],
  }));
  assert.deepEqual(findings.map(brief), [
    'token.colour blocking p.plum color rgb(59, 42, 92)',
    'token.colour blocking p.card background rgb(255, 255, 255)',
    'token.font-size blocking p.odd 15px',
    'token.font-family blocking p.arial Arial',
    'token.font-family blocking p.ink-name black-ish',
  ]);
  assert.equal(findings[2].expected, 'a token size at this width (18px, 31.5px)');
  assert.deepEqual(tokenFindings('t.html', 390, measurement({ tokens: [], text: [text({ fontSize: 15 })] })), []);
});

test('font.load-failed: one per configured family with an errored FontFace; an unrequested face is not a failure', () => {
  const failed = measurement({ fontFaces: [{ family: '"Fixture Serif"', status: 'error' }, { family: 'Other', status: 'error' }] });
  assert.deepEqual(fontLoadFindings('f.html', 390, failed).map(brief), ['font.load-failed blocking FontFace "Fixture Serif" status error']);
  assert.deepEqual(fontLoadFindings('f.html', 390, measurement({ fontFaces: [{ family: 'Fixture Serif', status: 'unloaded' }] })), []);
});

test('font.fallback: needs a custom platform font and a loaded FontFace for the token family, not a matching name', () => {
  const ok = measurement({ text: [text()] });
  assert.deepEqual(fontFallbackFindings('f.html', 390, ok), []);
  const findings = fontFallbackFindings('f.html', 390, measurement({
    text: [
      text({ element: 'p.platform', platformFonts: PLATFORM }),
      text({ element: 'p.arial', fontFamily: 'Arial', platformFonts: [{ familyName: 'Liberation Sans', isCustomFont: false, glyphCount: 30 }] }),
      text({ element: 'p.mixed', platformFonts: [...WEB, { familyName: 'Noto Emoji', isCustomFont: false, glyphCount: 1 }] }),
      text({ element: 'p.none', platformFonts: [] }),
      text({ element: 'span.sr-only', hidden: true, fontFamily: 'Arial', platformFonts: PLATFORM }),
    ],
  }));
  assert.deepEqual(findings.map((f) => f.measured.split(' rendered')[0]), ['p.platform', 'p.arial', 'p.mixed', 'p.none']);
  assert.equal(findings[1].measured, 'p.arial rendered by Liberation Sans (platform font); family "Arial" is not a token web font');
  const errored = fontFallbackFindings('f.html', 390, measurement({ fontFaces: [{ family: 'Fixture Serif', status: 'error' }], text: [text({ platformFonts: PLATFORM })] }));
  assert.deepEqual(errored.map(brief), ['font.fallback blocking main > p rendered by DejaVu Serif (platform font); FontFace "Fixture Serif" error']);
  const notLoaded = fontFallbackFindings('f.html', 390, measurement({ fontFaces: [{ family: 'Fixture Serif', status: 'error' }], text: [text()] }));
  assert.equal(notLoaded.length, 1, 'a custom platform font without a loaded FontFace for the family is a fallback');
});

test('font.fallback does not apply to a token family with no FontFace (a system font token) or with no token set', () => {
  const system = measurement({
    tokens: [{ name: '--font', colour: null, fontSize: null, fontFamily: 'Georgia, serif' }],
    fontFaces: [],
    text: [text({ fontFamily: 'Georgia, serif', platformFonts: PLATFORM })],
  });
  assert.deepEqual(fontFallbackFindings('f.html', 390, system), []);
  assert.deepEqual(fontFallbackFindings('f.html', 390, measurement({ tokens: [], text: [text({ platformFonts: PLATFORM })] })), []);
});

test('probeFindings applies every probe with the configured limits', () => {
  const m = measurement({
    viewport: { scrollWidth: 500, clientWidth: 390 },
    clipped: [{ element: 'p.clip', hidden: false }],
    targets: [{ element: 'button', width: 30, height: 30, inlineLink: false }],
    headlines: [{ element: 'h1', tag: 'h1', lines: 2 }],
    text: [text({ color: 'rgb(1, 2, 3)' })],
  });
  assert.deepEqual(probeFindings('p.html', 390, m, { targetMin: 44, headlineMaxLines: 1 }).map((f) => f.ruleId), [
    'layout.overflow', 'layout.clipped', 'target.min', 'headline.lines', 'token.colour',
  ]);
  assert.deepEqual(probeFindings('p.html', 390, m, { targetMin: 24, headlineMaxLines: 2 }).map((f) => f.ruleId), [
    'layout.overflow', 'layout.clipped', 'token.colour',
  ]);
});
