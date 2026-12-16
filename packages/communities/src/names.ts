/**
 * The rules for names that come from outside: slugs, `Host` headers, custom domains and member
 * handle labels. Pure functions, so the rules can be read in one place and tested as tables.
 */

/**
 * Slugs nobody may take. Our own hosts; names that could pass for Dog Park, its staff or support;
 * and names infrastructure, mail and certificate checks give special meaning to. Checked after
 * lowercasing, and also with hyphens removed (`dog-park`, `sup-port`).
 */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // Our own hosts and services
  'www', 'pds', 'pack', 'groups', 'group', 'api', 'app', 'apps', 'db', 'database', 'admin', 'admins',
  'mail', 'email', 'smtp', 'imap', 'pop', 'pop3', 'mx', 'status', 'cdn', 'static', 'assets', 'media',
  'files', 'uploads', 'img', 'images', 'auth', 'login', 'logout', 'signin', 'signup', 'register',
  'oauth', 'sso', 'account', 'accounts', 'id', 'identity', 'did', 'plc', 'handle', 'handles',
  'relay', 'bsky', 'atproto', 'xrpc', 'jetstream', 'firehose', 'appview', 'feed', 'feeds', 'labeler',
  'ozone', 'push', 'ws', 'wss', 'realtime', 'socket', 'events', 'webhook', 'webhooks', 'coinflow',
  'billing', 'pay', 'payment', 'payments', 'checkout', 'invoice', 'invoices', 'pricing', 'plans',
  'dashboard', 'console', 'manage', 'settings', 'internal', 'intranet', 'staging', 'stage', 'dev',
  'development', 'test', 'testing', 'qa', 'preview', 'beta', 'alpha', 'canary', 'demo', 'sandbox',
  'prod', 'production', 'local', 'localhost', 'origin', 'edge', 'proxy', 'gateway', 'lb', 'node',
  'fly', 'metrics', 'grafana', 'prometheus', 'logs', 'log', 'monitor', 'monitoring', 'health',
  'healthz', 'uptime', 'backup', 'backups', 'git', 'ci', 'build', 'deploy', 'docs', 'doc', 'wiki',
  'blog', 'news', 'press', 'about', 'legal', 'terms', 'tos', 'privacy', 'policy', 'security',
  'abuse', 'trust', 'safety', 'compliance', 'dmca', 'copyright', 'report', 'reports', 'directory',
  'explore', 'discover', 'search', 'new', 'create', 'start', 'join', 'invite', 'invites', 'home',
  'community', 'communities', 'members', 'member', 'people', 'users', 'user', 'profile', 'profiles',
  'download', 'downloads', 'install', 'store', 'shop', 'market', 'marketplace', 'domains', 'domain',
  'dns', 'ns', 'ns1', 'ns2', 'ns3', 'ns4', 'whois', 'ftp', 'sftp', 'ssh', 'vpn', 'remote', 'web',
  'webmail', 'mta-sts', 'autoconfig', 'autodiscover', 'wpad', 'isatap', 'acme', 'acme-challenge', 'well-known',
  'certs', 'cert', 'ssl', 'tls', 'ca', 'pki', 'ocsp', 'crl', 'calendar', 'cal', 'chat', 'chats',
  'messages', 'inbox', 'notifications', 'notify', 'm', 'mobile', 'beacon', 'track', 'tracking',
  'analytics', 'stats', 'ads', 'ad', 'go', 'link', 'links', 'url', 'short', 'redirect', 'null',
  'undefined', 'none', 'nobody', 'root', 'system', 'sys', 'daemon', 'robots', 'sitemap', 'favicon',
  // Names that could pass for Dog Park itself, its staff or its support
  'dogpark', 'dog-park', 'dogparkspace', 'dogpark-space', 'thedogpark', 'official', 'team', 'staff',
  'support', 'help', 'helpdesk', 'contact', 'info', 'hello', 'hi', 'mod', 'mods', 'moderator',
  'moderators', 'moderation', 'owner', 'owners', 'operator', 'ops', 'sysadmin', 'administrator',
  'webmaster', 'hostmaster', 'postmaster', 'noreply', 'no-reply', 'mailer-daemon', 'verify',
  'verified', 'verification', 'recovery', 'reset', 'password', 'passwords', 'secure', 'service',
  'services', 'feedback', 'careers', 'jobs', 'hiring', 'sales', 'marketing', 'partners', 'investors',
  'bonfire-support', 'dogpark-support', 'dogpark-help', 'dogpark-team', 'dogpark-official',
  'dogparkhq', 'dogpark-hq', 'hq',
  // The operator, Onion DAO (`src/lib/platform/operator.ts`)
  'oniondao', 'onion-dao', 'onion'
]);

