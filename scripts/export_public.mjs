#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

function fail(message) { throw new Error(message); }
const strictText = (bytes, label) => {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return fail(`${label} is not valid UTF-8`); }
};
// HFS+ ignores these code points and Windows drops trailing dots and spaces, so such names can still open .git.
const visible = (part) => part.replace(/\p{Default_Ignorable_Code_Point}/gu, '');
const isGitMetadata = (part) => visible(part).replace(/[. ]+$/, '').toLowerCase() === '.git';
// Uppercasing first applies full folding, such as sharp s to ss, as case-insensitive filesystems do.
const alias = (p) => visible(p).normalize('NFD').toUpperCase().toLowerCase().normalize('NFC');
const deviceName = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;
// Windows also opens a long name through its generated 8.3 name, for example GIT~1 for .git.
const shortName = /^[^.~]{1,6}~\d{1,6}(?:\.[^.]{0,3})?$/;
function unsafeReason(p) {
  if (typeof p !== 'string' || !p) return 'not a non-empty string';
  if (!p.isWellFormed()) return 'lone surrogate';
  if (/\p{Cc}/u.test(p)) return 'control character';
  if (/[\\<>:"|?*]/.test(p)) return 'nonportable character';
  for (const part of p.split('/')) {
    if (['', '.', '..'].includes(visible(part))) return 'absolute, empty or relative segment';
    if (isGitMetadata(part)) return 'Git metadata';
    if (/[. ]$/.test(part)) return 'trailing dot or space';
    if (deviceName.test(part)) return 'reserved device name';
    if (shortName.test(part)) return 'short-name alias';
  }
  return null;
}
function safe(p) {
  const reason = unsafeReason(p);
  if (reason) fail(`unsafe path (${reason}): ${JSON.stringify(p)}`);
  return p;
}
const identity = (p) => { const { dev, ino } = fs.statSync(p, { bigint: true }); return `${dev}:${ino}`; };
function main(args) {
  if (args.length !== 8) fail('usage: node scripts/export_public.mjs --repo <repository> --revision <full commit id> --manifest <tree path> --destination <new directory>');
  const opts = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--repo', '--revision', '--manifest', '--destination'].includes(args[i]) || opts[args[i]]) fail('invalid arguments');
    opts[args[i]] = args[i + 1];
  }
  if (Object.keys(opts).length !== 4 || !/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(opts['--revision'])) fail('a full commit id is required');
  const repo = path.resolve(opts['--repo']);
  const rev = opts['--revision'];
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  env.GIT_CONFIG_NOSYSTEM = '1'; env.GIT_CONFIG_GLOBAL = path.devNull;
  const git = (...argv) => execFileSync('git', ['--no-replace-objects', '-C', repo, ...argv], { env, maxBuffer: 64 * 1024 * 1024 });
  const gitPath = (...argv) => path.resolve(strictText(git('rev-parse', '--path-format=absolute', ...argv), 'Git path').replace(/\n$/, ''));
  const top = gitPath('--show-toplevel');
  if (identity(top) !== identity(repo)) fail(`--repo is not the Git root: ${repo} is inside ${top}`);
  const protectedRoots = new Map([top, gitPath('--git-dir'), gitPath('--git-common-dir')].map((p) => [identity(p), p]));
  const commit = git('rev-parse', '--verify', `${rev}^{commit}`).toString().trim();
  if (commit !== rev) fail('revision must name a commit');
  const tree = new Map();
  const treeText = strictText(git('ls-tree', '-r', '-z', '--full-tree', rev), 'tree listing');
  for (const entry of treeText.split('\0').filter(Boolean)) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (!match) fail('invalid tree entry');
    if (tree.has(match[4])) fail(`duplicate tree path: ${match[4]}`);
    tree.set(match[4], { mode: match[1], type: match[2], oid: match[3] });
  }
  const blob = (name) => {
    const item = tree.get(safe(name));
    if (!item || item.type !== 'blob' || !['100644', '100755'].includes(item.mode)) fail(`missing or non-regular input: ${name}`);
    return { data: git('cat-file', 'blob', item.oid), mode: item.mode };
  };
  const manifest = JSON.parse(strictText(blob(opts['--manifest']).data, 'manifest'));
  if (!manifest || !Array.isArray(manifest.files) || !manifest.files.length) fail('empty manifest');
  const entries = []; const names = new Set(['manifest.sha256']); const directories = new Map();
  for (const item of manifest.files) {
    const source = safe(item.source); const destination = safe(item.destination);
    const parts = destination.split('/');
    for (let i = 1; i < parts.length; i++) {
      const directory = parts.slice(0, i).join('/');
      const folded = alias(directory);
      if (directories.has(folded) && directories.get(folded) !== directory) fail(`destination collision: ${destination}`);
      directories.set(folded, directory);
    }
    const key = alias(destination);
    if ([...names].some((name) => name === key || name.startsWith(`${key}/`) || key.startsWith(`${name}/`))) fail(`destination collision: ${destination}`);
    names.add(key);
    entries.push({ destination, ...blob(source) });
  }
  entries.sort((a, b) => a.destination < b.destination ? -1 : a.destination > b.destination ? 1 : 0);
  const dest = path.resolve(opts['--destination']);
  if (dest.split(path.sep).some(isGitMetadata)) fail(`destination inside Git metadata: ${dest}`);
  let parent = path.dirname(dest);
  while (true) {
    if (fs.lstatSync(parent).isSymbolicLink()) fail(`linked destination parent: ${parent}`);
    const owner = protectedRoots.get(identity(parent));
    if (owner) fail(`destination inside source repository: ${owner}`);
    const next = path.dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  fs.mkdirSync(dest);
  try {
    for (const entry of entries) {
      const target = path.join(dest, ...entry.destination.split('/'));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, entry.data, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
    }
    const sums = entries.map(({ destination, data }) => `${createHash('sha256').update(data).digest('hex')}  ${destination}\n`).join('');
    fs.writeFileSync(path.join(dest, 'MANIFEST.sha256'), sums, { flag: 'wx' });
  } catch (error) { fs.rmSync(dest, { recursive: true, force: true }); throw error; }
  console.log(`Exported ${rev} to ${dest}`);
}
try { main(process.argv.slice(2)); } catch (error) { console.error(`export failed: ${error.message}`); process.exitCode = 2; }
