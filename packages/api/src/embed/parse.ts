/**
 * Reading a page's preview metadata: OpenGraph, then Twitter cards, then plain HTML. Uses Bun's
 * streaming HTMLRewriter (lol-html), which tolerates any markup and never runs scripts. Values
 * come back raw, so entities are decoded here.
 */

export interface PageMeta {
  title: string;
  description: string;
  siteName: string;
  /** Absolute http(s) URL, or empty. */
  image: string;
  /** An oEmbed JSON endpoint the page advertises, absolute, or empty. */
  oembed: string;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Collapses whitespace, strips control characters, and cuts to `max` characters. */
export function tidy(text: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  const flat = decodeEntities(text).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** An absolute http(s) URL from a possibly relative one, or empty. */
export function absoluteUrl(value: string, base: URL): string {
  // An empty value would resolve to the page itself.
  if (!value.trim()) return '';
  try {
    const url = new URL(decodeEntities(value.trim()), base);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.href.length > 2048) return '';
    return url.href;
  } catch {
    return '';
  }
}

/** Text from bytes, honouring the charset the page declares when the runtime knows it. */
export function decodeHtml(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const charset =
    /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

export async function parsePage(html: string, base: URL): Promise<PageMeta> {
  const meta = new Map<string, string>();
  let title = '';
  let oembed = '';
  let inSvg = 0;
  const rewriter = new HTMLRewriter()
    .on('meta', {
      element(el) {
        const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? el.getAttribute('itemprop') ?? '').trim().toLowerCase();
        const content = el.getAttribute('content');
        // The first value wins: pages repeat og:image for alternates.
        if (key && content !== null && !meta.has(key)) meta.set(key, content);
      },
    })
    .on('svg', {
      element(el) {
        inSvg++;
        el.onEndTag(() => {
          inSvg--;
        });
      },
    })
    .on('title', {
      text(chunk) {
        // An SVG <title> is a tooltip, not the page's title.
        if (!inSvg && title.length < 2000) title += chunk.text;
      },
    })
    .on('link', {
      element(el) {
        const rel = (el.getAttribute('rel') ?? '').toLowerCase();
        const type = (el.getAttribute('type') ?? '').toLowerCase();
        const href = el.getAttribute('href');
        if (!oembed && rel.split(/\s+/).includes('alternate') && type === 'application/json+oembed' && href) {
          oembed = absoluteUrl(href, base);
        }
      },
    });
  await rewriter.transform(new Response(html)).arrayBuffer();

  const first = (...keys: string[]) => keys.map((k) => meta.get(k)).find((v) => v && v.trim()) ?? '';
  return {
    title: tidy(first('og:title', 'twitter:title') || title, 300),
    description: tidy(first('og:description', 'twitter:description', 'description'), 600),
    siteName: tidy(first('og:site_name', 'application-name', 'twitter:site'), 100),
    image: absoluteUrl(first('og:image:secure_url', 'og:image', 'og:image:url', 'twitter:image', 'twitter:image:src'), base),
    oembed,
  };
}
