// A consistent copy of a data directory of SQLite databases and plain files, made while the
// server runs. Each *.sqlite is copied with `VACUUM INTO` (a live copy of a WAL-mode database file
// can be torn; this cannot); every other file is copied as is. The result is one .tar.gz.
//
//   node backup.mjs <data dir> <output .tar.gz> [--exclude <relative path or *.ext>]...
//
// Used by both dogpark-groups and dogpark-pds (the same file is in infra/groups and infra/pds,
// since each image builds from its own directory). infra/README.md, "Backups", says what each
// app excludes and why. Uses node:sqlite, which Node 24 (in both images) ships.

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

const [dataDir, output, ...rest] = process.argv.slice(2);
if (!dataDir || !output) {
  console.error('usage: node backup.mjs <data dir> <output .tar.gz> [--exclude <path or *.ext>]...');
  process.exit(2);
}
const excludes = [];
for (let i = 0; i < rest.length; i++) if (rest[i] === '--exclude' && rest[i + 1]) excludes.push(rest[++i]);

const excluded = (rel) =>
  excludes.some((pattern) => (pattern.startsWith('*.') ? rel.endsWith(pattern.slice(1)) : rel === pattern || rel.startsWith(`${pattern}/`)));

const staging = mkdtempSync(join(dirname(output), '.backup-'));
let databases = 0;
let files = 0;

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(dataDir, path);
    if (excluded(rel) || path === staging || path === output) continue;
    if (entry.isDirectory()) {
      walk(path);
      continue;
    }
    if (!entry.isFile()) continue;
    // The WAL and shared-memory files are folded into the VACUUM INTO copy.
    if (rel.endsWith('.sqlite-wal') || rel.endsWith('.sqlite-shm') || rel.endsWith('.sqlite-journal')) continue;
    const target = join(staging, rel);
    mkdirSync(dirname(target), { recursive: true });
    if (rel.endsWith('.sqlite')) {
      const db = new DatabaseSync(path, { readOnly: true });
      db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
      db.close();
      databases++;
    } else {
      copyFileSync(path, target);
      files++;
    }
  }
}

try {
  walk(dataDir);
  execFileSync('tar', ['-czf', output, '-C', staging, '.']);
  console.log(JSON.stringify({ output, databases, files, bytes: statSync(output).size }));
} finally {
  rmSync(staging, { recursive: true, force: true });
}
