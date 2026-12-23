import fs from 'node:fs';
import path from 'node:path';
import { ToolError } from '../exit-codes.js';

// File-reader port: readText(absPath), stat(absPath) -> 'file' | 'dir' | null,
// listFiles(absDir) -> sorted absolute paths of every file below absDir
// (ToolError when any directory cannot be listed), mtimeMs(absPath) -> number.
const SKIPPED_DIRS = new Set(['node_modules', '.git']);

export function createNodeFileReader() {
  return {
    readText(file) {
      return fs.readFileSync(file, 'utf8');
    },
    stat(target) {
      try {
        const s = fs.statSync(target);
        if (s.isFile()) return 'file';
        if (s.isDirectory()) return 'dir';
        return null;
      } catch {
        return null;
      }
    },
    mtimeMs(file) {
      return fs.statSync(file).mtimeMs;
    },
    listFiles(dir) {
      const out = [];
      const walk = (current) => {
        let entries;
        try {
          entries = fs.readdirSync(current, { withFileTypes: true });
        } catch (err) {
          throw new ToolError(`cannot list directory ${current}: ${err.message}`);
        }
        for (const entry of entries) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (!SKIPPED_DIRS.has(entry.name)) walk(full);
          } else if (entry.isFile()) {
            out.push(full);
          }
        }
      };
      walk(dir);
      return out.sort();
    },
  };
}

// files: { 'relative/posix/path': 'content' } rooted at root; mtimes: { 'relative/posix/path': ms }, default 0.
export function createMockFileReader(root, files, mtimes = {}) {
  const table = new Map();
  for (const [rel, content] of Object.entries(files)) table.set(path.resolve(root, ...rel.split('/')), content);
  const isUnder = (file, dir) => {
    const rel = path.relative(dir, file);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };
  return {
    readText(file) {
      const key = path.resolve(file);
      if (!table.has(key)) {
        const err = new Error(`ENOENT: no such file, open '${file}'`);
        err.code = 'ENOENT';
        throw err;
      }
      return table.get(key);
    },
    stat(target) {
      const key = path.resolve(target);
      if (table.has(key)) return 'file';
      for (const file of table.keys()) if (isUnder(file, key)) return 'dir';
      return null;
    },
    mtimeMs(file) {
      const key = path.resolve(file);
      if (!table.has(key)) throw new Error(`ENOENT: no such file, stat '${file}'`);
      const rel = path.relative(path.resolve(root), key).split(path.sep).join('/');
      return mtimes[rel] ?? 0;
    },
    listFiles(dir) {
      const base = path.resolve(dir);
      return [...table.keys()]
        .filter((file) => isUnder(file, base))
        .filter((file) => !path.relative(base, file).split(path.sep).some((part) => SKIPPED_DIRS.has(part)))
        .sort();
    },
  };
}
