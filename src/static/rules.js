export const RULES = Object.freeze({
  'static.colour-literal': {
    severity: 'blocking',
    expected: 'a colour token reference, var(--…)',
    fixClass: 'use-token',
  },
  'static.px-font-size': {
    severity: 'blocking',
    expected: 'a font-size token reference, var(--…)',
    fixClass: 'use-token',
  },
  'static.font-family-literal': {
    severity: 'blocking',
    expected: 'a font-family token reference, var(--…), or a generic family keyword',
    fixClass: 'use-token',
  },
  'static.inline-style': {
    severity: 'blocking',
    expected: 'no style attribute; style through a class in a stylesheet',
    fixClass: 'move-to-stylesheet',
  },
});

export const RULE_IDS = Object.freeze(Object.keys(RULES));
