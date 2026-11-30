// News feed for the app: Substack posts + Substack notes, plus @SimpleMoneyRR X posts when available.
// X posts come from the official X API when X_BEARER_TOKEN is set (paid, pay-per-use); otherwise from
// X's public embed (syndication) timeline on a best-effort basis, which is often rate-limited.
export const LINKS = {
  x: 'https://x.com/SimpleMoneyRR',
  substack: 'https://simplemoneyrr.substack.com',
};
const SUBSTACK_FEED = 'https://simplemoneyrr.substack.com/feed';
const SUBSTACK_PROFILE_ID = 576076552;
const SUBSTACK_NOTES = `https://substack.com/api/v1/reader/feed/profile/${SUBSTACK_PROFILE_ID}`;
const X_HANDLE = 'SimpleMoneyRR';
const MAX_ITEMS = 30;
const TTL_MS = 10 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; SimpleMoneyNews/1.0; +https://simplemoneyrr.substack.com)';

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
    items.push({
      id: `substack-post:${url}`,
      source: 'substack-post',
      title: clean(tag('title')),
      text: clean(tag('description')),
      url,
      publishedAt,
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
    if (!text || !publishedAt) continue;
    items.push({
      id: `substack-note:${c.id}`,
      source: 'substack-note',
      title: null,
      text,
      url: `https://substack.com/@simplemoneyrr/note/c-${c.id}`,
      publishedAt,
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
  const lastGood = { x: [], posts: [], notes: [] };

  async function refresh() {
    const [x, posts, notes] = await Promise.allSettled([
      loadX(env, fetchImpl),
      getText(SUBSTACK_FEED, fetchImpl).then(parseRss),
      getText(SUBSTACK_NOTES, fetchImpl).then((text) => parseSubstackNotes(JSON.parse(text))),
    ]);
    if (x.status === 'fulfilled') lastGood.x = x.value.items;
    if (posts.status === 'fulfilled') lastGood.posts = posts.value;
    if (notes.status === 'fulfilled') lastGood.notes = notes.value;
    const body = {
      items: mergeItems([lastGood.x, lastGood.posts, lastGood.notes]),
      sources: {
        x: x.status === 'fulfilled' ? x.value.via : 'unavailable',
        substackPosts: posts.status === 'fulfilled' ? 'ok' : 'unavailable',
        substackNotes: notes.status === 'fulfilled' ? 'ok' : 'unavailable',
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
