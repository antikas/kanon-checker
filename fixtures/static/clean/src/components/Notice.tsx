import type { ReactNode } from 'react';

// colour was #fff before the token pass
const copy = 'Set in a clean sans-serif face, never #fff on #ffff00.';
const pattern = /#[0-9a-f]{6}|rgb\(/i;

type Props<T,> = { children: ReactNode; tone: T };

export function Notice<T,>({ children, tone }: Props<T>) {
  const count = 3 < 4 ? 1 : 2;
  return (
    <aside className={`notice notice-${tone}`} data-count={count}>
      <p>{copy}</p>
      <p>Don't write font-family: Arial or style="color: #fff" in markup.</p>
      {/* style={{ color: '#fff' }} */}
      {pattern.test(copy) ? <strong className="notice-flag">sans-serif</strong> : null}
      {children}
    </aside>
  );
}
