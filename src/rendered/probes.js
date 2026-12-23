import { makeFinding } from '../verdict.js';
import { firstFamily, tokenSet, unquote } from './tokens.js';

export const DEFAULT_TARGET_MIN = 24;
export const DEFAULT_HEADLINE_MAX_LINES = 2;
const SIZE_TOLERANCE = 0.05;

export const PROBE_RULES = Object.freeze({
  'layout.overflow': { severity: 'blocking', fixClass: 'layout' },
  'layout.clipped': { severity: 'blocking', fixClass: 'layout' },
  'target.min': { severity: 'blocking', fixClass: 'layout' },
  'headline.lines': { severity: 'warning', fixClass: 'typography' },
  'token.colour': { severity: 'blocking', fixClass: 'token' },
  'token.font-size': { severity: 'blocking', fixClass: 'token' },
  'token.font-family': { severity: 'blocking', fixClass: 'token' },
  'font.fallback': { severity: 'blocking', fixClass: 'font' },
  'font.load-failed': { severity: 'blocking', fixClass: 'font' },
});

const px = (n) => `${Math.round(n * 100) / 100}px`;

function finding(ruleId, page, width, measured, expected) {
  const { severity, fixClass } = PROBE_RULES[ruleId];
  return makeFinding({ ruleId, severity, page, width, measured, expected, fixClass });
}

export function emptyMeasurement() {
  return {
    viewport: { scrollWidth: 0, clientWidth: 0 },
    overflowOffenders: [],
    clipped: [],
    targets: [],
    headlines: [],
    text: [],
    tokens: [],
    fontFaces: [],
  };
}

export function overflowFindings(page, width, { viewport, overflowOffenders }) {
  if (!(viewport.scrollWidth > viewport.clientWidth)) return [];
  const offenders = overflowOffenders.map((o) => `${o.element} (right edge ${px(o.right)})`).join(', ') || 'none outside a scroll container';
  return [finding('layout.overflow', page, width,
    `document scrollWidth ${px(viewport.scrollWidth)} > clientWidth ${px(viewport.clientWidth)}; offenders: ${offenders}`,
    'no horizontal document overflow (WCAG 1.4.10)')];
}

export function clippedFindings(page, width, { clipped }) {
  return clipped.filter((c) => !c.hidden).map((c) => finding('layout.clipped', page, width,
    `${c.element}: text cut off by its overflow box`, 'text fits inside every overflow: hidden or clip box'));
}

export function targetFindings(page, width, { targets }, min) {
  return targets
    .filter((t) => !t.inlineLink && (t.width < min || t.height < min))
    .map((t) => finding('target.min', page, width, `${t.element} ${px(t.width)} x ${px(t.height)}`, `at least ${px(min)} x ${px(min)}`));
}

export function headlineFindings(page, width, { headlines }, maxLines) {
  return headlines
    .filter((h) => h.lines > maxLines)
    .map((h) => finding('headline.lines', page, width, `${h.element} ${h.lines} lines`, `at most ${maxLines} lines`));
}

const visibleText = (text) => text.filter((t) => !t.hidden);

// Token rules need a token set; with no token stylesheet configured they do not apply.
export function tokenFindings(page, width, measurement) {
  if (measurement.tokens.length === 0) return [];
  const set = tokenSet(measurement.tokens);
  const out = [];
  for (const t of visibleText(measurement.text)) {
    const off = [];
    if (!set.colours.has(t.color)) off.push(`color ${t.color}`);
    if (!set.colours.has(t.background)) off.push(`background ${t.background}`);
    if (off.length) out.push(finding('token.colour', page, width, `${t.element} ${off.join(', ')}`, 'text and background colours from the token set'));
    if (!set.fontSizes.some((s) => Math.abs(s - t.fontSize) < SIZE_TOLERANCE)) {
      out.push(finding('token.font-size', page, width, `${t.element} ${px(t.fontSize)}`,
        `a token size at this width (${set.fontSizes.map(px).join(', ') || 'none'})`));
    }
    if (!set.fontFamilies.has(t.fontFamily)) {
      out.push(finding('token.font-family', page, width, `${t.element} ${t.fontFamily}`,
        `a token font stack (${[...set.fontFamilies].sort().join(' | ') || 'none'})`));
    }
  }
  return out;
}

function facesByFamily(fontFaces) {
  const map = new Map();
  for (const f of fontFaces) {
    const family = unquote(f.family);
    if (!map.has(family)) map.set(family, []);
    map.get(family).push(f.status);
  }
  return map;
}

// A configured family is the first family of a token font stack; it is a web font when the page
// declares a FontFace for it. One load failure per family, page and width.
export function fontLoadFindings(page, width, measurement) {
  if (measurement.tokens.length === 0) return [];
  const { families } = tokenSet(measurement.tokens);
  const faces = facesByFamily(measurement.fontFaces);
  return [...families].sort()
    .filter((family) => (faces.get(family) ?? []).includes('error'))
    .map((family) => finding('font.load-failed', page, width, `FontFace "${family}" status error`, 'every requested token font face loads'));
}

// The rendering face is the configured family's web font only when every platform font the
// DevTools Protocol reports for the element is a custom (web) font and that family has a loaded FontFace.
export function fontFallbackFindings(page, width, measurement) {
  if (measurement.tokens.length === 0) return [];
  const { families } = tokenSet(measurement.tokens);
  const faces = facesByFamily(measurement.fontFaces);
  const webFamilies = [...families].filter((f) => faces.has(f)).sort();
  if (webFamilies.length === 0) return [];
  const out = [];
  for (const t of visibleText(measurement.text)) {
    const first = firstFamily(t.fontFamily);
    if (families.has(first) && !faces.has(first)) continue;
    const platformFonts = t.platformFonts ?? [];
    const loaded = webFamilies.includes(first) && faces.get(first).includes('loaded');
    const custom = platformFonts.length > 0 && platformFonts.every((f) => f.isCustomFont);
    if (loaded && custom) continue;
    const rendered = platformFonts.map((f) => `${f.familyName} (${f.isCustomFont ? 'web font' : 'platform font'})`).join(', ') || 'no font reported';
    const face = webFamilies.includes(first) ? `FontFace "${first}" ${faces.get(first).join('/')}` : `family "${first}" is not a token web font`;
    out.push(finding('font.fallback', page, width, `${t.element} rendered by ${rendered}; ${face}`,
      `rendered by the loaded web font of a token family (${webFamilies.join(', ')})`));
  }
  return out;
}

// measurement: as measurePage returns it, with platformFonts added per visible text element.
export function probeFindings(page, width, measurement, { targetMin, headlineMaxLines }) {
  return [
    ...overflowFindings(page, width, measurement),
    ...clippedFindings(page, width, measurement),
    ...targetFindings(page, width, measurement, targetMin),
    ...headlineFindings(page, width, measurement, headlineMaxLines),
    ...tokenFindings(page, width, measurement),
    ...fontLoadFindings(page, width, measurement),
    ...fontFallbackFindings(page, width, measurement),
  ];
}
