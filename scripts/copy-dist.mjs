// Copies frontend assets (index.html, css/, js/) into dist/ for tauri build.
// Mirrors Iwrite's copy-dist pattern. Run via `node scripts/copy-dist.mjs`.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const dist = join(root, 'dist');

if (existsSync(dist)) rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// copy top-level frontend entries, excluding large archive files (*.7z / *.zip)
const entries = ['index.html', 'css', 'js', 'lib'];
const SKIP = /\.(7z|zip)$/i;
function copyFiltered(src, dst) {
  if (statSync(src).isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) {
      if (SKIP.test(name)) continue;
      copyFiltered(join(src, name), join(dst, name));
    }
  } else {
    cpSync(src, dst);
  }
}
for (const e of entries) {
  const src = join(root, e);
  if (existsSync(src)) copyFiltered(src, join(dist, e));
}

console.log('[copy-dist] copied', entries.join(', '), '->', dist);
const all = readdirSync(dist);
console.log('[copy-dist] dist contents:', all.join(', '));
