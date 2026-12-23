import { maskCss, matchingParen, splitTopLevel } from './css.js';

const HEX = /(?<![\w#&-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const COLOUR_FUNCTION = /(?<![\w-])(?:rgba?|hsla?|oklch)\(/gi;
const PX = /(?<![\w.#-])-?(?:\d+\.?\d*|\.\d+)px(?![\w-])/gi;

export const GENERIC_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'math', 'emoji', 'fangsong',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded',
]);
const GLOBAL_KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer']);
const SYSTEM_FONTS = new Set(['caption', 'icon', 'menu', 'message-box', 'small-caption', 'status-bar']);
const SIZE_KEYWORDS = new Set([
  'xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'smaller', 'larger',
]);

function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

function familyItem(text, offset, emit) {
  const leading = text.length - text.trimStart().length;
  let item = text.trim().replace(/\s*!important$/i, '');
  if (item === '') return;
  const start = offset + leading;
  if (/^var\(/i.test(item)) {
    const close = matchingParen(item, 3);
    const inner = item.slice(4, close < 0 ? item.length : close);
    const comma = splitTopLevel(inner, ',');
    if (comma.length > 1) {
      const fallbackStart = comma[1].start;
      familyList(inner.slice(fallbackStart), start + 4 + fallbackStart, emit);
    }
    return;
  }
  if (/^[\w-]+\(/.test(item)) return;
  const quoted = /^["']/.test(item);
  const bare = item.toLowerCase();
  if (!quoted && (GENERIC_FAMILIES.has(bare) || GLOBAL_KEYWORDS.has(bare))) return;
  emit('static.font-family-literal', start, collapse(item));
}

function familyList(text, offset, emit) {
  for (const part of splitTopLevel(text, ',')) familyItem(part.text, offset + part.start, emit);
}

function isSizeToken(token) {
  const bare = token.split('/')[0].toLowerCase();
  if (bare === '') return false;
  if (SIZE_KEYWORDS.has(bare)) return true;
  if (/^(?:var|calc|clamp|min|max)\(/.test(bare)) return true;
  return /^-?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)$/.test(bare);
}

// `font` shorthand: the family list follows the size (and optional /line-height).
function fontShorthand(text, offset, emit) {
  const trimmed = text.trim().toLowerCase();
  if (SYSTEM_FONTS.has(trimmed) || GLOBAL_KEYWORDS.has(trimmed)) return;
  const firstComma = splitTopLevel(text, ',')[0];
  const tokens = splitTopLevel(firstComma.text, ' ').filter((t) => t.text !== '');
  let familyStart = -1;
  for (let k = 0; k < tokens.length; k += 1) {
    if (!isSizeToken(tokens[k].text)) continue;
    let next = k + 1;
    if (!tokens[k].text.includes('/') && tokens[next]?.text.startsWith('/')) {
      next = tokens[next].text === '/' ? next + 2 : next + 1;
    }
    familyStart = next < tokens.length ? tokens[next].start : -1;
  }
  if (familyStart < 0) return;
  familyList(text.slice(familyStart), offset + familyStart, emit);
}

// Applies the value rules to one declaration value. `offset` is the value's position in the source file.
export function analyzeValue(property, raw, offset, emit, { lineComments = false } = {}) {
  const { noComments, noStrings } = maskCss(raw, { lineComments });
  for (const m of noStrings.matchAll(HEX)) emit('static.colour-literal', offset + m.index, m[0]);
  for (const m of noStrings.matchAll(COLOUR_FUNCTION)) {
    const close = matchingParen(noComments, m.index + m[0].length - 1);
    emit('static.colour-literal', offset + m.index, collapse(noComments.slice(m.index, close < 0 ? undefined : close + 1)));
  }
  if (property === 'font-size' || property === 'font') {
    for (const m of noStrings.matchAll(PX)) emit('static.px-font-size', offset + m.index, m[0]);
  }
  if (property === 'font-family') familyList(noComments, offset, emit);
  else if (property === 'font') fontShorthand(noComments, offset, emit);
}
