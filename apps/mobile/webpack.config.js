// Webpack config for the Dog Park mobile app. @nativescript/webpack 5.0.x predates Svelte 5, so this
// undoes its Svelte 4 assumptions (see the svelte-native 5 README) and teaches it to compile the
// monorepo's workspace packages, which ship TypeScript source and are not installed in node_modules.
//
// The API the app talks to is fixed at build time as `__API_URL__`: `--env.apiUrl=<origin>` if
// given, else http://localhost:8787 for debug builds (reached through `adb reverse`) and
// https://dogpark.space for release builds.
const path = require('path');
const webpack = require('@nativescript/webpack');

const ownModules = path.resolve(__dirname, 'node_modules');

const packages = path.resolve(__dirname, '../../packages');

/** Workspace packages by import name. Each exports `.ts` source (see its package.json `exports`). */
const workspaceAliases = {
  '@dogpark/shared/theme$': path.join(packages, 'shared/src/theme.ts'),
  '@dogpark/shared$': path.join(packages, 'shared/src/index.ts'),
  '@dogpark/stdb$': path.join(packages, 'stdb/src/index.ts'),
  '@dogpark/crypto$': path.join(packages, 'crypto/src/index.ts'),
  '@dogpark/client-core$': path.join(packages, 'client-core/src/index.ts'),
};

module.exports = (env) => {
  webpack.init(env);
  const release = !!(env.production || env.release);
  const apiUrl = String(env.apiUrl || (release ? 'https://dogpark.space' : 'http://localhost:8787')).replace(/\/+$/, '');
  if (release && !apiUrl.startsWith('https://')) throw new Error(`Release builds must use an https API, not ${apiUrl}`);

  webpack.chainWebpack((config) => {
    // Older @nativescript/webpack aliases `svelte$` to Svelte 4's `svelte/internal`.
    config.resolve.alias.delete('svelte$');
    for (const [name, target] of Object.entries(workspaceAliases)) config.resolve.alias.set(name, target);

    // svelte/motion's requestAnimationFrame loop reads esm-env's BROWSER flag.
    config.module
      .rule('svelte-esm-env')
      .test(/[\\/]node_modules[\\/]esm-env[\\/]/)
      .resolve.set('conditionNames', ['browser', '...']);

    // svelte-native 5 has no hot module reload; svelte-loader's Svelte 4 HMR wrapper must stay off.
    config.module
      .rule('svelte')
      .use('svelte-loader')
      .tap((options) => ({ ...options, hotReload: false }));

    // Workspace packages live outside the project, so the type checker must not trip over their
    // Bun-specific tsconfig; `bun run typecheck` at the root covers them.
    config.plugins.delete('ForkTsCheckerWebpackPlugin');

    // The workspace packages import svelte/store, spacetimedb and @noble/*. Resolved from their own
    // folders those would come from the root workspace's node_modules: a second Svelte (whose stores
    // would not interoperate with the app's) and libraries built for another toolchain. This app's
    // own node_modules is searched first for every bare import they make.
    config.module
      .rule('workspace-resolve')
      .include.add(packages)
      .end()
      .resolve.modules.add(ownModules)
      .add('node_modules');

    config.plugin('DefinePlugin').tap((args) => {
      Object.assign(args[0], { __API_URL__: JSON.stringify(apiUrl) });
      return args;
    });
  });

  webpack.mergeWebpack({
    resolve: {
      // Svelte's custom renderer build of its client runtime.
      conditionNames: ['svelte-custom-renderer', 'svelte', '...'],
    },
  });

  return webpack.resolveConfig();
};
