// Svelte compiler setup for svelte-native 5: Svelte's custom renderer API instead of the DOM.
const sveltePreprocess = require('svelte-preprocess');
const { svelteNativePreprocess } = require('@nativescript-community/svelte-native/preprocess');

module.exports = {
  compilerOptions: {
    css: 'external',
    runes: true,
    experimental: {
      customRenderer: '@nativescript-community/svelte-native/dom/renderer',
    },
    // svelte-check lowercases attribute names on elements it takes for HTML, which breaks every
    // camelCase NativeScript property (marginTop, textWrap). 'foreign' keeps their case. Only the
    // type checker sees it: Svelte 5's compiler rejects it, and webpack reads this file too.
    ...(process.env.DOGPARK_SVELTE_CHECK ? { namespace: 'foreign' } : {}),
  },
  // svelteNativePreprocess must come after the TypeScript preprocessor. verbatimModuleSyntax keeps
  // imports that only the markup uses.
  preprocess: [
    sveltePreprocess({ typescript: { compilerOptions: { verbatimModuleSyntax: true } } }),
    svelteNativePreprocess(),
  ],
};
