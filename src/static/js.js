// A lexer for JavaScript and TypeScript with optional JSX. It tells code apart from comments,
// strings, template literals, regular expressions and JSX text, and reports `style` attributes.

const EXPRESSION_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else',
  'yield', 'await', 'default',
]);

class JsxMismatch extends Error {}

const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === '﻿';
const isIdentStart = (c) => c !== undefined && /[A-Za-z_$\u0080-￿]/.test(c);
const isIdentPart = (c) => c !== undefined && /[\w$\u0080-￿]/.test(c);

export function skipString(src, i, end) {
  const quote = src[i];
  let j = i + 1;
  while (j < end && src[j] !== quote && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
  return Math.min(j + 1, end);
}

export function skipTemplate(src, i, end, ctx) {
  let j = i + 1;
  while (j < end) {
    const c = src[j];
    if (c === '\\') j += 2;
    else if (c === '`') return j + 1;
    else if (c === '$' && src[j + 1] === '{') j = scanJs(src, j + 2, end, ctx, true) + 1;
    else j += 1;
  }
  return end;
}

function skipRegex(src, i, end) {
  let j = i + 1;
  let inClass = false;
  while (j < end) {
    const c = src[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '\n') return j;
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      j += 1;
      while (j < end && isIdentPart(src[j])) j += 1;
      return j;
    }
    j += 1;
  }
  return end;
}

function skipComment(src, i, end) {
  if (src[i + 1] === '/') {
    const nl = src.indexOf('\n', i);
    return nl < 0 || nl > end ? end : nl;
  }
  const close = src.indexOf('*/', i + 2);
  return close < 0 || close + 2 > end ? end : close + 2;
}

// Scans code from i. With untilBrace, stops at the unmatched `}` and returns its index; otherwise returns end.
export function scanJs(src, i, end, ctx, untilBrace = false) {
  let depth = 0;
  let exprAllowed = true;
  while (i < end) {
    const c = src[i];
    if (isSpace(c)) {
      i += 1;
      continue;
    }
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipComment(src, i, end);
      continue;
    }
    if (c === '"' || c === "'") {
      i = skipString(src, i, end);
      exprAllowed = false;
      continue;
    }
    if (c === '`') {
      i = skipTemplate(src, i, end, ctx);
      exprAllowed = false;
      continue;
    }
    if (c === '/') {
      if (exprAllowed) {
        i = skipRegex(src, i, end);
        exprAllowed = false;
      } else {
        i += 1;
        exprAllowed = true;
      }
      continue;
    }
    if (c === '{') {
      depth += 1;
      i += 1;
      exprAllowed = true;
      continue;
    }
    if (c === '}') {
      if (depth === 0 && untilBrace) return i;
      depth = Math.max(0, depth - 1);
      i += 1;
      exprAllowed = true;
      continue;
    }
    if (c === '<' && ctx.jsx && exprAllowed && /[A-Za-z_$>]/.test(src[i + 1] ?? '')) {
      const after = tryJsx(src, i, end, ctx);
      if (after > i) {
        i = after;
        exprAllowed = false;
        continue;
      }
    }
    if (isIdentStart(c) || /[0-9]/.test(c)) {
      let j = i + 1;
      while (j < end && (isIdentPart(src[j]) || (src[j] === '.' && /[0-9]/.test(c)))) j += 1;
      exprAllowed = EXPRESSION_KEYWORDS.has(src.slice(i, j));
      i = j;
      continue;
    }
    if (c === ')' || c === ']') {
      i += 1;
      exprAllowed = false;
      continue;
    }
    i += 1;
    exprAllowed = true;
  }
  return end;
}

function tryJsx(src, i, end, ctx) {
  const mark = ctx.mark();
  try {
    return parseJsxElement(src, i, end, ctx);
  } catch (err) {
    if (!(err instanceof JsxMismatch)) throw err;
    ctx.reset(mark);
    return -1;
  }
}

function skipSpace(src, j) {
  while (j < src.length && isSpace(src[j])) j += 1;
  return j;
}

function closeBrace(src, from, end, ctx) {
  const close = scanJs(src, from, end, ctx, true);
  if (close >= end) throw new JsxMismatch();
  return close;
}

function parseJsxElement(src, i, end, ctx) {
  let j = i + 1;
  if (src[j] === '>') return parseJsxChildren(src, j + 1, end, ctx);
  const name = /^[A-Za-z_$][\w$.:-]*/.exec(src.slice(j, j + 256));
  if (!name) throw new JsxMismatch();
  j += name[0].length;
  for (;;) {
    j = skipSpace(src, j);
    if (j >= end) throw new JsxMismatch();
    if (src[j] === '/' && src[j + 1] === '>') return j + 2;
    if (src[j] === '>') return parseJsxChildren(src, j + 1, end, ctx);
    if (src[j] === '{') {
      j = closeBrace(src, j + 1, end, ctx) + 1;
      continue;
    }
    const attr = /^[A-Za-z_$][\w$:.-]*/.exec(src.slice(j, j + 256));
    if (!attr) throw new JsxMismatch();
    const nameStart = j;
    j = skipSpace(src, j + attr[0].length);
    let value = null;
    if (src[j] === '=') {
      j = skipSpace(src, j + 1);
      const q = src[j];
      if (q === '"' || q === "'") {
        const close = src.indexOf(q, j + 1);
        if (close < 0 || close >= end) throw new JsxMismatch();
        value = { kind: 'string', start: j + 1, end: close };
        j = close + 1;
      } else if (q === '{') {
        const close = closeBrace(src, j + 1, end, ctx);
        value = { kind: 'expression', start: j + 1, end: close };
        j = close + 1;
      } else if (q === '<') {
        j = parseJsxElement(src, j, end, ctx);
      } else {
        throw new JsxMismatch();
      }
    }
    if (attr[0] === 'style') ctx.styleAttribute(nameStart, j, value);
  }
}

function parseJsxChildren(src, j, end, ctx) {
  while (j < end) {
    const c = src[j];
    if (c === '<') {
      if (src[j + 1] === '/') {
        const gt = src.indexOf('>', j);
        if (gt < 0 || gt >= end) throw new JsxMismatch();
        return gt + 1;
      }
      j = parseJsxElement(src, j, end, ctx);
      continue;
    }
    if (c === '{') {
      j = closeBrace(src, j + 1, end, ctx) + 1;
      continue;
    }
    j += 1;
  }
  throw new JsxMismatch();
}

// Calls visit(kind, start, end) over a JS range: 'string' and 'template' give content ranges at any depth;
// characters at bracket depth 0 come as kind 'char'.
export function walkJsRange(src, a, b, visit) {
  let i = a;
  let depth = 0;
  while (i < b) {
    const c = src[i];
    if (c === '/' && (src[i + 1] === '/' || src[i + 1] === '*')) {
      i = skipComment(src, i, b);
      continue;
    }
    if (c === '"' || c === "'") {
      const after = skipString(src, i, b);
      visit('string', i + 1, Math.max(i + 1, after - 1));
      i = after;
      continue;
    }
    if (c === '`') {
      const after = skipTemplate(src, i, b, { jsx: false, mark: () => 0, reset() {}, styleAttribute() {} });
      visit('template', i + 1, Math.max(i + 1, after - 1));
      i = after;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth += 1;
    else if (c === ')' || c === ']' || c === '}') depth -= 1;
    else if (depth === 0) visit('char', i, i + 1);
    i += 1;
  }
}
