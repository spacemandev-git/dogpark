/**
 * Configuration. The only file that reads the environment: everything else takes a `Config`.
 * `.env.example` at the repo root documents each variable; keep the two in step.
 */

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  /** Public origin of this service, no trailing slash: `https://dogpark.space`. */
  publicUrl: string;
  /** Directory of the built web app to serve, or empty to serve none (the Vite dev server does it). */
  webDir: string;
  /** Extra origins allowed to call the API with credentials (the Vite dev server). */
  corsOrigins: string[];
  /** 32 random bytes, base64url. Encrypts OAuth sessions at rest and signs tickets, codes and media tokens. */
  appSecret: string;

  /** `DEV_AUTH=1`: sign in as made-up accounts through the in-memory gateway. Never in production. */
  devAuth: boolean;

  /**
   * DIDs of Dog Park's site admins, who issue invite codes to its PDS. Not a group role: nobody
   * else is anything site-wide. Empty means nobody.
   */
  siteAdminDids: string[];

  atproto: {
    /** Origin of Dog Park's own PDS, where new accounts are made. */
    pdsUrl: string;
    /** Origin of the group host. */
    groupHostUrl: string;
    /** The group host's DID (`did:web:groups.dogpark.space`). */
    groupHostDid: string;
    /** Handle domain of groups, with its leading dot: `.groups.dogpark.space`. */
    groupHandleDomain: string;
    plcUrl: string;
    /** ES256 private JWK (JSON) of the confidential OAuth client. */
    oauthPrivateJwk: string;
    /** Handle and app-independent credentials of the Dog Park service account (the indexer's bot). */
    serviceHandle: string;
    servicePassword: string;
    /**
     * The PDS's admin password (HTTP basic auth as `admin`), used only to issue, list and disable
     * invite codes. Empty switches the invite code screens off (503). Unused with DEV_AUTH.
     */
    pdsAdminPassword: string;
    /**
     * Origin the group host calls with `notifySpaceUpdate` when a space changes. The public origin
     * unless the host reaches this service some other way (a private network, or a local stack
     * whose public address the host cannot resolve).
     */
    notifyUrl: string;
  };

  stdb: {
    /** `ws://` or `wss://` URL the API connects to (private network in production). */
    uri: string;
    /** URL clients connect to (the public subscribe-only proxy in production). */
    publicUri: string;
    database: string;
    /** `iss` of the tokens we mint. Must stay stable: the service identity derives from it. */
    issuer: string;
    /** ES256 private JWK (JSON) that signs SpacetimeDB tokens. */
    oidcPrivateJwk: string;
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
    /** Web Push (VAPID). Empty keys disable web push. */
    vapidPublicKey: string;
    vapidPrivateKey: string;
    vapidSubject: string;
    /** Firebase service account JSON for FCM (Android, and iOS through FCM). Empty disables it. */
    fcmServiceAccount: string;
    /** APNs token auth, for sending to iOS directly. Empty disables it. */
    apnsKey: string;
    apnsKeyId: string;
    apnsTeamId: string;
    apnsBundleId: string;
    apnsProduction: boolean;
  };

  /** The map pictures behind the area picker, which the API fetches and serves at `/map/tiles/*`. */
  map: {
    /** A tile URL template with `{z}`, `{x}` and `{y}`. Its operator's usage policy applies. */
    tileUrl: string;
    /** The credit every map must show for those tiles. */
    attribution: string;
  };

  /** What lets a shared link open the phone apps. An empty list leaves that platform's document unserved. */
  appLinks: {
    androidPackage: string;
    /** SHA-256 fingerprints of the certificates the Android app is signed with, as `AA:BB:…`. */
    androidCertFingerprints: string[];
    /** `<Apple team ID>.<bundle ID>` of each iOS app. */
    appleAppIds: string[];
  };
}

type Env = Record<string, string | undefined>;

