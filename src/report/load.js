import { ToolError } from '../exit-codes.js';
import { makeFinding, MODES, VERDICT_SCHEMA } from '../verdict.js';

// Per lane: the field that locates a finding, and the counts its run header always carries.
const LANES = new Map([
  ['static', { location: 'file', counts: ['filesScanned', 'pagesVisited', 'filesMatched', 'filesExempt'] }],
  ['rendered', { location: 'page', counts: ['filesScanned', 'pagesVisited', 'widths', 'pageLoads'] }],
]);
const SECTIONS = {
  findings: { validate: validateFinding },
  allowed: { validate: validateAllowed },
  unusedAllowEntries: { validate: validateUnused, onlyLane: 'static' },
  incomplete: { validate: validateIncomplete, onlyLane: 'rendered' },
};
const UTC_TIME = /^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireText(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw new ToolError(`${label} must be a non-blank string`);
}

function requireCount(value, label) {
  if (!Number.isInteger(value) || value < 0) throw new ToolError(`${label} must be a non-negative integer`);
}

function isUtcTime(value) {
  if (typeof value !== 'string' || !UTC_TIME.test(value)) return false;
  const parsed = new Date(value);
  // Date rolls an impossible day into the next month, so the seconds must survive a round trip.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().split('.')[0] === value.split(/[.Z]/)[0];
}

function validateRun(run, label) {
  if (!MODES.includes(run.mode)) throw new ToolError(`${label}.mode is ${JSON.stringify(run.mode)}, expected one of ${MODES.join(', ')}`);
  requireText(run.kanonVersion, `${label}.kanonVersion`);
  if (!isObject(run.engines)) throw new ToolError(`${label}.engines must be a JSON object`);
  for (const [name, version] of Object.entries(run.engines)) {
    requireText(name, `${label}.engines: an engine name`);
    requireText(version, `${label}.engines[${JSON.stringify(name)}]`);
  }
  if (run.baseCommit !== null && (typeof run.baseCommit !== 'string' || run.baseCommit.trim() === '')) {
    throw new ToolError(`${label}.baseCommit must be a non-blank string or null`);
  }
  if (!isUtcTime(run.generatedAt)) throw new ToolError(`${label}.generatedAt must be an ISO-8601 UTC time`);
  if (!isObject(run.counts)) throw new ToolError(`${label}.counts must be a JSON object`);
  for (const name of new Set([...LANES.get(run.lane).counts, ...Object.keys(run.counts)])) requireCount(run.counts[name], `${label}.counts.${name}`);
}

function validateFinding(finding, lane, label) {
  if (!isObject(finding)) throw new ToolError(`${label} must be a JSON object`);
  let checked;
  try {
    checked = makeFinding(finding);
  } catch (err) {
    throw new ToolError(`${label}: ${err.message}`);
  }
  if (checked[LANES.get(lane).location] === undefined) {
    throw new ToolError(`${label}: location does not belong to the ${lane} lane`);
  }
}

function validateAllowed(finding, lane, label) {
  validateFinding(finding, lane, label);
  requireText(finding.reason, `${label}.reason`);
}

// Entries that are not findings carry only a rule and a location; the rest is filled in so makeFinding judges the location.
function validateLocation({ file, line, page, width }, lane, label) {
  validateFinding({ ruleId: 'location', severity: 'warning', file, line, page, width, measured: 0, expected: 'location', fixClass: 'location' }, lane, label);
}

function validateUnused(entry, lane, label) {
  if (!isObject(entry)) throw new ToolError(`${label} must be a JSON object`);
  requireText(entry.rule, `${label}.rule`);
  validateLocation(entry, lane, label);
}

function validateIncomplete(entry, lane, label) {
  if (!isObject(entry)) throw new ToolError(`${label} must be a JSON object`);
  requireText(entry.ruleId, `${label}.ruleId`);
  validateLocation(entry, lane, label);
  requireCount(entry.nodes, `${label}.nodes`);
}

export function validateVerdict(verdict, file) {
  if (!isObject(verdict)) throw new ToolError(`${file}: a verdict must be a JSON object`);
  if (verdict.schema !== VERDICT_SCHEMA) {
    throw new ToolError(`${file}: schema is ${JSON.stringify(verdict.schema)}, expected ${JSON.stringify(VERDICT_SCHEMA)}`);
  }
  if (!isObject(verdict.run) || typeof verdict.run.lane !== 'string') throw new ToolError(`${file}: run header with a lane is required`);
  const { lane } = verdict.run;
  if (!LANES.has(lane)) throw new ToolError(`${file}: run.lane is ${JSON.stringify(lane)}, expected one of ${[...LANES.keys()].join(', ')}`);
  validateRun(verdict.run, `${file}: run`);
  if (!Array.isArray(verdict.findings)) throw new ToolError(`${file}: findings must be an array`);
  for (const [name, { validate, onlyLane }] of Object.entries(SECTIONS)) {
    const entries = verdict[name];
    if (entries === undefined) continue;
    if (!Array.isArray(entries)) throw new ToolError(`${file}: ${name} must be an array`);
    entries.forEach((entry, index) => validate(entry, onlyLane ?? lane, `${file}: ${name}[${index}]`));
    if (onlyLane && onlyLane !== lane && entries.length > 0) throw new ToolError(`${file}: ${name} belongs to the ${onlyLane} lane, not ${lane}`);
  }
  return verdict;
}

export function loadVerdict(fileReader, file) {
  let text;
  try {
    text = fileReader.readText(file);
  } catch (err) {
    throw new ToolError(`cannot read verdict ${file}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ToolError(`${file} is not valid JSON: ${err.message}`);
  }
  return validateVerdict(parsed, file);
}
