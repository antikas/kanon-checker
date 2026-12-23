import path from 'node:path';

function readTrimmed(fileReader, file) {
  return fileReader.stat(file) === 'file' ? fileReader.readText(file).trim() : null;
}

function resolveRef(fileReader, gitDir, commonDir, ref) {
  for (const dir of [gitDir, commonDir]) {
    const sha = readTrimmed(fileReader, path.join(dir, ...ref.split('/')));
    if (sha) return sha;
  }
  const packed = readTrimmed(fileReader, path.join(commonDir, 'packed-refs'));
  if (packed) {
    for (const line of packed.split(/\r?\n/)) {
      const [sha, name] = line.split(' ');
      if (name === ref) return sha;
    }
  }
  return null;
}

// Reads the commit checked out at or above `start` through the file-reader port; null when not in a git repository.
export function readBaseCommit(fileReader, start) {
  let dir = path.resolve(start);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    const kind = fileReader.stat(dotGit);
    if (kind) {
      let gitDir = dotGit;
      if (kind === 'file') {
        const pointer = fileReader.readText(dotGit).trim();
        if (!pointer.startsWith('gitdir:')) return null;
        gitDir = path.resolve(dir, pointer.slice('gitdir:'.length).trim());
      }
      const commonPointer = readTrimmed(fileReader, path.join(gitDir, 'commondir'));
      const commonDir = commonPointer ? path.resolve(gitDir, commonPointer) : gitDir;
      const head = readTrimmed(fileReader, path.join(gitDir, 'HEAD'));
      if (!head) return null;
      if (head.startsWith('ref:')) return resolveRef(fileReader, gitDir, commonDir, head.slice(4).trim());
      return /^[0-9a-f]{40,64}$/.test(head) ? head : null;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
