import path from 'node:path';
import { ToolError } from '../exit-codes.js';
import { readBaseCommit } from '../git.js';
import { globToRegExp, matchesAny } from '../glob.js';
import { buildVerdict, makeFinding } from '../verdict.js';
import { RULES } from './rules.js';
import { scanSource } from './scan.js';

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

export function runStaticLane({ config, fileReader, clock, kanonVersion, engines, mode }) {
  const { root, sourceGlobs, tokenStylesheets, allowList } = config;
  if (fileReader.stat(root) !== 'dir') throw new ToolError(`static.root is not a directory: ${root}`);
  const patterns = sourceGlobs.map(globToRegExp);
  const matched = fileReader.listFiles(root)
    .map((abs) => toPosix(path.relative(root, abs)))
    .filter((rel) => matchesAny(rel, patterns))
    .sort();
  if (matched.length === 0) throw new ToolError(`static.sourceGlobs matched no files under ${root}`);

  for (const sheet of tokenStylesheets) {
    if (fileReader.stat(path.resolve(root, ...sheet.split('/'))) !== 'file') {
      throw new ToolError(`declared token stylesheet does not exist: ${sheet}`);
    }
  }
  const exempt = new Set(tokenStylesheets);
  const scanned = matched.filter((rel) => !exempt.has(rel));
  if (scanned.length === 0) throw new ToolError('every matched file is an exempt token stylesheet; nothing was scanned');

  const all = [];
  for (const rel of scanned) {
    const text = fileReader.readText(path.resolve(root, ...rel.split('/')));
    for (const hit of scanSource(rel, text)) {
      const rule = RULES[hit.ruleId];
      all.push(makeFinding({
        ruleId: hit.ruleId,
        severity: rule.severity,
        file: rel,
        line: hit.line,
        measured: hit.measured,
        expected: rule.expected,
        fixClass: rule.fixClass,
      }));
    }
  }

  const used = new Set();
  const findings = [];
  const allowed = [];
  for (const finding of all) {
    const index = allowList.findIndex((e) => e.rule === finding.ruleId && e.file === finding.file && e.line === finding.line);
    if (index < 0) {
      findings.push(finding);
    } else {
      used.add(index);
      allowed.push({ ...finding, reason: allowList[index].reason });
    }
  }
  const unusedAllowEntries = allowList
    .filter((_, index) => !used.has(index))
    .map(({ rule, file, line }) => ({ rule, file, line }));

  return buildVerdict({
    run: {
      lane: 'static',
      mode,
      kanonVersion,
      engines,
      baseCommit: readBaseCommit(fileReader, root),
      generatedAt: clock.now(),
      counts: {
        filesMatched: matched.length,
        filesExempt: matched.length - scanned.length,
        filesScanned: scanned.length,
        pagesVisited: 0,
      },
    },
    findings,
    allowed,
    extra: { unusedAllowEntries },
  });
}
