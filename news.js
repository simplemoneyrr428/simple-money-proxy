// News feed for the app: stories from the website's own store (https://simplemoneynews.com/api/stories),
// plus @SimpleMoneyRR X posts when available. Substack is no longer read; the Substack parsers below are kept
// only for reference and tests.
// X posts come from the official X API when X_BEARER_TOKEN is set (paid, pay-per-use); otherwise from
// X's public embed (syndication) timeline on a best-effort basis, which is often rate-limited.
export const LINKS = {
  x: 'https://x.com/SimpleMoneyRR',
  website: 'https://simplemoneynews.com',
};
const SUBSTACK_FEED = 'https://simplemoneyrr.substack.com/feed';
const SUBSTACK_POSTS = 'https://simplemoneyrr.substack.com/api/v1/posts?limit=20';
const MAX_HTML = 200_000;

/**
 * Allow-list HTML sanitizer for post bodies shown in the app's reader (which also runs with JavaScript off).
 * Keeps text formatting, links, images and figures; drops scripts, styles, iframes, forms, event handlers,
 * Substack widgets (subscribe buttons, embeds) and any non-http(s) URLs.
 */
const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 's', 'sup', 'sub', 'code', 'pre',
  'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'figure', 'figcaption', 'span', 'div', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);
const DROP_WITH_CONTENT = /<(script|style|iframe|noscript|form|button|svg|object|embed|video|audio|template|select|textarea)\b[\s\S]*?<\/\1\s*>/gi;

function safeUrl(value) {
  const url = decode(String(value ?? '')).trim();
  return /^https?:\/\//i.test(url) ? url.replace(/"/g, '%22') : '';
}

export function sanitizeHtml(html) {
  let out = String(html ?? '').slice(0, MAX_HTML);
  out = out.replace(/<!--[\s\S]*?-->/g, '').replace(DROP_WITH_CONTENT, '');
  // Substack subscribe/share widgets and "button-wrapper" blocks are not useful in the app.
  out = out.replace(/<(div|p)[^>]*class="[^"]*(subscription-widget|button-wrapper|subscribe-widget|share-dialog|captioned-button)[^"]*"[\s\S]*?<\/\1>/gi, '');
  out = out.replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (tag, name, attrs) => {
    const lower = name.toLowerCase();
    if (!ALLOWED_TAGS.has(lower)) return '';
    if (tag.startsWith('</')) return `</${lower}>`;
    if (lower === 'a') {
      const href = safeUrl(attrs.match(/\bhref\s*=\s*"([^"]*)"/i)?.[1] ?? attrs.match(/\bhref\s*=\s*'([^']*)'/i)?.[1]);
      return href ? `<a href="${href}">` : '<a>';
    }
    if (lower === 'img') {
      const src = safeUrl(attrs.match(/\bsrc\s*=\s*"([^"]*)"/i)?.[1]);
      if (!src) return '';
      const alt = (attrs.match(/\balt\s*=\s*"([^"]*)"/i)?.[1] ?? '').replace(/[<>"]/g, '');
      return `<img src="${src}" alt="${alt}">`;
    }
    return `<${lower}>`;
  });
  return out.replace(/<p>\s*<\/p>/g, '').trim();
}

export function parsePostsApi(body) {
  const posts = Array.isArray(body?.posts) ? body.posts : Array.isArray(body) ? body : [];
  const items = [];
  for (const p of posts) {
    const url = typeof p?.canonical_url === 'string' ? p.canonical_url : '';
    const publishedAt = iso(p?.post_date);
    if (!url || !publishedAt || p?.is_published === false) continue;
    const isFree = (p.audience ?? 'everyone') === 'everyone';
    const html = isFree && p.body_html ? sanitizeHtml(p.body_html) : '';
    items.push({
      id: `substack-post:${url}`,
      source: 'substack-post',
      title: clean(p.title),
      subtitle: clean(p.subtitle) || null,
      text: clean(p.description || p.subtitle || p.truncated_body_text || ''),
      url,
      publishedAt,
      cover: safeUrl(p.cover_image) || null,
      html: html || null,
      full: Boolean(html),
      images: [],
    });
  }
  return items;
}

const SUBSTACK_PROFILE_ID = 576076552;
const SUBSTACK_NOTES = `https://substack.com/api/v1/reader/feed/profile/${SUBSTACK_PROFILE_ID}`;
const X_HANDLE = 'SimpleMoneyRR';
const MAX_ITEMS = 30;
const TTL_MS = 10 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; SimpleMoneyNews/1.0; +https://simplemoneynews.com)';
const WEBSITE_STORIES = 'https://simplemoneynews.com/api/stories';
// Profile page used as the link for stories that were never on Substack. Installed app builds (11 and older)
// only accept x.com / substack.com links; they open notes in their own reader, so this link is only an id.
const PROFILE_URL = 'https://substack.com/@simplemoneynews';

