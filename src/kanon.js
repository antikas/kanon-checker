#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createAxeEngine } from './adapters/accessibility-engine.js';
import { createPlaywrightBrowserDriver } from './adapters/browser-driver.js';
import { createFixedClock, createSystemClock } from './adapters/clock.js';
import { createNodeFileReader } from './adapters/file-reader.js';
import { createHttpStaticServer } from './adapters/static-server.js';
import { main } from './cli.js';
import { EXIT_TOOL_ERROR } from './exit-codes.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

let exitCode;
try {
  const result = await main(process.argv.slice(2), {
    fileReader: createNodeFileReader(),
    clock: process.env.KANON_FIXED_CLOCK ? createFixedClock(process.env.KANON_FIXED_CLOCK) : createSystemClock(),
    writeText(file, text) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    },
    browserDriver: createPlaywrightBrowserDriver(),
    accessibilityEngine: createAxeEngine(),
    server: createHttpStaticServer(),
    env: { KANON_BROWSER: process.env.KANON_BROWSER },
    cwd: process.cwd(),
    kanonVersion: pkg.version,
    engines: { node: process.versions.node },
    stdout: (line) => console.log(line),
    stderr: (line) => console.error(line),
  });
  exitCode = result.exitCode;
} catch (err) {
  console.error(`kanon: internal error: ${err.stack ?? err}`);
  exitCode = EXIT_TOOL_ERROR;
}
process.exitCode = exitCode;
