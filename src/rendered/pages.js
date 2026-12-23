import path from 'node:path';
import { ToolError } from '../exit-codes.js';
import { globToRegExp, matchesAny } from '../glob.js';

const toPosix = (rel) => rel.split(path.sep).join('/');

export function discoverPages(fileReader, buildDir) {
  return fileReader.listFiles(buildDir)
    .map((abs) => toPosix(path.relative(buildDir, abs)))
    .filter((rel) => rel.toLowerCase().endsWith('.html'))
    .sort();
}

export function checkPageSet(discovered, expected) {
  const found = new Set(discovered);
  const wanted = new Set(expected);
  const extra = discovered.filter((p) => !wanted.has(p));
  const missing = expected.filter((p) => !found.has(p)).sort();
  if (extra.length === 0 && missing.length === 0) return;
  const parts = [];
  if (extra.length) parts.push(`not in rendered.expectedPages: ${extra.join(', ')}`);
  if (missing.length) parts.push(`expected but not built: ${missing.join(', ')}`);
  throw new ToolError(`discovered page set differs from rendered.expectedPages (${parts.join('; ')})`);
}

// Skipped when no sourceGlobs are declared.
export function checkFreshness(fileReader, { buildDir, sourceRoot, sourceGlobs }) {
  if (sourceGlobs.length === 0) return;
  const patterns = sourceGlobs.map(globToRegExp);
  const insideBuild = (abs) => {
    const rel = path.relative(buildDir, abs);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  const sources = fileReader.listFiles(sourceRoot)
    .filter((abs) => !insideBuild(abs))
    .filter((abs) => matchesAny(toPosix(path.relative(sourceRoot, abs)), patterns));
  if (sources.length === 0) throw new ToolError(`rendered.sourceGlobs matched no files under ${sourceRoot}`);
  const newest = (files) => Math.max(...files.map((f) => fileReader.mtimeMs(f)));
  const newestBuild = newest(fileReader.listFiles(buildDir));
  const newestSource = newest(sources);
  if (newestBuild < newestSource) {
    throw new ToolError(`stale build: ${buildDir} is older than the newest file matched by rendered.sourceGlobs; rebuild first`);
  }
}
