// In-page measurement module: the one browser-only piece of the rendered lane.
// measurePage runs inside the page (page.evaluate serialises it), so it must not reference
// anything outside its own body.
//
// input: { tokens: [{ name, value }], marker } where value has its var() references substituted
// and marker is the attribute set on each measured text element so the driver can find it again
// through the DevTools Protocol.
//
// Returns the measurement the pure probe rules read:
// {
//   viewport: { scrollWidth, clientWidth },
//   overflowOffenders: [{ element, left, right }],
//   clipped: [{ element, hidden }],
//   targets: [{ element, width, height, inlineLink }],
//   headlines: [{ element, tag, lines }],
//   text: [{ element, hidden, color, background, fontSize, fontFamily, mark }],
//   tokens: [{ name, colour, fontSize, fontFamily }],
//   fontFaces: [{ family, status }],
// }
export function measurePage({ tokens, marker }) {
  const doc = document.documentElement;
  const body = document.body;
  const style = (el) => getComputedStyle(el);
  const round = (n) => Math.round(n * 100) / 100;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TITLE', 'HEAD']);
  const CLIPPING = new Set(['hidden', 'clip']);
  const SCROLLING = new Set(['auto', 'scroll']);

  const describe = (el) => {
    const parts = [];
    for (let n = el; n && n !== body && n !== doc; n = n.parentElement) {
      const tag = n.tagName.toLowerCase();
      if (n.id) {
        parts.unshift(`${tag}#${n.id}`);
        break;
      }
      const same = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [n];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(n) + 1})` : tag);
    }
    return parts.length ? parts.join(' > ') : el.tagName.toLowerCase();
  };

  const rendered = (el) => el.getClientRects().length > 0 && style(el).visibility === 'visible';

  // Clip-rect, clip-path inset and 1px overflow-hidden boxes: the visually hidden pattern.
  const visuallyHidden = (el) => {
    for (let n = el; n && n !== doc; n = n.parentElement) {
      const s = style(n);
      if (s.clip !== 'auto' && (s.position === 'absolute' || s.position === 'fixed')) return true;
      if (/^inset\((50|100)%/.test(s.clipPath)) return true;
      if (CLIPPING.has(s.overflowX) || CLIPPING.has(s.overflowY)) {
        const r = n.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) return true;
      }
    }
    return false;
  };

  const all = [...body.querySelectorAll('*')].filter((el) => !SKIP.has(el.tagName));

  // layout.overflow
  const clientWidth = doc.clientWidth;
  const scrollWidth = doc.scrollWidth;
  const overflowOffenders = [];
  if (scrollWidth > clientWidth) {
    const scrollableAncestor = (el) => {
      for (let n = el.parentElement; n && n !== body && n !== doc; n = n.parentElement) {
        const ox = style(n).overflowX;
        if (SCROLLING.has(ox) || CLIPPING.has(ox)) return true;
      }
      return false;
    };
    const offending = new Set();
    for (const el of all) {
      if (!rendered(el)) continue;
      const r = el.getBoundingClientRect();
      if ((r.right > clientWidth + 0.5 || r.left < -0.5) && !scrollableAncestor(el)) offending.add(el);
    }
    for (const el of offending) {
      if (offending.has(el.parentElement)) continue;
      const r = el.getBoundingClientRect();
      overflowOffenders.push({ element: describe(el), left: round(r.left), right: round(r.right) });
    }
  }

  // layout.clipped: a text rectangle reaching past the padding box of an overflow hidden or clip box.
  const clipped = [];
  for (const el of [body, ...all]) {
    const s = style(el);
    const clipX = CLIPPING.has(s.overflowX);
    const clipY = CLIPPING.has(s.overflowY);
    if ((!clipX && !clipY) || !rendered(el)) continue;
    const r = el.getBoundingClientRect();
    const box = { left: r.left + el.clientLeft, top: r.top + el.clientTop };
    box.right = box.left + el.clientWidth;
    box.bottom = box.top + el.clientHeight;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let cut = false;
    for (let t = walker.nextNode(); t && !cut; t = walker.nextNode()) {
      if (!t.data.trim() || !t.parentElement || !rendered(t.parentElement)) continue;
      let scrolled = false;
      for (let n = t.parentElement; n && n !== el; n = n.parentElement) {
        const ps = style(n);
        if (SCROLLING.has(ps.overflowX) || SCROLLING.has(ps.overflowY)) scrolled = true;
      }
      if (scrolled) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const rect of range.getClientRects()) {
        if (rect.width === 0 || rect.height === 0) continue;
        if (clipX && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5)) cut = true;
        if (clipY && (rect.bottom > box.bottom + 0.5 || rect.top < box.top - 0.5)) cut = true;
      }
    }
    if (cut) clipped.push({ element: describe(el), hidden: visuallyHidden(el) });
  }

  // target.min
  const INTERACTIVE = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, '
    + '[role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], '
    + '[role="menuitem"], [role="option"], [tabindex]:not([tabindex="-1"])';
  const blockOf = (el) => {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const d = style(n).display;
      if (d !== 'inline' && d !== 'contents') return n;
    }
    return doc;
  };
  const targets = [];
  for (const el of body.querySelectorAll(INTERACTIVE)) {
    if (el.matches(':disabled') || !rendered(el) || visuallyHidden(el)) continue;
    const r = el.getBoundingClientRect();
    const inlineLink = el.tagName === 'A' && style(el).display === 'inline'
      && blockOf(el).textContent.trim().length > el.textContent.trim().length;
    targets.push({ element: describe(el), width: round(r.width), height: round(r.height), inlineLink });
  }

  // headline.lines: distinct line boxes over the heading's text.
  const headlines = [];
  for (const el of body.querySelectorAll('h1, h2')) {
    if (!rendered(el) || visuallyHidden(el)) continue;
    const rects = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (!t.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(t);
      for (const rect of range.getClientRects()) if (rect.width > 0 && rect.height > 0) rects.push(rect);
    }
    rects.sort((a, b) => a.top - b.top);
    let lines = 0;
    let lastBottom = -Infinity;
    for (const rect of rects) {
      const middle = (rect.top + rect.bottom) / 2;
      if (middle > lastBottom) {
        lines += 1;
        lastBottom = rect.bottom;
      }
    }
    headlines.push({ element: describe(el), tag: el.tagName.toLowerCase(), lines });
  }

  // Text elements: an element with its own non-blank text.
  const probe = document.createElement('div');
  probe.style.setProperty('display', 'none');
  body.appendChild(probe);
  const canvasProbe = document.createElement('div');
  canvasProbe.style.setProperty('background-color', 'Canvas');
  probe.appendChild(canvasProbe);
  const canvas = style(canvasProbe).backgroundColor;
  const alpha = (colour) => {
    const m = /^rgba\(([^)]*)\)$/.exec(colour);
    if (m) return Number(m[1].split(',')[3]);
    const slash = /\/\s*([\d.]+%?)\s*\)$/.exec(colour);
    if (slash) return slash[1].endsWith('%') ? Number(slash[1].slice(0, -1)) / 100 : Number(slash[1]);
    return colour === 'transparent' ? 0 : 1;
  };
  const background = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const bg = style(n).backgroundColor;
      if (alpha(bg) >= 1) return bg;
    }
    return canvas;
  };
  const text = [];
  for (const el of all) {
    if (el === probe || !rendered(el)) continue;
    if (![...el.childNodes].some((c) => c.nodeType === Node.TEXT_NODE && c.data.trim())) continue;
    const s = style(el);
    const hidden = visuallyHidden(el);
    const entry = {
      element: describe(el),
      hidden,
      color: s.color,
      background: background(el),
      fontSize: parseFloat(s.fontSize),
      fontFamily: s.fontFamily,
    };
    if (!hidden) {
      entry.mark = String(text.length);
      el.setAttribute(marker, entry.mark);
    }
    text.push(entry);
  }

  // Tokens resolved at this width under this page's root: a declaration the browser rejects
  // for a property leaves that property empty.
  const resolved = [];
  for (const { name, value } of tokens) {
    const out = { name, colour: null, fontSize: null, fontFamily: null };
    for (const [property, key] of [['color', 'colour'], ['font-size', 'fontSize'], ['font-family', 'fontFamily']]) {
      const child = document.createElement('div');
      child.style.setProperty(property, value);
      if (child.style.getPropertyValue(property) === '') continue;
      probe.appendChild(child);
      const computed = style(child).getPropertyValue(property);
      out[key] = key === 'fontSize' ? parseFloat(computed) : computed;
      child.remove();
    }
    resolved.push(out);
  }
  probe.remove();

  const fontFaces = [...document.fonts].map((f) => ({ family: f.family, status: f.status }));

  return {
    viewport: { scrollWidth, clientWidth },
    overflowOffenders,
    clipped,
    targets,
    headlines,
    text,
    tokens: resolved,
    fontFaces,
  };
}
