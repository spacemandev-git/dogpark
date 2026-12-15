/**
 * Prints fresh values for every Dog Park secret, as the contents of `infra/.secrets.env` (the
 * git-ignored file scripts/deploy.ts reads). It never writes a file: redirect it yourself.
 *
 *   bun run secrets:generate > infra/.secrets.env     # then fill in the blanks it leaves
 *   bun run secrets:generate --only APP_SECRET        # one value, e.g. to rotate it
 *
 * Generated: APP_SECRET, OAUTH_PRIVATE_JWK, OIDC_PRIVATE_JWK, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY,
 * PDS_JWT_SECRET, PDS_ADMIN_PASSWORD, PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX,
 * SERVICE_ACCOUNT_PASSWORD, LEXICON_ACCOUNT_PASSWORD. Left blank for the owner: the SMTP URL,
 * mobile push credentials and operator settings, which come from outside services.
 *
 * Rotating is not free: OIDC_PRIVATE_JWK may rotate (SpacetimeDB refetches the JWKS), but a new
 * PDS_PLC_ROTATION_KEY strands every existing account's DID, and a new APP_SECRET unseals every
 * stored OAuth session. infra/README.md, "Secrets", says what each one costs to change.
 */

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64url');
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

function random(n: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(n));
}

/** An ES256 (P-256) private JWK on one line, with `kid` (its RFC 7638 thumbprint), `alg` and `use`. */
async function es256PrivateJwk(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const thumbprintInput = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const kid = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(thumbprintInput))));
  return JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d, kid, alg: 'ES256', use: 'sig' });
}

/** Web Push (VAPID) keys as web-push wants them: the raw uncompressed public point and the scalar. */
async function vapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicKey: base64url(raw), privateKey: jwk.d as string };
}

// secp256k1 group order: a private key is an integer in [1, n-1].
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/** A secp256k1 private key as 64 hex digits, as the PDS's installer makes with openssl. */
function k256PrivateKeyHex(): string {
  for (;;) {
    const bytes = random(32);
    const value = BigInt(`0x${hex(bytes)}`);
    if (value > 0n && value < SECP256K1_N) return hex(bytes);
  }
}

/** A password made of URL-safe characters only, so it survives env files and shells unquoted. */
function password(): string {
  return base64url(random(24));
}

interface Entry {
  name: string;
  value: string;
  comment?: string;
}

async function generated(): Promise<Map<string, string>> {
  const vapid = await vapidKeys();
  return new Map([
    ['APP_SECRET', base64url(random(32))],
    ['OAUTH_PRIVATE_JWK', await es256PrivateJwk()],
    ['OIDC_PRIVATE_JWK', await es256PrivateJwk()],
    ['VAPID_PUBLIC_KEY', vapid.publicKey],
    ['VAPID_PRIVATE_KEY', vapid.privateKey],
    ['SERVICE_ACCOUNT_PASSWORD', password()],
    // The PDS installer makes these two with `openssl rand --hex 16`.
    ['PDS_JWT_SECRET', hex(random(16))],
    ['PDS_ADMIN_PASSWORD', hex(random(16))],
    ['PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX', k256PrivateKeyHex()],
    ['LEXICON_ACCOUNT_PASSWORD', password()],
  ]);
}

