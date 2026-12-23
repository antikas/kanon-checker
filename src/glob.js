function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function globBody(glob) {
  let re = '';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:[^/]+/)*';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
        continue;
      }
      re += '[^/]*';
      i += 1;
      continue;
    }
    if (c === '?') {
      re += '[^/]';
      i += 1;
      continue;
    }
    if (c === '{') {
      const close = glob.indexOf('}', i);
      if (close > i) {
        re += '(?:' + glob.slice(i + 1, close).split(',').map(globBody).join('|') + ')';
        i = close + 1;
        continue;
      }
    }
    re += escapeRegExp(c);
    i += 1;
  }
  return re;
}

// Globs are posix-style and relative to the scan root: `*`, `**`, `?` and `{a,b}`.
export function globToRegExp(glob) {
  return new RegExp('^' + globBody(glob.replace(/^\.\//, '')) + '$');
}

export function matchesAny(relPosix, regexps) {
  return regexps.some((re) => re.test(relPosix));
}
