import { ToolError } from '../exit-codes.js';
import { cssDeclarations, maskCss } from './css.js';
import { scanJs, skipTemplate, walkJsRange } from './js.js';
import { analyzeValue } from './values.js';

const LANGUAGES = {
  '.css': 'css',
  '.scss': 'scss',
  '.astro': 'astro',
  '.html': 'html',
  '.htm': 'html',
  '.tsx': 'jsx',
  '.jsx': 'jsx',
  '.js': 'jsx',
  '.ts': 'js',
  '.mjs': 'js',
  '.cjs': 'js',
};

export const SUPPORTED_EXTENSIONS = Object.freeze(Object.keys(LANGUAGES));

function maskPlaceholders(text) {
  const chars = text.split('');
  let i = text.indexOf('${');
  while (i >= 0) {
    let depth = 0;
    let j = i + 1;
    for (; j < text.length; j += 1) {
      if (text[j] === '{') depth += 1;
      else if (text[j] === '}' && --depth === 0) break;
    }
    for (let k = i; k <= Math.min(j, text.length - 1); k += 1) if (chars[k] !== '\n') chars[k] = ' ';
    i = text.indexOf('${', j);
  }
  return chars.join('');
}

function createContext(src) {
  const hits = [];
  const ctx = {
    jsx: true,
    hits,
    emit(ruleId, offset, measured) {
      hits.push({ ruleId, offset, measured });
    },
    mark: () => hits.length,
    reset(length) {
      hits.length = length;
    },
    styleAttribute(nameStart, attrEnd, value) {
      ctx.emit('static.inline-style', nameStart, src.slice(nameStart, attrEnd).replace(/\s+/g, ' ').trim().slice(0, 160));
      if (!value) return;
      if (value.kind === 'string') inlineCss(src, value.start, value.end, ctx);
      else if (value.kind === 'template') inlineCss(src, value.start, value.end, ctx, true);
      else styleExpression(src, value.start, value.end, ctx);
    },
  };
  return ctx;
}

function inlineCss(src, a, b, ctx, template = false) {
  const text = template ? maskPlaceholders(src.slice(a, b)) : src.slice(a, b);
  const { noStrings } = maskCss(text);
  for (const decl of cssDeclarations(noStrings, { inline: true })) {
    analyzeValue(decl.property, text.slice(decl.valueStart, decl.valueEnd), a + decl.valueStart, ctx.emit);
  }
}

function cssBlock(src, a, b, ctx, lineComments) {
  const text = src.slice(a, b);
  const { noStrings } = maskCss(text, { lineComments });
  for (const decl of cssDeclarations(noStrings)) {
    analyzeValue(decl.property, text.slice(decl.valueStart, decl.valueEnd), a + decl.valueStart, ctx.emit, { lineComments });
  }
}

function cssPropertyFromKey(key) {
  if (key.startsWith('--')) return key;
  if (key.includes('-')) return key.toLowerCase();
  const kebab = key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase());
  return /^(webkit|moz|ms|o)-/.test(kebab) ? '-' + kebab : kebab;
}

function trimRange(src, a, b) {
  while (a < b && /\s/.test(src[a])) a += 1;
  while (b > a && /\s/.test(src[b - 1])) b -= 1;
  return [a, b];
}

function objectProperty(src, a, b, ctx) {
  [a, b] = trimRange(src, a, b);
  if (a >= b || src.startsWith('...', a)) return;
  let key;
  let j;
  const q = src[a];
  if (q === '"' || q === "'") {
    const close = src.indexOf(q, a + 1);
    if (close < 0 || close >= b) return;
    key = src.slice(a + 1, close);
    j = close + 1;
  } else {
    const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(a, b));
    if (!m) return;
    key = m[0];
    j = a + m[0].length;
  }
  while (j < b && /\s/.test(src[j])) j += 1;
  if (src[j] !== ':') return;
  const property = cssPropertyFromKey(key);
  const [vs, ve] = trimRange(src, j + 1, b);
  const whole = src.slice(vs, ve);
  if (property === 'font-size' && /^-?(?:\d+\.?\d*|\.\d+)$/.test(whole) && Number(whole) !== 0) {
    ctx.emit('static.px-font-size', vs, `${whole} (unitless, rendered as px)`);
  }
  walkJsRange(src, vs, ve, (kind, s, e) => {
    if (kind === 'string') analyzeValue(property, src.slice(s, e), s, ctx.emit);
    else if (kind === 'template') analyzeValue(property, maskPlaceholders(src.slice(s, e)), s, ctx.emit);
  });
}

function styleExpression(src, a, b, ctx) {
  [a, b] = trimRange(src, a, b);
  if (a >= b) return;
  const first = src[a];
  if ((first === '"' || first === "'") && src[b - 1] === first) {
    inlineCss(src, a + 1, b - 1, ctx);
  } else if (first === '`' && src[b - 1] === '`') {
    inlineCss(src, a + 1, b - 1, ctx, true);
  } else if (first === '{' && src[b - 1] === '}') {
    let start = a + 1;
    walkJsRange(src, a + 1, b - 1, (kind, s) => {
      if (kind === 'char' && src[s] === ',') {
        objectProperty(src, start, s, ctx);
        start = s + 1;
      }
    });
    objectProperty(src, start, b - 1, ctx);
  }
}

