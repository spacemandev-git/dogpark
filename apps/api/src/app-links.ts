/**
 * The two documents that let `https://<host>/e/<token>` open the phone apps instead of a browser:
 * Android's Digital Asset Links and Apple's app-site-association. Each is served only once its
 * setting is filled in (the values come from signing the apps, which is the owner's to do). Until
 * then a shared link opens the website, which shows the same event.
 */

import { Hono } from 'hono';
import type { Config } from './config.ts';
import type { AppEnv } from './context.ts';

/** The paths the apps claim. Keep in step with the intent filter and the entitlements in apps/mobile. */
const APP_PATHS = ['/e/*'];

export function appLinkRoutes(config: Pick<Config, 'appLinks'>): Hono<AppEnv> {
  const { androidPackage, androidCertFingerprints, appleAppIds } = config.appLinks;
  const app = new Hono<AppEnv>();
  if (androidCertFingerprints.length > 0) {
    app.get('/.well-known/assetlinks.json', (c) =>
      c.json([
        {
          relation: ['delegate_permission/common.handle_all_urls'],
          target: { namespace: 'android_app', package_name: androidPackage, sha256_cert_fingerprints: androidCertFingerprints },
        },
      ]),
    );
  }
  if (appleAppIds.length > 0) {
    // Apple asks for this exact path, with no extension, and wants JSON back.
    app.get('/.well-known/apple-app-site-association', (c) =>
      c.json({ applinks: { details: [{ appIDs: appleAppIds, components: APP_PATHS.map((path) => ({ '/': path })) }] } }),
    );
  }
  return app;
}
