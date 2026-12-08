/**
 * client-core must run unchanged under Vite (web) and NativeScript's webpack (mobile), so its
 * source may not touch DOM, Node, Bun or NativeScript APIs, nor Svelte runes. NativeScript's JS
 * engine also has no Unicode or locale tables: `Intl` is missing, `normalize` hands its input
 * back and `toLocaleString` formats nothing. This guards all of it.
 */

import { expect, test } from 'bun:test';
import { Glob } from 'bun';

const FORBIDDEN = [
  /\bwindow\b/, /\bdocument\b/, /\blocalStorage\b/, /\bsessionStorage\b/, /\bnavigator\b/, /\bXMLHttpRequest\b/,
  /\bprocess\./, /\bBun\b/, /\bBuffer\b/, /\brequire\(/, /from ['"]node:/, /from ['"]bun/, /@nativescript/,
  /(?<![.\w]|async )fetch\(/, /\bnew WebSocket\b/, /\bcrypto\.(randomUUID|getRandomValues|subtle)/, /\bTextEncoder\b/, /\bTextDecoder\b/,
  /\$(state|derived|effect|props)\(/,
  /\bIntl\./, /\.normalize\(/, /\.toLocale\w+\(/, /\\p\{/,
];

test('library source uses no platform APIs', async () => {
  const offenders: string[] = [];
  for await (const path of new Glob('**/*.ts').scan({ cwd: import.meta.dir })) {
    if (path.endsWith('.test.ts') || path.startsWith('testing/')) continue;
    const text = await Bun.file(`${import.meta.dir}/${path}`).text();
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .map((line) => line.replace(/\/\/.*$/, ''))
      .join('\n');
    for (const pattern of FORBIDDEN) if (pattern.test(code)) offenders.push(`${path}: ${pattern}`);
  }
  expect(offenders).toEqual([]);
});