function findClosingTag(src, from, name) {
  const re = new RegExp(`</${name}\\s*>`, 'ig');
  re.lastIndex = from;
  const m = re.exec(src);
  return m ? { start: m.index, end: m.index + m[0].length } : { start: src.length, end: src.length };
}

function parseMarkupTag(src, i, ctx, astro) {
  const n = src.length;
  const nameMatch = /^[A-Za-z][\w:.-]*/.exec(src.slice(i + 1, i + 257));
  const tag = nameMatch[0].toLowerCase();
  let j = i + 1 + nameMatch[0].length;
  let lang = '';
  for (;;) {
    while (j < n && /\s/.test(src[j])) j += 1;
    if (j >= n) return n;
    if (src[j] === '>' || (src[j] === '/' && src[j + 1] === '>')) {
      j += src[j] === '>' ? 1 : 2;
      break;
    }
    if (astro && src[j] === '{') {
      j = scanJs(src, j + 1, n, ctx, true) + 1;
      continue;
    }
    const attr = /^[^\s=/>"'{}]+/.exec(src.slice(j, j + 256));
    if (!attr) {
      j += 1;
      continue;
    }
    const nameStart = j;
    j += attr[0].length;
    while (j < n && /\s/.test(src[j])) j += 1;
    let value = null;
    if (src[j] === '=') {
      j += 1;
      while (j < n && /\s/.test(src[j])) j += 1;
      const q = src[j];
      if (q === '"' || q === "'") {
        const close = src.indexOf(q, j + 1);
        const end = close < 0 ? n : close;
        value = { kind: 'string', start: j + 1, end };
        j = end + 1;
      } else if (astro && q === '{') {
        const close = scanJs(src, j + 1, n, ctx, true);
        value = { kind: 'expression', start: j + 1, end: close };
        j = close + 1;
      } else if (astro && q === '`') {
        const after = skipTemplate(src, j, n, ctx);
        value = { kind: 'template', start: j + 1, end: after - 1 };
        j = after;
      } else {
        const bare = /^[^\s>]*/.exec(src.slice(j))[0];
        value = { kind: 'string', start: j, end: j + bare.length };
        j += bare.length;
      }
    }
    const attrName = attr[0].toLowerCase();
    if (attrName === 'style') ctx.styleAttribute(nameStart, j, value);
    if (attrName === 'lang' && value?.kind === 'string') lang = src.slice(value.start, value.end).toLowerCase();
  }
  if (tag === 'style') {
    const close = findClosingTag(src, j, 'style');
    cssBlock(src, j, close.start, ctx, lang === 'scss' || lang === 'sass' || lang === 'less');
    return close.end;
  }
  if (tag === 'script') return findClosingTag(src, j, 'script').end;
  return j;
}

function scanMarkup(src, ctx, astro) {
  const n = src.length;
  let i = 0;
  if (astro) {
    const open = /^﻿?\s*---[ \t]*\r?\n/.exec(src);
    if (open) {
      const close = /^---[ \t]*$/gm;
      close.lastIndex = open[0].length;
      const m = close.exec(src);
      i = m ? m.index + m[0].length : n;
    }
  }
  while (i < n) {
    const c = src[i];
    if (c === '<' && src.startsWith('<!--', i)) {
      const close = src.indexOf('-->', i + 4);
      i = close < 0 ? n : close + 3;
    } else if (c === '<' && /[A-Za-z]/.test(src[i + 1] ?? '')) {
      i = parseMarkupTag(src, i, ctx, astro);
    } else if (c === '<' && src[i + 1] === '/') {
      const close = src.indexOf('>', i);
      i = close < 0 ? n : close + 1;
    } else if (astro && c === '{') {
      i = scanJs(src, i + 1, n, ctx, true) + 1;
    } else {
      i += 1;
    }
  }
}

function lineStarts(src) {
  const starts = [0];
  for (let i = 0; i < src.length; i += 1) if (src[i] === '\n') starts.push(i + 1);
  return starts;
}

function lineOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

export function languageOf(file) {
  const dot = file.lastIndexOf('.');
  return dot < 0 ? undefined : LANGUAGES[file.slice(dot).toLowerCase()];
}

// Returns raw hits { ruleId, line, measured }, one per rule and line, in source order.
export function scanSource(file, src) {
  const language = languageOf(file);
  if (!language) throw new ToolError(`unsupported source file type: ${file} (supported: ${SUPPORTED_EXTENSIONS.join(', ')})`);
  const ctx = createContext(src);
  if (language === 'css' || language === 'scss') cssBlock(src, 0, src.length, ctx, language === 'scss');
  else if (language === 'astro' || language === 'html') scanMarkup(src, ctx, language === 'astro');
  else {
    ctx.jsx = language === 'jsx';
    scanJs(src, 0, src.length, ctx);
  }
  const starts = lineStarts(src);
  const byKey = new Map();
  for (const hit of [...ctx.hits].sort((a, b) => a.offset - b.offset)) {
    const line = lineOf(starts, hit.offset);
    const key = `${hit.ruleId}\u0000${line}`;
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { ruleId: hit.ruleId, line, measured: [hit.measured] });
    else if (!existing.measured.includes(hit.measured)) existing.measured.push(hit.measured);
  }
  return [...byKey.values()].map((h) => ({ ruleId: h.ruleId, line: h.line, measured: h.measured.join(', ') }));
}