function sections(values: Map<string, string>): Array<{ title: string; entries: Entry[] }> {
  const v = (name: string) => values.get(name) ?? '';
  return [
    {
      title: 'dogpark-app secrets',
      entries: [
        { name: 'APP_SECRET', value: v('APP_SECRET'), comment: 'Encrypts stored OAuth sessions; signs tickets, codes and media tokens.' },
        { name: 'OAUTH_PRIVATE_JWK', value: v('OAUTH_PRIVATE_JWK'), comment: 'Confidential OAuth client key.' },
        { name: 'OIDC_PRIVATE_JWK', value: v('OIDC_PRIVATE_JWK'), comment: 'Signs the tokens SpacetimeDB accepts.' },
        { name: 'SERVICE_ACCOUNT_PASSWORD', value: v('SERVICE_ACCOUNT_PASSWORD'), comment: 'app.dogpark.space on the PDS; deploy.ts creates the account with it.' },
        { name: 'VAPID_PUBLIC_KEY', value: v('VAPID_PUBLIC_KEY') },
        { name: 'VAPID_PRIVATE_KEY', value: v('VAPID_PRIVATE_KEY') },
        { name: 'FCM_SERVICE_ACCOUNT', value: '', comment: 'Optional. Firebase service account JSON on one line (Android push).' },
        { name: 'APNS_KEY', value: '', comment: 'Optional. The .p8 contents; keep the newlines inside """ ... """ on their own lines.' },
        { name: 'APNS_KEY_ID', value: '' },
        { name: 'APNS_TEAM_ID', value: '' },
        { name: 'APNS_PRODUCTION', value: '', comment: '1 for the App Store build.' },
        {
          name: 'AWS_ACCESS_KEY_ID',
          value: '',
          comment: 'Leave the four bucket values empty: `fly storage create` sets them on dogpark-app. Fill them only to reattach an existing bucket.',
        },
        { name: 'AWS_SECRET_ACCESS_KEY', value: '' },
        { name: 'AWS_ENDPOINT_URL_S3', value: '' },
        { name: 'BUCKET_NAME', value: '' },
      ],
    },
    {
      title: 'dogpark-app operator settings (not secret, but deployment-specific; set as Fly secrets)',
      entries: [
        {
          name: 'SITE_ADMIN_DIDS',
          value: '',
          comment: "Comma-separated DIDs of Dog Park's site admins, who issue invite codes in Settings. dogpark-app also gets PDS_ADMIN_PASSWORD (below).",
        },
      ],
    },
    {
      title: 'dogpark-pds secrets',
      entries: [
        { name: 'PDS_JWT_SECRET', value: v('PDS_JWT_SECRET') },
        {
          name: 'PDS_ADMIN_PASSWORD',
          value: v('PDS_ADMIN_PASSWORD'),
          comment: 'Basic auth for com.atproto.admin.* and goat. Also set on dogpark-app, which issues invite codes with it.',
        },
        {
          name: 'PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX',
          value: v('PDS_PLC_ROTATION_KEY_K256_PRIVATE_KEY_HEX'),
          comment: "Signs every account's PLC operations. Back it up apart from everything else; never rotate it casually.",
        },
        {
          name: 'PDS_EMAIL_SMTP_URL',
          value: '',
          comment: 'REQUIRED: the PDS refuses to start without it. e.g. smtps://resend:<api key>@smtp.resend.com:465/',
        },
        { name: 'PDS_HCAPTCHA_SITE_KEY', value: '', comment: 'Optional: all three hCaptcha values turn on a captcha at sign-up.' },
        { name: 'PDS_HCAPTCHA_SECRET_KEY', value: '' },
        { name: 'PDS_HCAPTCHA_TOKEN_SALT', value: '' },
      ],
    },
    {
      title: 'Accounts deploy.ts creates on the PDS (not set on any app)',
      entries: [
        { name: 'LEXICON_ACCOUNT_PASSWORD', value: v('LEXICON_ACCOUNT_PASSWORD'), comment: 'lexicons.dogpark.space, which publishes the space.dogpark.* lexicons.' },
        { name: 'ACCOUNT_EMAIL_DOMAIN', value: 'dogpark.space', comment: 'The two accounts get app@ and lexicons@ this domain.' },
      ],
    },
    {
      title: 'dogpark-groups operator settings (not secret, but deployment-specific; set as Fly secrets)',
      entries: [
        { name: 'GROUP_HOST_ADMINS', value: '', comment: "Comma-separated DIDs of the host's operators (they may always start groups and read its logs)." },
        { name: 'GROUP_HOST_MODE', value: 'open', comment: '`open` (default): anyone signed in may start a group. `founders`: only people an operator made founders.' },
      ],
    },
    {
      title: 'Deploy settings (read by deploy.ts only)',
      entries: [
        { name: 'FLY_ORG', value: 'personal', comment: 'Fly organization slug that owns the four apps and the bucket.' },
        { name: 'FLY_REGION', value: 'iad', comment: "Must match primary_region in each infra/*/fly.toml." },
        { name: 'MEDIA_BUCKET', value: 'dogpark-media', comment: 'Tigris bucket name; bucket names are global, so it may need to change.' },
      ],
    },
  ];
}

function render(values: Map<string, string>): string {
  const lines = [
    '# Dog Park deployment secrets, read by scripts/deploy.ts. Generated by scripts/generate-secrets.ts.',
    '# Keep this file out of git (infra/.secrets.env is ignored) and somewhere backed up: several of',
    '# these can never be regenerated without breaking accounts or sessions (infra/README.md).',
    '',
  ];
  for (const section of sections(values)) {
    lines.push(`# --- ${section.title} ---`);
    for (const entry of section.entries) {
      if (entry.comment) lines.push(`# ${entry.comment}`);
      lines.push(`${entry.name}=${entry.value}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const values = await generated();
  const only = args.indexOf('--only');
  if (only !== -1) {
    const name = args[only + 1];
    const value = name ? values.get(name) : undefined;
    if (!name || value === undefined) {
      console.error(`--only takes one of: ${[...values.keys()].join(', ')}`);
      process.exit(2);
    }
    process.stdout.write(`${name}=${value}\n`);
    return;
  }
  if (process.stdout.isTTY) {
    console.error('Printing secrets to the terminal. To keep them: bun run secrets:generate > infra/.secrets.env');
  }
  process.stdout.write(render(values));
}

await main();

// Makes this file a module, which top-level `await` needs.
export {};
