/**
 * Writes the app's icon SVGs into static/ from the theme tokens, so the icons change with the palette.
 * Run with `bun scripts/icons.ts`. The PNGs are rendered from these with any headless browser and committed:
 * favicon-32 from favicon.svg; apple-touch-icon, icon-192, icon-512 and icon-maskable-512 from icon.svg.
 */
import { ACCENTS, DARK, LIGHT } from '@dogpark/shared/theme';

const light = { tile: LIGHT.primary, hill: LIGHT.primaryStrong, ball: ACCENTS.butter.light.fill, seam: ACCENTS.butter.light.ink };
const dark = { tile: DARK.primary, hill: DARK.primaryStrong, ball: ACCENTS.butter.dark.fill, seam: ACCENTS.butter.dark.ink };

// The favicon follows the system theme on its own.
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <style>
    .t{fill:${light.tile}} .h{fill:${light.hill}} .b{fill:${light.ball};stroke:${light.seam}} .s{stroke:${light.seam}}
    @media (prefers-color-scheme: dark){.t{fill:${dark.tile}} .h{fill:${dark.hill}} .b{fill:${dark.ball};stroke:${dark.seam}} .s{stroke:${dark.seam}}}
  </style>
  <rect width="48" height="48" rx="14" class="t"/>
  <path class="h" d="M4 36c6-8 13-11 20-11s14 3 20 11v4a8 8 0 0 1-8 8H12a8 8 0 0 1-8-8z"/>
  <circle class="b" cx="31" cy="17" r="6.5" stroke-width="1.5"/>
  <path class="s" d="M25.6 14.2c2.2 1.1 3.6 3.3 3.6 5.9M36.4 19.8c-2.2-1.1-3.6-3.3-3.6-5.9" fill="none" stroke-width="1.5" stroke-linecap="round"/>
</svg>
`;

// Square and full-bleed, with the hill running off the edges: platforms apply their own corner mask,
// and the ball sits inside the central 80% that maskable icons keep, so one drawing serves both purposes.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">
  <rect width="48" height="48" fill="${light.tile}"/>
  <path d="M0 35c7-8.5 15-12 24-12s17 3.5 24 12v13H0z" fill="${light.hill}"/>
  <circle cx="31" cy="17" r="6.5" fill="${light.ball}" stroke="${light.seam}" stroke-width="1.5"/>
  <path d="M25.6 14.2c2.2 1.1 3.6 3.3 3.6 5.9M36.4 19.8c-2.2-1.1-3.6-3.3-3.6-5.9" fill="none" stroke="${light.seam}" stroke-width="1.5" stroke-linecap="round"/>
</svg>
`;

await Bun.write(new URL('../static/favicon.svg', import.meta.url), favicon);
await Bun.write(new URL('../static/icon.svg', import.meta.url), icon);
console.log('Wrote static/favicon.svg, icon.svg');
