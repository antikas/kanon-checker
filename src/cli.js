import path from 'node:path';
import { loadRenderedConfig, loadStaticConfig } from './config.js';
import { EXIT_COMPLETED, EXIT_TOOL_ERROR, ToolError } from './exit-codes.js';
import { runRenderedLane } from './rendered/lane.js';
import { loadVerdict } from './report/load.js';
import { renderReport } from './report/render.js';
import { runStaticLane } from './static/lane.js';
import { exitCodeFor, serializeVerdict } from './verdict.js';

const USAGE = `usage: kanon static --config <file> [--gate] [--out <file>]
       kanon rendered --config <file> [--gate] [--out <file>]
       kanon report --verdict <file> [--verdict <file> ...] [--out <file>]

  --config <file>  kanon config (JSON) holding a "static" or "rendered" section
  --gate           exit 1 when blocking findings remain (default: report mode, exit 0)
  --out <file>     verdict path (default: .kanon/verdict-<lane>.json);
                   for report, the markdown path (default: .kanon/report.md)
  --verdict <file> a kanon.verdict.v1 file to render; repeat for several, in order

  KANON_BROWSER    chrome or chromium; overrides rendered.browser

exit codes: 0 run completed, 1 blocking findings in gate mode, 2 tool error`;

const LANES = ['static', 'rendered'];

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = { command, gate: false, verdicts: [] };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--gate') opts.gate = true;
    else if (arg === '--config' || arg === '--out' || arg === '--verdict') {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--')) throw new ToolError(`${arg} needs a value`);
      if (arg === '--verdict') opts.verdicts.push(value);
      else opts[arg.slice(2)] = value;
      i += 1;
    } else {
      throw new ToolError(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

async function runLane(lane, configPath, mode, deps) {
  if (lane === 'static') {
    const config = loadStaticConfig(deps.fileReader, configPath);
    return runStaticLane({ config, fileReader: deps.fileReader, clock: deps.clock, kanonVersion: deps.kanonVersion, engines: deps.engines, mode });
  }
  const config = loadRenderedConfig(deps.fileReader, configPath);
  return runRenderedLane({
    config,
    fileReader: deps.fileReader,
    clock: deps.clock,
    browserDriver: deps.browserDriver,
    accessibilityEngine: deps.accessibilityEngine,
    server: deps.server,
    env: deps.env ?? {},
    kanonVersion: deps.kanonVersion,
    engines: deps.engines,
    mode,
  });
}

function describe(verdict) {
  const { blocking, warning, allowed } = verdict.summary;
  const { counts, lane } = verdict.run;
  const scope = lane === 'static' ? `${counts.filesScanned} files` : `${counts.pagesVisited} pages x ${counts.widths} widths`;
  return `kanon ${lane}: ${scope}, ${blocking} blocking, ${warning} warning, ${allowed} allowed`;
}

function runReport(opts, deps) {
  if (opts.config !== undefined || opts.gate) throw new ToolError(`kanon report takes --verdict and --out only\n${USAGE}`);
  if (opts.verdicts.length === 0) throw new ToolError(`--verdict is required\n${USAGE}`);
  const verdicts = opts.verdicts.map((file) => loadVerdict(deps.fileReader, path.resolve(deps.cwd, file)));
  const text = renderReport(verdicts);
  const out = path.resolve(deps.cwd, opts.out ?? path.join('.kanon', 'report.md'));
  deps.writeText(out, text);
  deps.stdout(`kanon report: ${verdicts.length} verdicts -> ${out}`);
  return { exitCode: EXIT_COMPLETED, text };
}

// Composition root logic. deps: { fileReader, clock, writeText, cwd, kanonVersion, engines, stdout, stderr },
// plus for the rendered lane { browserDriver, accessibilityEngine, server, env }.
export async function main(argv, deps) {
  try {
    const opts = parseArgs(argv);
    if (opts.command === 'report') return runReport(opts, deps);
    if (!LANES.includes(opts.command)) throw new ToolError(USAGE);
    if (opts.verdicts.length > 0) throw new ToolError(`--verdict belongs to kanon report\n${USAGE}`);
    if (!opts.config) throw new ToolError(`--config is required\n${USAGE}`);
    const verdict = await runLane(opts.command, path.resolve(deps.cwd, opts.config), opts.gate ? 'gate' : 'report', deps);
    const text = serializeVerdict(verdict);
    const out = path.resolve(deps.cwd, opts.out ?? path.join('.kanon', `verdict-${opts.command}.json`));
    deps.writeText(out, text);
    deps.stdout(`${describe(verdict)} -> ${out}`);
    return { exitCode: exitCodeFor(verdict), verdict, text };
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    deps.stderr(`kanon: ${err.message}`);
    return { exitCode: EXIT_TOOL_ERROR };
  }
}
