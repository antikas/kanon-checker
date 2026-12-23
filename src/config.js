import path from 'node:path';
import { ToolError } from './exit-codes.js';
import { DEFAULT_HEADLINE_MAX_LINES, DEFAULT_TARGET_MIN } from './rendered/probes.js';
import { RULE_IDS } from './static/rules.js';

function readJson(fileReader, file, what) {
  let text;
  try {
    text = fileReader.readText(file);
  } catch (err) {
    throw new ToolError(`cannot read ${what} ${file}: ${err.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new ToolError(`${what} ${file} is not valid JSON: ${err.message}`);
  }
}

function stringList(value, name, { required }) {
  if (value === undefined && !required) return [];
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string' || v.trim() === '') || (required && value.length === 0)) {
    throw new ToolError(`${name} must be ${required ? 'a non-empty' : 'an'} array of strings`);
  }
  return value.map((v) => v.replace(/\\/g, '/').replace(/^\.\//, ''));
}

function loadAllowList(fileReader, file) {
  const doc = readJson(fileReader, file, 'allow-list');
  const entries = Array.isArray(doc) ? doc : doc?.entries;
  if (!Array.isArray(entries)) throw new ToolError(`allow-list ${file} must hold an "entries" array`);
  return entries.map((entry, index) => {
    const where = `allow-list entry ${index}`;
    if (!entry || typeof entry !== 'object') throw new ToolError(`${where} must be an object`);
    if (!RULE_IDS.includes(entry.rule)) throw new ToolError(`${where}: rule must be one of ${RULE_IDS.join(', ')}`);
    if (typeof entry.file !== 'string' || entry.file === '') throw new ToolError(`${where}: file is required`);
    if (!Number.isInteger(entry.line) || entry.line < 1) throw new ToolError(`${where}: line must be a positive integer`);
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') throw new ToolError(`${where}: reason is required`);
    return { rule: entry.rule, file: entry.file.replace(/\\/g, '/').replace(/^\.\//, ''), line: entry.line, reason: entry.reason };
  });
}

// Paths inside the config are relative to the config file's directory; globs are relative to static.root.
export function loadStaticConfig(fileReader, configPath) {
  const doc = readJson(fileReader, configPath, 'config');
  const configDir = path.dirname(configPath);
  const section = doc?.static;
  if (!section || typeof section !== 'object') throw new ToolError(`config ${configPath} has no "static" section`);
  if (section.root !== undefined && (typeof section.root !== 'string' || section.root === '')) {
    throw new ToolError('static.root must be a non-empty string');
  }
  const root = path.resolve(configDir, ...(section.root ?? '.').split(/[\\/]/));
  const sourceGlobs = stringList(section.sourceGlobs, 'static.sourceGlobs', { required: true });
  const tokenStylesheets = stringList(section.tokenStylesheets, 'static.tokenStylesheets', { required: false });
  let allowList = [];
  if (section.allowList !== undefined) {
    if (typeof section.allowList !== 'string' || section.allowList === '') throw new ToolError('static.allowList must be a path');
    allowList = loadAllowList(fileReader, path.resolve(configDir, ...section.allowList.split(/[\\/]/)));
  }
  return { root, sourceGlobs, tokenStylesheets, allowList };
}

export const BROWSERS = Object.freeze(['chrome', 'chromium']);
export const COLOR_SCHEMES = Object.freeze(['light', 'dark']);
const DEFAULT_WIDTHS = Object.freeze([390, 1440]);

function relativePath(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new ToolError(`${name} must be a non-empty path`);
  return value;
}

function resolveUnder(base, value) {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(base, ...value.split(/[\\/]/));
}

// rendered.browser and KANON_BROWSER are validated where they meet (resolveBrowser), so the
// environment can override a config value without the config having to be valid first.
export function loadRenderedConfig(fileReader, configPath) {
  const doc = readJson(fileReader, configPath, 'config');
  const configDir = path.dirname(configPath);
  const section = doc?.rendered;
  if (!section || typeof section !== 'object') throw new ToolError(`config ${configPath} has no "rendered" section`);
  const buildDir = resolveUnder(configDir, relativePath(section.buildDir, 'rendered.buildDir'));
  const expectedPages = stringList(section.expectedPages, 'rendered.expectedPages', { required: true });
  if (new Set(expectedPages).size !== expectedPages.length) throw new ToolError('rendered.expectedPages lists a page twice');
  let widths = [...DEFAULT_WIDTHS];
  if (section.widths !== undefined) {
    if (!Array.isArray(section.widths) || section.widths.length === 0
      || section.widths.some((w) => !Number.isInteger(w) || w < 1)) {
      throw new ToolError('rendered.widths must be a non-empty array of positive integers');
    }
    widths = [...new Set(section.widths)];
  }
  const colorScheme = section.colorScheme ?? 'light';
  if (!COLOR_SCHEMES.includes(colorScheme)) throw new ToolError(`rendered.colorScheme must be one of ${COLOR_SCHEMES.join(', ')}`);
  if (section.browser !== undefined && typeof section.browser !== 'string') throw new ToolError('rendered.browser must be a string');
  const sourceGlobs = stringList(section.sourceGlobs, 'rendered.sourceGlobs', { required: false });
  const sourceRoot = resolveUnder(configDir, section.sourceRoot === undefined ? '.' : relativePath(section.sourceRoot, 'rendered.sourceRoot'));
  const tokenStylesheets = stringList(section.tokenStylesheets, 'rendered.tokenStylesheets', { required: false })
    .map((rel) => resolveUnder(sourceRoot, rel));
  const targetMin = section.targetMin ?? DEFAULT_TARGET_MIN;
  if (typeof targetMin !== 'number' || !Number.isFinite(targetMin) || targetMin <= 0) throw new ToolError('rendered.targetMin must be a positive number of CSS pixels');
  const headlineMaxLines = section.headlineMaxLines ?? DEFAULT_HEADLINE_MAX_LINES;
  if (!Number.isInteger(headlineMaxLines) || headlineMaxLines < 1) throw new ToolError('rendered.headlineMaxLines must be a positive integer');
  return {
    buildDir, expectedPages, widths, colorScheme, browser: section.browser, sourceGlobs, sourceRoot, tokenStylesheets, targetMin, headlineMaxLines,
  };
}

// KANON_BROWSER overrides rendered.browser; the default is the installed Chrome channel.
export function resolveBrowser(configured, envValue) {
  const fromEnv = envValue !== undefined && envValue !== '';
  const value = fromEnv ? envValue : (configured ?? 'chrome');
  if (!BROWSERS.includes(value)) {
    const source = fromEnv ? 'KANON_BROWSER' : 'rendered.browser';
    throw new ToolError(`${source} must be one of ${BROWSERS.join(', ')}, got ${JSON.stringify(value)}`);
  }
  return value;
}
