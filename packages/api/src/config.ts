/**
 * Configuration, parsed once from the environment the caller hands `loadConfig`. Nothing in this
 * package reads `process.env`: the webapp declares and validates each variable in its `src/env.ts`
 * and its composition root (`src/lib/server/social/runtime.ts`) passes them in. Keep the three in
 * step. A setting the site already has (`PUBLIC_URL`, `APP_SECRET`, `PDS_URL`, `PLC_URL`,
 * `OAUTH_PRIVATE_JWK`) is the site's own value, not a second variable.
 *
 * Settings only the live gateway needs are required only without `DEV_AUTH`; `loadConfig` throws
 * when one is missing, and the composition root treats that as a failed start of the social
 * space, never of the whole site.
 */

import { deploymentHost } from '@dogpark/shared';
import { parseSiteKey } from './atproto/admission.ts';

export interface Config {
  env: 'development' | 'test' | 'production';
  /** Public origin of the site that serves this API, no trailing slash: `https://dogpark.space`. */
  publicUrl: string;
  /** 16+ random bytes, base64url. Encrypts values stored at rest and signs tickets and codes. */
  appSecret: string;

  /** `DEV_AUTH=1`: everyone is a made-up account on the in-memory gateway. Never in production. */
  devAuth: boolean;

  atproto: {
    /** Origin of Dog Park's PDS, where new accounts are made: `https://pds.dogpark.space`. */
    pdsUrl: string;
    /** Origin of the group host: `https://groups.dogpark.space`. */
    groupHostUrl: string;
    /** The group host's DID: `did:web:groups.dogpark.space`. */
    groupHostDid: string;
    /** Handle domain of groups, with its leading dot: `.groups.dogpark.space`. */
    groupHandleDomain: string;
    plcUrl: string;
    /** The site's OAuth client key (ES256 private JWK, JSON). Empty for a loopback client in development. */
    oauthPrivateJwk: string;
    /** Handle (`app.dogpark.space`) and password of the Dog Park service account (the indexer's bot). */
    serviceHandle: string;
    servicePassword: string;
    /**
     * `SITE_DID_PRIVATE_JWK`: the key the site signs admissions to the closed group host with, and
     * whose public half `/.well-known/did.json` publishes (`atproto/admission.ts`). Empty: the site
     * does not vouch, and only the host's operators and members it already admitted start groups.
     */
    sitePrivateJwk: string;
    /**
     * Origin the group host calls with `notifySpaceUpdate` when a space changes. The public origin
     * unless the host reaches this service some other way (a private network, or a local stack
     * whose public address the host cannot resolve).
     */
    notifyUrl: string;
  };

  media: {
    /** `s3` or `fs`. `fs` stores under `fsDir`, for development. */
    driver: 's3' | 'fs';
    fsDir: string;
    s3: { bucket: string; endpoint: string; region: string; accessKeyId: string; secretAccessKey: string };
    ffmpegPath: string;
    ffprobePath: string;
    /** libheif's `heif-dec`, which decodes phone HEIC photos. Missing is fine: such photos are then refused. */
    heifDecPath: string;
  };

  push: {
    /** Web Push (VAPID). Empty keys disable push. */
    vapidPublicKey: string;
    vapidPrivateKey: string;
    vapidSubject: string;
  };

  /** The map pictures behind the area picker, which the API fetches and serves at `/map/tiles/*`. */
  map: {
    /** A tile URL template with `{z}`, `{x}` and `{y}`. Its operator's usage policy applies. */
    tileUrl: string;
    /** The credit every map must show for those tiles. */
    attribution: string;
  };

