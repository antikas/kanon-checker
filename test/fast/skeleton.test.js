import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

test('package declares the fast and deep lanes through the wrapper', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.test, 'node scripts/run-tests.mjs fast');
  assert.equal(pkg.scripts['test:deep'], 'node scripts/run-tests.mjs deep');
});
