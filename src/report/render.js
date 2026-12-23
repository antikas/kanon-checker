import { SEVERITIES } from '../verdict.js';

// Pure: parsed kanon.verdict.v1 objects in, markdown string out. Counts come from the findings
// arrays, never from verdict.summary, so the tables cannot drift from the JSON.

const MARKDOWN_SPECIALS = /[\\|`*_[\]<>&]/g;
const ENTITIES = { '<': '&lt;', '>': '&gt;', '&': '&amp;' };

export function escapeCell(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return String(text)
    .replace(MARKDOWN_SPECIALS, (ch) => ENTITIES[ch] ?? `\\${ch}`)
    .replace(/\r\n|\r|\n/g, '<br>');
}

function row(cells) {
  return `| ${cells.map(escapeCell).join(' | ')} |`;
}

function table(header, rows, align) {
  return [row(header), `|${(align ?? header.map(() => '---')).join('|')}|`, ...rows.map(row)];
}

function compareText(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function locationOf(item) {
  if (item.file !== undefined) return item.line === undefined ? item.file : `${item.file}:${item.line}`;
  return `${item.page} @ ${item.width}px`;
}

// A distinct location for the count table is a file, or a page and width.
export function countedLocationOf(item) {
  return item.file !== undefined ? `file ${item.file}` : `page ${item.page} @ ${item.width}`;
}

export function countRows(findings) {
  const groups = new Map();
  for (const finding of findings) {
    const key = `${finding.ruleId}\u0000${finding.severity}`;
    if (!groups.has(key)) groups.set(key, { ruleId: finding.ruleId, severity: finding.severity, findings: 0, locations: new Set() });
    const group = groups.get(key);
    group.findings += 1;
    group.locations.add(countedLocationOf(finding));
  }
  return [...groups.values()]
    .sort((a, b) => compareText(a.ruleId, b.ruleId) || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
    .map(({ ruleId, severity, findings: n, locations }) => ({ ruleId, severity, findings: n, locations: locations.size }));
}

function summaryOf(findings, allowed) {
  return {
    blocking: findings.filter((f) => f.severity === 'blocking').length,
    warning: findings.filter((f) => f.severity === 'warning').length,
    allowed: allowed.length,
  };
}

function summaryLine({ blocking, warning, allowed }) {
  return `Summary: ${blocking} blocking, ${warning} warning, ${allowed} allowed.`;
}

function countTable(findings) {
  const rows = countRows(findings).map((r) => [r.ruleId, r.severity, String(r.findings), String(r.locations)]);
  const locations = new Set(findings.map(countedLocationOf)).size;
  rows.push(['Total', 'all', String(findings.length), String(locations)]);
  return table(['Rule', 'Severity', 'Findings', 'Locations'], rows, ['---', '---', '---:', '---:']);
}

function formatEngines(engines) {
  const entries = Object.entries(engines ?? {});
  return entries.length === 0 ? 'none' : entries.map(([name, version]) => `${name} ${version}`).join(', ');
}

function formatCounts(counts) {
  return Object.entries(counts ?? {}).map(([name, value]) => `${name} ${value}`).join(', ');
}

function renderVerdict(verdict, index) {
  const { run } = verdict;
  const findings = verdict.findings;
  const allowed = verdict.allowed ?? [];
  const lines = [`## Verdict ${index + 1}: ${run.lane}`, ''];
  lines.push(...table(['Field', 'Value'], [
    ['Lane', run.lane],
    ['Mode', run.mode],
    ['kanon version', run.kanonVersion],
    ['Engines', formatEngines(run.engines)],
    ['Base commit', run.baseCommit ?? 'none'],
    ['Generated', run.generatedAt],
    ['Counts', formatCounts(run.counts)],
  ]));
  lines.push('', summaryLine(summaryOf(findings, allowed)), '', '### Counts', '', ...countTable(findings));

  const ruleIds = [...new Set(findings.map((f) => f.ruleId))].sort(compareText);
  for (const ruleId of ruleIds) {
    const rows = findings
      .filter((f) => f.ruleId === ruleId)
      .map((f) => [locationOf(f), f.measured, f.expected, f.fixClass]);
    lines.push('', `### Findings: ${escapeCell(ruleId)}`, '', ...table(['Location', 'Measured', 'Expected', 'Fix class'], rows));
  }

  if (allowed.length > 0) {
    const rows = allowed.map((f) => [locationOf(f), f.ruleId, f.measured, f.reason]);
    lines.push('', '### Allowed', '', ...table(['Location', 'Rule', 'Measured', 'Reason'], rows));
  }
  const unused = verdict.unusedAllowEntries ?? [];
  if (unused.length > 0) {
    const rows = unused.map((e) => [e.rule, locationOf(e)]);
    lines.push('', '### Unused allow-list entries', '', ...table(['Rule', 'Location'], rows));
  }
  const incomplete = verdict.incomplete ?? [];
  if (incomplete.length > 0) {
    const rows = incomplete.map((e) => [e.ruleId, locationOf(e), String(e.nodes)]);
    lines.push('', '### axe incomplete (not counted)', '', ...table(['Rule', 'Location', 'Nodes'], rows));
  }
  return lines;
}

export function renderReport(verdicts) {
  const lines = ['# kanon report', ''];
  lines.push(`Verdicts: ${verdicts.length}.`);
  verdicts.forEach((verdict, index) => lines.push('', ...renderVerdict(verdict, index)));
  const allFindings = verdicts.flatMap((v) => v.findings);
  const allAllowed = verdicts.flatMap((v) => v.allowed ?? []);
  lines.push('', '## Totals', '', summaryLine(summaryOf(allFindings, allAllowed)), '', ...countTable(allFindings));
  return `${lines.join('\n')}\n`;
}
