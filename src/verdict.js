import { EXIT_BLOCKING, EXIT_COMPLETED } from './exit-codes.js';

export const VERDICT_SCHEMA = 'kanon.verdict.v1';
export const SEVERITIES = Object.freeze(['blocking', 'warning']);
export const MODES = Object.freeze(['report', 'gate']);

function requireString(value, name) {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(`finding.${name} must be a non-empty string`);
}

function requirePositiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) throw new TypeError(`finding.${name} must be a positive integer`);
}

// A finding locates either a source position (file and line) or a rendered position (page and width).
export function makeFinding(fields) {
  const { ruleId, severity, file, line, page, width, measured, expected, fixClass } = fields;
  requireString(ruleId, 'ruleId');
  if (!SEVERITIES.includes(severity)) throw new TypeError(`finding.severity must be one of ${SEVERITIES.join(', ')}`);
  const finding = { ruleId, severity };
  if (file !== undefined || line !== undefined) {
    if (page !== undefined || width !== undefined) throw new TypeError('finding has both file/line and page/width');
    requireString(file, 'file');
    requirePositiveInteger(line, 'line');
    finding.file = file;
    finding.line = line;
  } else {
    requireString(page, 'page');
    requirePositiveInteger(width, 'width');
    finding.page = page;
    finding.width = width;
  }
  if (measured === undefined || measured === null) throw new TypeError('finding.measured is required');
  requireString(expected, 'expected');
  requireString(fixClass, 'fixClass');
  finding.measured = measured;
  finding.expected = expected;
  finding.fixClass = fixClass;
  return finding;
}

function compareKey(a, b) {
  if (a === b) return 0;
  if (a === undefined) return -1;
  if (b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : 1;
}

export function compareFindings(a, b) {
  return compareKey(a.file, b.file)
    || compareKey(a.page, b.page)
    || compareKey(a.width, b.width)
    || compareKey(a.line, b.line)
    || compareKey(a.ruleId, b.ruleId)
    || compareKey(String(a.measured), String(b.measured));
}

function makeRunHeader(run) {
  const { lane, mode, kanonVersion, engines, baseCommit, generatedAt, counts } = run;
  requireString(lane, 'run.lane');
  if (!MODES.includes(mode)) throw new TypeError(`run.mode must be one of ${MODES.join(', ')}`);
  requireString(kanonVersion, 'run.kanonVersion');
  requireString(generatedAt, 'run.generatedAt');
  if (baseCommit !== null && typeof baseCommit !== 'string') throw new TypeError('run.baseCommit must be a string or null');
  if (!counts || !Number.isInteger(counts.filesScanned) || !Number.isInteger(counts.pagesVisited)) {
    throw new TypeError('run.counts must carry filesScanned and pagesVisited');
  }
  const sortedEngines = {};
  for (const key of Object.keys(engines ?? {}).sort()) sortedEngines[key] = engines[key];
  return { lane, mode, kanonVersion, engines: sortedEngines, baseCommit, generatedAt, counts: { ...counts } };
}

export function buildVerdict({ run, findings, allowed = [], extra = {} }) {
  const header = makeRunHeader(run);
  const sortedFindings = [...findings].sort(compareFindings);
  const sortedAllowed = [...allowed].sort(compareFindings);
  const summary = {
    blocking: sortedFindings.filter((f) => f.severity === 'blocking').length,
    warning: sortedFindings.filter((f) => f.severity === 'warning').length,
    allowed: sortedAllowed.length,
  };
  return { schema: VERDICT_SCHEMA, run: header, summary, findings: sortedFindings, allowed: sortedAllowed, ...extra };
}

export function serializeVerdict(verdict) {
  return JSON.stringify(verdict, null, 2) + '\n';
}

export function exitCodeFor(verdict) {
  if (verdict.run.mode === 'gate' && verdict.summary.blocking > 0) return EXIT_BLOCKING;
  return EXIT_COMPLETED;
}