  /** Groups across deployments (docs/federation.md). */
  federation: {
    /** Whether members here may add other deployments' groups, and other deployments' members may join ours. */
    enabled: boolean;
    /** Hosts of the deployments whose communities this app lists for its members. Any other can still be added by its address. */
    peers: string[];
  };
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}.`);
  return value;
}

function optional(env: Env, name: string, fallback = ''): string {
  return env[name]?.trim() || fallback;
}

function flag(env: Env, name: string): boolean {
  const value = optional(env, name).toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function origin(value: string, name: string): string {
  try {
    const url = new URL(value);
    return url.origin;
  } catch {
    throw new Error(`${name} must be a URL, got "${value}".`);
  }
}

function tileTemplate(value: string): string {
  let url: URL;
  try {
    url = new URL(value.replace(/[{}]/g, ''));
  } catch {
    throw new Error(`MAP_TILE_URL must be a URL, got "${value}".`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('MAP_TILE_URL must be an http or https URL.');
  for (const part of ['{z}', '{x}', '{y}']) if (!value.includes(part)) throw new Error(`MAP_TILE_URL must contain ${part}.`);
  return value;
}

/** The site's key, checked for shape now so a broken one fails the start, not a member's first group. */
function siteKey(raw: string): string {
  if (raw) parseSiteKey(raw);
  return raw;
}

/** The deployments whose communities are listed here. A name that is no host fails the start: it is a typo. */
function peerHosts(raw: string, publicUrl: string, local: boolean): string[] {
  const own = new URL(publicUrl).host;
  const hosts = raw.split(',').map((name) => name.trim()).filter(Boolean).map((name) => {
    const host = deploymentHost(name, local);
    if (!host) throw new Error(`FEDERATION_PEERS must be hosts separated by commas, such as dogpark.space; "${name}" is not one.`);
    return host;
  });
  return [...new Set(hosts)].filter((host) => host !== own);
}

export function loadConfig(env: Env): Config {
  const mode = optional(env, 'NODE_ENV', 'development');
  const nodeEnv: Config['env'] = mode === 'production' ? 'production' : mode === 'test' ? 'test' : 'development';
  // The webapp always passes its own; the fallback is the dev server's, for tests that need none.
  const publicUrl = origin(optional(env, 'PUBLIC_URL', 'http://localhost:5173'), 'PUBLIC_URL');
  const devAuth = flag(env, 'DEV_AUTH');
  if (devAuth && nodeEnv === 'production') {
    throw new Error('DEV_AUTH must not be set in production: it lets anyone sign in as anyone.');
  }
  // With DEV_AUTH nothing talks to a PDS or the group host, so their settings may be left out.
  const live = (name: string, fallback = '') => (devAuth ? optional(env, name, fallback) : required(env, name));
  const mediaDriver = optional(env, 'MEDIA_DRIVER', nodeEnv === 'production' ? 's3' : 'fs');
  if (mediaDriver !== 's3' && mediaDriver !== 'fs') throw new Error('MEDIA_DRIVER must be "s3" or "fs".');
  const s3 = {
    bucket: optional(env, 'BUCKET_NAME'),
    endpoint: optional(env, 'AWS_ENDPOINT_URL_S3'),
    region: optional(env, 'AWS_REGION', 'auto'),
    accessKeyId: optional(env, 'AWS_ACCESS_KEY_ID'),
    secretAccessKey: optional(env, 'AWS_SECRET_ACCESS_KEY'),
  };

  return {
    env: nodeEnv,
    publicUrl,
    appSecret: nodeEnv === 'production' ? required(env, 'APP_SECRET') : optional(env, 'APP_SECRET', 'ZGV2LW9ubHktc2VjcmV0LWRvLW5vdC11c2UtaW4tcHJvZA'),
    devAuth,
    atproto: {
      pdsUrl: live('PDS_URL', 'http://localhost:2583'),
      groupHostUrl: live('GROUP_HOST_URL', 'http://localhost:2600'),
      groupHostDid: live('GROUP_HOST_DID', 'did:web:localhost'),
      groupHandleDomain: optional(env, 'GROUP_HANDLE_DOMAIN', '.groups.dogpark.space'),
      plcUrl: optional(env, 'PLC_URL', 'https://plc.directory'),
      oauthPrivateJwk: optional(env, 'OAUTH_PRIVATE_JWK'),
      serviceHandle: live('SERVICE_ACCOUNT_HANDLE'),
      servicePassword: live('SERVICE_ACCOUNT_PASSWORD'),
      sitePrivateJwk: siteKey(optional(env, 'SITE_DID_PRIVATE_JWK')),
      notifyUrl: origin(optional(env, 'SYNC_NOTIFY_URL', publicUrl), 'SYNC_NOTIFY_URL'),
    },
    media: {
      driver: mediaDriver,
      fsDir: optional(env, 'MEDIA_FS_DIR', '.data/media'),
      s3,
      ffmpegPath: optional(env, 'FFMPEG_PATH', 'ffmpeg'),
      ffprobePath: optional(env, 'FFPROBE_PATH', 'ffprobe'),
      heifDecPath: optional(env, 'HEIF_DEC_PATH', 'heif-dec'),
    },
    push: {
      vapidPublicKey: optional(env, 'VAPID_PUBLIC_KEY'),
      vapidPrivateKey: optional(env, 'VAPID_PRIVATE_KEY'),
      vapidSubject: optional(env, 'VAPID_SUBJECT', 'mailto:dev@dogpark.space'),
    },
    map: {
      tileUrl: tileTemplate(optional(env, 'MAP_TILE_URL', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')),
      attribution: optional(env, 'MAP_ATTRIBUTION', '© OpenStreetMap contributors'),
    },
    federation: {
      enabled: optional(env, 'FEDERATION', '1') !== '0',
      peers: peerHosts(optional(env, 'FEDERATION_PEERS'), publicUrl, nodeEnv !== 'production'),
    },
  };
}
