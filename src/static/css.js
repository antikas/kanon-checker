// CSS text helpers. Every function preserves offsets so findings map back to source lines.

function blank(chars, from, to) {
  for (let k = from; k < to; k += 1) if (chars[k] !== '\n' && chars[k] !== '\r') chars[k] = ' ';
}

// Returns two same-length copies of `text`: comments blanked, and comments plus string and url() contents blanked.
export function maskCss(text, { lineComments = false } = {}) {
  const noComments = text.split('');
  const noStrings = text.split('');
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      const end = close < 0 ? n : close + 2;
      blank(noComments, i, end);
      blank(noStrings, i, end);
      i = end;
      continue;
    }
    if (lineComments && c === '/' && text[i + 1] === '/') {
      let end = text.indexOf('\n', i);
      if (end < 0) end = n;
      blank(noComments, i, end);
      blank(noStrings, i, end);
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      const end = Math.min(j, n);
      blank(noStrings, i + 1, end);
      i = end + 1;
      continue;
    }
    if ((c === 'u' || c === 'U') && /^url\(/i.test(text.slice(i, i + 4)) && !/[\w-]/.test(text[i - 1] ?? '')) {
      const close = text.indexOf(')', i + 4);
      const end = close < 0 ? n : close;
      blank(noStrings, i + 4, end);
      i = end;
      continue;
    }
    i += 1;
  }
  return { noComments: noComments.join(''), noStrings: noStrings.join('') };
}

const PROPERTY = /^(?:--[\w-]+|-?[A-Za-z_][\w-]*)$/;

// Finds declarations in masked CSS. `inline` treats the whole text as one declaration list (a style attribute).
export function cssDeclarations(masked, { inline = false } = {}) {
  const out = [];
  let depth = 0;
  let paren = 0;
  let segStart = 0;
  for (let i = 0; i <= masked.length; i += 1) {
    const atEnd = i === masked.length;
    const c = atEnd ? ';' : masked[i];
    if (c === '(') paren += 1;
    else if (c === ')') paren = Math.max(0, paren - 1);
    if (!atEnd && paren > 0) continue;
    if (c !== ';' && c !== '{' && c !== '}') continue;
    if (c !== '{' && (inline || depth >= 1)) {
      const segment = masked.slice(segStart, i);
      const colon = segment.indexOf(':');
      if (colon >= 0) {
        const property = segment.slice(0, colon).trim();
        if (PROPERTY.test(property)) {
          out.push({
            property: property.startsWith('--') ? property : property.toLowerCase(),
            valueStart: segStart + colon + 1,
            valueEnd: i,
          });
        }
      }
    }
    if (c === '{') depth += 1;
    else if (c === '}') depth = Math.max(0, depth - 1);
    segStart = i + 1;
  }
  return out;
}

// Splits on a separator at paren depth 0, outside quotes. Returns [{ text, start }].
export function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (separator === ' ' ? /\s/.test(c) : c === separator)) {
      parts.push({ text: text.slice(start, i), start });
      start = i + 1;
    }
  }
  parts.push({ text: text.slice(start), start });
  return parts;
}

export function matchingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}