function decode(text) {
  return String(text ?? '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function clean(text) {
  return decode(text)
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function iso(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function parseRss(xml) {
  const items = [];
  for (const block of String(xml).match(/<item>[\s\S]*?<\/item>/g) ?? []) {
    const tag = (name) => block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1] ?? '';
    const url = clean(tag('link'));
    const publishedAt = iso(clean(tag('pubDate')));
    if (!url || !publishedAt) continue;
    const content = block.match(/<content:encoded>([\s\S]*?)<\/content:encoded>/)?.[1] ?? '';
    const html = content ? sanitizeHtml(content.replace(/^\s*<!\[CDATA\[|\]\]>\s*$/g, '')) : '';
    const cover = safeUrl(block.match(/<enclosure[^>]+url="([^"]+)"/)?.[1]);
    items.push({
      id: `substack-post:${url}`,
      source: 'substack-post',
      title: clean(tag('title')),
      subtitle: null,
      text: clean(tag('description')),
      url,
      publishedAt,
      cover: cover || null,
      html: html || null,
      full: Boolean(html),
      images: [],
    });
  }
  return items;
}

/** Some notes lose their line breaks when cross-posted ("investing.Truth:"); restore a break there. */
export function fixRunOns(text) {
  return String(text).replace(/([a-z0-9)%][.!?][”"’]?|[a-z][”"’])(?=[A-Z$])/g, '$1\n');
}

/** Substack notes keep paragraphs in a ProseMirror doc (body_json); plain body can lose line breaks. */
function noteText(c) {
  const doc = c?.body_json;
  if (doc && Array.isArray(doc.content)) {
    const walk = (node) =>
      node?.type === 'text' ? node.text ?? '' : node?.type === 'hard_break' ? '\n' : (node?.content ?? []).map(walk).join('');
    const paragraphs = doc.content.map(walk).map((t) => t.trim()).filter(Boolean);
    if (paragraphs.length) return fixRunOns(paragraphs.join('\n\n'));
  }
  return fixRunOns(clean(c?.body));
}

export function parseSubstackNotes(body) {
  const items = [];
  for (const entry of body?.items ?? []) {
    const c = entry?.comment;
    if (entry?.type !== 'comment' || entry?.context?.type !== 'note' || !c) continue;
    if (c.user_id !== SUBSTACK_PROFILE_ID || c.restacked) continue;
    const text = noteText(c);
    const publishedAt = iso(c.date);
    const images = (Array.isArray(c.attachments) ? c.attachments : [])
      .filter((a) => a?.type === 'image')
      .map((a) => safeUrl(a.imageUrl ?? a.image_url ?? a.url))
      .filter(Boolean)
      .slice(0, 4);
    if ((!text && !images.length) || !publishedAt) continue;
    items.push({
      id: `substack-note:${c.id}`,
      source: 'substack-note',
      title: null,
      text,
      url: `https://substack.com/@simplemoneyrr/note/c-${c.id}`,
      publishedAt,
      html: null,
      full: true,
      images,
    });
  }
  return items;
}

/**
 * Website store records -> /news items. Installed app builds only accept source x | substack-post | substack-note and
 * x.com / substack.com links, so by default every website story is sent as a full "substack-note" (shown whole in the
 * app's own reader). Stories that were on Substack keep their note URL and id (so push "seen" ids do not change).
 * With NEWS_WEBSITE_LINKS=1 (once every installed build accepts it) items use source "website" and the website URL.
 */
export function parseWebsiteStories(body, { websiteLinks = false } = {}) {
  const items = [];
  for (const r of Array.isArray(body?.stories) ? body.stories : []) {
    const id = typeof r?.id === 'string' ? r.id : '';
    const publishedAt = iso(r?.publishedAt);
    if (!id || !publishedAt) continue;
    let text;
    if (r.kind === 'brief') text = String(r.text ?? '').trim();
    else {
      const paragraphs = Array.isArray(r.paragraphs) ? r.paragraphs.map((p) => String(p).trim()).filter(Boolean) : [];
      if (!r.headline || !paragraphs.length) continue;
      text = [String(r.headline).trim(), ...paragraphs, ...(r.credit ? [`Photo: ${String(r.credit).trim()}`] : [])].join('\n\n');
    }
    if (!text) continue;
    const substackUrl = typeof r.substackUrl === 'string' && /^https:\/\/substack\.com\//.test(r.substackUrl) ? r.substackUrl : '';
    const webUrl = typeof r.webUrl === 'string' && /^https:\/\/simplemoneynews\.com\//.test(r.webUrl) ? r.webUrl : '';
    const image = safeUrl(r.image);
    const useWeb = websiteLinks && webUrl;
    items.push({
      id: substackUrl ? `substack-note:${id}` : `site:${id}`,
      source: useWeb ? 'website' : 'substack-note',
      title: null,
      text,
      url: useWeb ? webUrl : substackUrl || `${PROFILE_URL}?story=${encodeURIComponent(id)}`,
      webUrl: webUrl || null,
      publishedAt,
      html: null,
      full: true,
      images: image ? [image] : [],
    });
  }
  return items;
}

function xItem(id, text, createdAt) {
  const publishedAt = iso(createdAt);
  if (!id || !publishedAt) return null;
  return {
    id: `x:${id}`,
    source: 'x',
    title: null,
    text: clean(text).replace(/\s*https:\/\/t\.co\/\w+$/, ''),
    url: `https://x.com/${X_HANDLE}/status/${id}`,
    publishedAt,
  };
}

/** Parses X's public embed timeline page (__NEXT_DATA__). */
export function parseSyndication(html) {
  const json = String(html).match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
  if (!json) return null;
  let data;
  try {
    data = JSON.parse(json);
  } catch {
    return null;
  }
  const entries = data?.props?.pageProps?.timeline?.entries ?? [];
  const items = [];
  for (const entry of entries) {
    const t = entry?.content?.tweet;
    if (!t || t.retweeted_status || t.in_reply_to_status_id_str) continue;
    const item = xItem(t.id_str, t.full_text ?? t.text, t.created_at);
    if (item) items.push(item);
  }
  return items;
}

async function getText(url, fetchImpl, headers = {}) {
  const res = await fetchImpl(url, { headers: { 'User-Agent': UA, ...headers }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

let xUserId = null;
async function loadXApi(token, fetchImpl) {
  const auth = { Authorization: `Bearer ${token}` };
  if (!xUserId) {
    const user = JSON.parse(await getText(`https://api.x.com/2/users/by/username/${X_HANDLE}`, fetchImpl, auth));
    xUserId = user?.data?.id;
    if (!xUserId) throw new Error('X user not found');
  }
  const body = JSON.parse(
    await getText(
      `https://api.x.com/2/users/${xUserId}/tweets?max_results=10&exclude=replies,retweets&tweet.fields=created_at`,
      fetchImpl,
      auth,
    ),
  );
  return (body?.data ?? []).map((t) => xItem(t.id, t.text, t.created_at)).filter(Boolean);
}

async function loadX(env, fetchImpl) {
  if (env.X_BEARER_TOKEN) return { items: await loadXApi(env.X_BEARER_TOKEN, fetchImpl), via: 'x-api' };
  const html = await getText(`https://syndication.twitter.com/srv/timeline-profile/screen-name/${X_HANDLE}`, fetchImpl);
  const items = parseSyndication(html);
  if (!items) throw new Error('X embed timeline unavailable');
  return { items, via: 'x-embed' };
}

export function mergeItems(lists) {
  const seen = new Set();
  const all = [];
  for (const item of lists.flat()) {
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    all.push(item);
  }
  all.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
  return all.slice(0, MAX_ITEMS);
}

export function createNews({ fetchImpl = fetch, env = process.env, now = () => Date.now() } = {}) {
  let cache = null;
  let pending = null;
  // Remember the last good result per source so one failing source never empties the feed.
  const lastGood = { x: [], website: [] };
  const websiteLinks = env.NEWS_WEBSITE_LINKS === '1';

  async function refresh() {
    const [x, website] = await Promise.allSettled([
      loadX(env, fetchImpl),
      getText(WEBSITE_STORIES, fetchImpl, { Accept: 'application/json' }).then((text) => {
        const items = parseWebsiteStories(JSON.parse(text), { websiteLinks });
        if (!items.length) throw new Error('no website stories');
        return items;
      }),
    ]);
    if (x.status === 'fulfilled') lastGood.x = x.value.items;
    if (website.status === 'fulfilled') lastGood.website = website.value;
    const body = {
      items: mergeItems([lastGood.x, lastGood.website]),
      sources: {
        x: x.status === 'fulfilled' ? x.value.via : 'unavailable',
        website: website.status === 'fulfilled' ? 'ok' : 'unavailable',
      },
      links: LINKS,
      updatedAt: new Date(now()).toISOString(),
    };
    cache = { at: now(), body };
    return body;
  }

  return async function getNews() {
    if (cache && now() - cache.at < TTL_MS) return cache.body;
    if (!pending) pending = refresh().finally(() => (pending = null));
    if (cache) {
      // Serve the stale copy immediately; the refresh finishes in the background.
      pending.catch(() => undefined);
      return cache.body;
    }
    return pending;
  };
}
