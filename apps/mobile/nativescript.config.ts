// NativeScript project configuration: app id, where sources and native resources live.
import type { NativeScriptConfig } from '@nativescript/core';

export default {
  id: 'space.dogpark.app',
  appPath: 'app',
  appResourcesPath: 'App_Resources',
  android: {
    v8Flags: '--expose_gc',
    markingMode: 'none',
  },
  ios: {
    discardUncaughtJsExceptions: false,
  },
} as NativeScriptConfig;