function required(env: Env, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable ${name}. See .env.example.`);
  return value;
}

function optional(env: Env, name: string, fallback = ''): string {
  return env[name]?.trim() || fallback;
}

function flag(env: Env, name: string): boolean {
  const value = optional(env, name).toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

/** A comma-separated list, each item checked against `shape` so a typo fails at boot and not on a phone. */
function list(env: Env, name: string, shape: RegExp, example: string): string[] {
  const items = optional(env, name)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const item of items) if (!shape.test(item)) throw new Error(`${name} has an item that does not look like ${example}: "${item}".`);
  return items;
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

export function loadConfig(env: Env = process.env): Config {
  const mode = optional(env, 'NODE_ENV', 'development');
  const nodeEnv: Config['env'] = mode === 'production' ? 'production' : mode === 'test' ? 'test' : 'development';
  const publicUrl = origin(optional(env, 'PUBLIC_URL', 'http://localhost:8787'), 'PUBLIC_URL');
  const devAuth = flag(env, 'DEV_AUTH');
  if (devAuth && nodeEnv === 'production') {
    throw new Error('DEV_AUTH must not be set in production: it lets anyone sign in as anyone.');
  }
  // With DEV_AUTH nothing talks to a PDS, so the atproto settings may be left out.
  const atproto = (name: string, fallback = '') => (devAuth ? optional(env, name, fallback) : required(env, name));
  const stdbUri = optional(env, 'STDB_URI', 'ws://127.0.0.1:3000');
  const mediaDriver = optional(env, 'MEDIA_DRIVER', nodeEnv === 'production' ? 's3' : 'fs');
  if (mediaDriver !== 's3' && mediaDriver !== 'fs') throw new Error('MEDIA_DRIVER must be "s3" or "fs".');

  return {
    env: nodeEnv,
    port: Number(optional(env, 'PORT', '8787')),
    publicUrl,
    webDir: optional(env, 'WEB_DIR'),
    corsOrigins: optional(env, 'CORS_ORIGINS')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    appSecret: nodeEnv === 'production' ? required(env, 'APP_SECRET') : optional(env, 'APP_SECRET', 'ZGV2LW9ubHktc2VjcmV0LWRvLW5vdC11c2UtaW4tcHJvZA'),
    devAuth,
    siteAdminDids: list(env, 'SITE_ADMIN_DIDS', /^did:[a-z]+:[A-Za-z0-9._:%-]+$/, 'did:plc:abc… or did:web:example.com'),
    atproto: {
      pdsUrl: atproto('PDS_URL', 'http://localhost:2583'),
      groupHostUrl: atproto('GROUP_HOST_URL', 'http://localhost:2600'),
      groupHostDid: atproto('GROUP_HOST_DID', 'did:web:localhost'),
      groupHandleDomain: optional(env, 'GROUP_HANDLE_DOMAIN', '.groups.dogpark.space'),
      plcUrl: optional(env, 'PLC_URL', 'https://plc.directory'),
      oauthPrivateJwk: atproto('OAUTH_PRIVATE_JWK'),
      serviceHandle: atproto('SERVICE_ACCOUNT_HANDLE'),
      servicePassword: atproto('SERVICE_ACCOUNT_PASSWORD'),
      pdsAdminPassword: optional(env, 'PDS_ADMIN_PASSWORD'),
      notifyUrl: origin(optional(env, 'SYNC_NOTIFY_URL', publicUrl), 'SYNC_NOTIFY_URL'),
    },
    stdb: {
      uri: stdbUri,
      publicUri: optional(env, 'STDB_PUBLIC_URI', stdbUri),
      database: optional(env, 'STDB_DATABASE', 'dogpark'),
      issuer: origin(optional(env, 'OIDC_ISSUER', publicUrl), 'OIDC_ISSUER'),
      oidcPrivateJwk: nodeEnv === 'production' ? required(env, 'OIDC_PRIVATE_JWK') : optional(env, 'OIDC_PRIVATE_JWK'),
    },
    media: {
      driver: mediaDriver,
      fsDir: optional(env, 'MEDIA_FS_DIR', '.data/media'),
      s3: {
        bucket: optional(env, 'BUCKET_NAME'),
        endpoint: optional(env, 'AWS_ENDPOINT_URL_S3'),
        region: optional(env, 'AWS_REGION', 'auto'),
        accessKeyId: optional(env, 'AWS_ACCESS_KEY_ID'),
        secretAccessKey: optional(env, 'AWS_SECRET_ACCESS_KEY'),
      },
      ffmpegPath: optional(env, 'FFMPEG_PATH', 'ffmpeg'),
      ffprobePath: optional(env, 'FFPROBE_PATH', 'ffprobe'),
      heifDecPath: optional(env, 'HEIF_DEC_PATH', 'heif-dec'),
    },
    push: {
      vapidPublicKey: optional(env, 'VAPID_PUBLIC_KEY'),
      vapidPrivateKey: optional(env, 'VAPID_PRIVATE_KEY'),
      vapidSubject: optional(env, 'VAPID_SUBJECT', 'mailto:hello@dogpark.space'),
      fcmServiceAccount: optional(env, 'FCM_SERVICE_ACCOUNT'),
      apnsKey: optional(env, 'APNS_KEY'),
      apnsKeyId: optional(env, 'APNS_KEY_ID'),
      apnsTeamId: optional(env, 'APNS_TEAM_ID'),
      apnsBundleId: optional(env, 'APNS_BUNDLE_ID', 'space.dogpark.app'),
      apnsProduction: flag(env, 'APNS_PRODUCTION'),
    },
    map: {
      tileUrl: tileTemplate(optional(env, 'MAP_TILE_URL', 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')),
      attribution: optional(env, 'MAP_ATTRIBUTION', '© OpenStreetMap contributors'),
    },
    appLinks: {
      androidPackage: optional(env, 'ANDROID_APP_PACKAGE', 'space.dogpark.app'),
      androidCertFingerprints: list(env, 'ANDROID_CERT_FINGERPRINTS', /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/, 'AA:BB:… (32 pairs, upper case)'),
      appleAppIds: list(env, 'APPLE_APP_IDS', /^[A-Z0-9]{10}\.[A-Za-z0-9.-]+$/, 'ABCDE12345.space.dogpark.app'),
    },
  };
}