/**
 * Fragments that make a slug look like Dog Park's or its operator's own, wherever they appear in it.
 * Looked for with the hyphens taken out, so `do-g-park-help` and `onion-dao` are caught too.
 */
const IMPERSONATING_FRAGMENTS = ['dogpark', 'oniondao'];

export type SlugProblem = 'length' | 'characters' | 'hyphens' | 'reserved';

/** Null when the slug may be taken, else why not. The slug must already be lowercase. */
export function slugProblem(slug: string): SlugProblem | null {
  if (slug.length < 3 || slug.length > 30) return 'length';
  if (!/^[a-z0-9-]+$/.test(slug)) return 'characters';
  // Inner hyphens only, and never two together: `xn--` is how DNS spells an encoded name.
  if (slug.startsWith('-') || slug.endsWith('-') || slug.includes('--')) return 'hyphens';
  if (RESERVED_SLUGS.has(slug) || RESERVED_SLUGS.has(slug.replaceAll('-', ''))) return 'reserved';
  const joined = slug.replaceAll('-', '');
  if (IMPERSONATING_FRAGMENTS.some((f) => joined.includes(f))) return 'reserved';
  return null;
}

/**
 * A `Host` header as a lookup key: lowercase, port and trailing dot dropped. Null for anything
 * that is not a plausible host name, so a hostile header is just "unknown".
 */
export function normalizeHost(raw: string): string | null {
  let h = raw.trim().toLowerCase();
  if (h.length === 0 || h.length > 300) return null;
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    if (end < 0) return null;
    h = h.slice(0, end + 1);
  } else {
    const colon = h.indexOf(':');
    if (colon >= 0) {
      if (!/^:\d{1,5}$/.test(h.slice(colon))) return null;
      h = h.slice(0, colon);
    }
  }
  if (h.endsWith('.')) h = h.slice(0, -1);
  if (!/^[a-z0-9.\-[\]:]+$/.test(h) || h.length > 253) return null;
  return h;
}

function isIpAddress(host: string): boolean {
  if (host.startsWith('[') || host.includes(':')) return true;
  return /^\d+(\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host);
}

export type DomainProblem = 'invalid' | 'ip' | 'single-label' | 'ours';

/**
 * Normalizes a custom domain someone typed and says whether a community may claim it. Unicode
 * names are turned into their ASCII form, which is what DNS and `Host` headers carry.
 */
export function checkDomain(
  input: string,
  ownDomains: readonly string[]
): { ok: true; host: string } | { ok: false; problem: DomainProblem } {
  let raw = input.trim().toLowerCase();
  raw = raw.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (raw.startsWith('[') || (raw.match(/:/g)?.length ?? 0) >= 2) return { ok: false, problem: 'ip' };
  raw = raw.replace(/:\d{1,5}$/, '');
  if (raw.endsWith('.')) raw = raw.slice(0, -1);
  if (!raw || /[\s@/?#:\\%]/.test(raw)) return { ok: false, problem: 'invalid' };
  let host: string;
  try {
    host = new URL(`http://${raw}`).hostname;
  } catch {
    return { ok: false, problem: 'invalid' };
  }
  if (isIpAddress(host)) return { ok: false, problem: 'ip' };
  const labels = host.split('.');
  if (labels.length < 2) return { ok: false, problem: 'single-label' };
  if (host.length > 253 || labels.some((l) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) {
    return { ok: false, problem: 'invalid' };
  }
  // The top-level label is never all digits; this also catches "1.2.3.4.5".
  if (/^\d+$/.test(labels[labels.length - 1]!)) return { ok: false, problem: 'invalid' };
  for (const own of ownDomains) {
    const o = own.toLowerCase();
    if (host === o || host.endsWith(`.${o}`)) return { ok: false, problem: 'ours' };
  }
  const special = ['localhost', 'local', 'internal', 'test', 'example', 'invalid', 'onion', 'arpa', 'home', 'lan', 'corp'];
  if (special.includes(labels[labels.length - 1]!)) return { ok: false, problem: 'invalid' };
  return { ok: true, host };
}

/** A member handle's first label under a community's domain: `name` in `name.their.domain`. */
export function handleLabelProblem(label: string): 'invalid' | 'reserved' | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) || label.includes('--')) return 'invalid';
  // `www` would shadow the community's own site; the rest have meaning to mail, DNS and TLS.
  if (['www', '_atproto', 'mail', 'smtp', 'mx', 'mta-sts', 'autoconfig', 'autodiscover', 'admin', 'support', 'help'].includes(label)) {
    return 'reserved';
  }
  return null;
}
