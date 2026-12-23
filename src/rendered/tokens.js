import { cssDeclarations, maskCss, matchingParen, splitTopLevel } from '../static/css.js';
import { GENERIC_FAMILIES } from '../static/values.js';

const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);

// Every custom-property declaration in a token stylesheet, in source order: [{ name, value }].
export function parseTokenDeclarations(cssText) {
  const { noComments, noStrings } = maskCss(cssText);
  return cssDeclarations(noStrings)
    .filter((d) => d.property.startsWith('--'))
    .map((d) => ({ name: d.property, value: noComments.slice(d.valueStart, d.valueEnd).replace(/!\s*important\s*$/i, '').trim() }))
    .filter((t) => t.value !== '');
}

function substitute(value, table, seen) {
  let out = '';
  let i = 0;
  while (i < value.length) {
    const at = value.indexOf('var(', i);
    if (at < 0 || /[\w-]/.test(value[at - 1] ?? '')) {
      if (at < 0) return out + value.slice(i);
      out += value.slice(i, at + 4);
      i = at + 4;
      continue;
    }
    const close = matchingParen(value, at + 3);
    if (close < 0) return null;
    const [ref, ...rest] = splitTopLevel(value.slice(at + 4, close), ',').map((p) => p.text);
    const name = ref.trim();
    let replacement;
    if (table.has(name) && !seen.has(name)) {
      replacement = substitute(table.get(name), table, new Set([...seen, name]));
    } else if (rest.length) {
      replacement = substitute(rest.join(',').trim(), table, seen);
    } else {
      replacement = null;
    }
    if (replacement === null) return null;
    out += value.slice(i, at) + replacement;
    i = close + 1;
  }
  return out;
}

// Substitutes var() references with the first declaration of each referenced token, so the browser
// can resolve each value on its own. Tokens that stay unresolvable, or are only a CSS-wide keyword,
// are dropped.
export function substituteTokenReferences(declarations) {
  const table = new Map();
  for (const { name, value } of declarations) if (!table.has(name)) table.set(name, value);
  const out = [];
  for (const { name, value } of declarations) {
    const resolved = substitute(value, table, new Set([name]));
    if (resolved === null || CSS_WIDE.has(resolved.trim().toLowerCase())) continue;
    out.push({ name, value: resolved.trim() });
  }
  return out;
}

export function unquote(family) {
  const t = family.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.at(-1) === t[0]) return t.slice(1, -1).replace(/\\(.)/g, '$1');
  return t.replace(/\s+/g, ' ');
}

export function familyList(fontFamily) {
  return splitTopLevel(fontFamily, ',').map((p) => unquote(p.text)).filter(Boolean);
}

export const firstFamily = (fontFamily) => familyList(fontFamily)[0] ?? '';

export const isGenericFamily = (family) => GENERIC_FAMILIES.has(family.toLowerCase());

// resolved: [{ name, colour, fontSize, fontFamily }] as the browser computed them at one width.
// A value valid as a colour or a size is not also a font family (`black` parses as both).
export function tokenSet(resolved) {
  const colours = new Set();
  const fontSizes = [];
  const fontFamilies = new Set();
  for (const t of resolved) {
    if (t.colour !== null) colours.add(t.colour);
    if (t.fontSize !== null && Number.isFinite(t.fontSize)) fontSizes.push(t.fontSize);
    if (t.fontFamily !== null && t.colour === null && t.fontSize === null) fontFamilies.add(t.fontFamily);
  }
  const webFamilies = new Set();
  for (const stack of fontFamilies) {
    const first = firstFamily(stack);
    if (first && !isGenericFamily(first)) webFamilies.add(first);
  }
  return { colours, fontSizes: [...new Set(fontSizes)].sort((a, b) => a - b), fontFamilies, families: webFamilies };
}
