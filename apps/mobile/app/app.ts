/**
 * Entry point: installs the stylesheet built from the design tokens, the theme and app links, starts
 * the Dog Park client, then starts svelte-native with the root component.
 */

import { Application } from '@nativescript/core';
import { svelteNativeNoFrame } from '@nativescript-community/svelte-native';
import { buildStylesheet } from './theme/stylesheet.ts';
import { initTheme } from './theme/mode.ts';
import { installAppLinks } from './lib/native/app-links.ts';
import { setDateFormatter } from './lib/format.ts';
import { nativeDateFormatter } from './lib/native/dates.ts';
import { startClient } from './data/live/client.ts';
import Root from './Root.svelte';

// No Intl in this runtime: dates are formatted by the platform.
setDateFormatter(nativeDateFormatter);
Application.addCss(buildStylesheet());
initTheme();
installAppLinks();

// Errors thrown outside a call stack the runtime reports (microtasks, native callbacks) are otherwise
// silent. Message only: an error's text never contains tokens or message plaintext here.
const report = (kind: string) => (args: { error?: unknown }) => console.error(`${kind}: ${args.error instanceof Error ? `${args.error.message}\n${args.error.stack ?? ''}` : String(args.error)}`);
Application.on(Application.uncaughtErrorEvent, report('Uncaught error'));
Application.on(Application.discardedErrorEvent, report('Discarded error'));

// Restores the stored session and connects to SpacetimeDB; Root shows a spinner until it knows.
startClient();
svelteNativeNoFrame(Root, {});
