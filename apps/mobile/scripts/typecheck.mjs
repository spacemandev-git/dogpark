// Type checks the app with svelte-check in two passes, because one pass cannot do both jobs:
//
// 1. TypeScript. svelte-check lowercases attribute names on elements it takes for HTML, so every
//    camelCase NativeScript property (marginTop, textWrap) would be reported as unknown. The
//    'foreign' namespace keeps their case (svelte.config.js sets it when DOGPARK_SVELTE_CHECK is
//    set), but Svelte 5's compiler rejects that option, so this pass drops that one error.
// 2. The Svelte compiler's own errors and warnings, with the real configuration. This pass ignores
//    TypeScript diagnostics, which the first pass already covered correctly.
//
// Exits non-zero if either pass finds an error (or, with --warnings, a warning).

import { spawnSync } from 'node:child_process';

const failOnWarnings = process.argv.includes('--warnings');

function run(env, keep) {
  const result = spawnSync('npx', ['svelte-check', '--tsconfig', './tsconfig.json', '--output', 'machine-verbose'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  const found = [];
  for (const line of `${result.stdout}\n${result.stderr}`.split('\n')) {
    const json = line.slice(line.indexOf(' ') + 1);
    if (!json.startsWith('{')) continue;
    const d = JSON.parse(json);
    if (keep(d)) found.push(d);
  }
  return found;
}

const isNamespaceOption = (d) => d.source === 'svelte' && /namespace should be one of/.test(d.message);

const typePass = run({ DOGPARK_SVELTE_CHECK: '1' }, (d) => d.source !== 'svelte' || !isNamespaceOption(d));
const compilerPass = run({ DOGPARK_SVELTE_CHECK: '' }, (d) => d.source === 'svelte');

const all = [...typePass.filter((d) => d.source !== 'svelte'), ...compilerPass];
let errors = 0;
let warnings = 0;
for (const d of all) {
  if (d.type === 'ERROR') errors++;
  else warnings++;
  const where = `${d.filename}:${d.start.line + 1}:${d.start.character + 1}`;
  console.log(`${d.type === 'ERROR' ? 'error' : 'warning'} ${where} ${d.message}${d.code ? ` (${d.code})` : ''}`);
}
console.log(`svelte-check: ${errors} errors, ${warnings} warnings`);
process.exit(errors > 0 || (failOnWarnings && warnings > 0) ? 1 : 0);
