import { resolveBrowser } from '../config.js';
import { ToolError } from '../exit-codes.js';
import { readBaseCommit } from '../git.js';
import { buildVerdict, compareFindings } from '../verdict.js';
import { checkFreshness, checkPageSet, discoverPages } from './pages.js';
import { probeFindings } from './probes.js';
import { axeFindings, axeRunOptions, consoleFindings, networkFindings } from './rules.js';
import { parseTokenDeclarations, substituteTokenReferences } from './tokens.js';

export const VIEWPORT_HEIGHT = 900;

function readTokens(fileReader, stylesheets) {
  const declarations = [];
  for (const file of stylesheets) {
    let text;
    try {
      text = fileReader.readText(file);
    } catch (err) {
      throw new ToolError(`cannot read token stylesheet ${file}: ${err.message}`);
    }
    declarations.push(...parseTokenDeclarations(text));
  }
  if (stylesheets.length > 0 && declarations.length === 0) throw new ToolError(`rendered.tokenStylesheets declare no custom properties`);
  return substituteTokenReferences(declarations);
}

function pageUrl(baseUrl, page) {
  return new URL(page.split('/').map(encodeURIComponent).join('/'), baseUrl).href;
}

// deps: { fileReader, clock, browserDriver, accessibilityEngine, server, env, kanonVersion, engines, mode }.
export async function runRenderedLane({ config, fileReader, clock, browserDriver, accessibilityEngine, server, env, kanonVersion, engines, mode }) {
  const { buildDir, expectedPages, widths, colorScheme } = config;
  const browserName = resolveBrowser(config.browser, env.KANON_BROWSER);
  if (fileReader.stat(buildDir) !== 'dir') throw new ToolError(`rendered.buildDir is not a directory: ${buildDir}`);
  const pages = discoverPages(fileReader, buildDir);
  if (pages.length === 0) throw new ToolError(`no .html pages under ${buildDir}`);
  checkPageSet(pages, expectedPages);
  checkFreshness(fileReader, config);
  const tokens = readTokens(fileReader, config.tokenStylesheets);
  const probeOptions = { targetMin: config.targetMin, headlineMaxLines: config.headlineMaxLines };

  const axeOptions = axeRunOptions(accessibilityEngine.ruleCatalogue());
  const findings = [];
  const incomplete = [];
  let browserVersion;
  const site = await server.start(buildDir);
  try {
    let session;
    try {
      session = await browserDriver.launch(browserName);
    } catch (err) {
      throw new ToolError(`browser ${browserName} failed to launch: ${String(err.message).split('\n')[0]}`);
    }
    try {
      browserVersion = session.version;
      for (const width of widths) {
        for (const page of pages) {
          let visit;
          try {
            visit = await session.open(pageUrl(site.baseUrl, page), { width, height: VIEWPORT_HEIGHT, colorScheme });
          } catch (err) {
            throw new ToolError(`cannot open ${page} at ${width}px: ${err.message}`);
          }
          try {
            const axe = axeFindings(page, width, await accessibilityEngine.analyze(visit.page, axeOptions));
            findings.push(...axe.findings);
            incomplete.push(...axe.incomplete);
            findings.push(...consoleFindings(page, width, visit.consoleErrors, site.baseUrl));
            findings.push(...networkFindings(page, width, visit.requests, site.baseUrl));
            findings.push(...probeFindings(page, width, await visit.measure({ tokens }), probeOptions));
          } finally {
            await visit.close();
          }
        }
      }
    } finally {
      await session.close();
    }
  } finally {
    await site.close();
  }

  incomplete.sort(compareFindings);
  return buildVerdict({
    run: {
      lane: 'rendered',
      mode,
      kanonVersion,
      engines: {
        ...engines,
        [accessibilityEngine.name]: accessibilityEngine.version,
        ...browserDriver.engines,
        browser: `${browserName} ${browserVersion}`,
      },
      baseCommit: readBaseCommit(fileReader, buildDir),
      generatedAt: clock.now(),
      counts: { filesScanned: 0, pagesVisited: pages.length, widths: widths.length, pageLoads: pages.length * widths.length },
    },
    findings,
    extra: { pages, widths, colorScheme, axeOptions, targetMin: config.targetMin, headlineMaxLines: config.headlineMaxLines, incomplete },
  });
}
