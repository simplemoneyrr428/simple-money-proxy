import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createNews, mergeItems, parseRss, parseSubstackNotes, parseSyndication } from '../news.js';

const rss = `<rss><channel><item><title><![CDATA[Hello &amp; welcome]]></title><link>https://simplemoneyrr.substack.com/p/hi</link><pubDate>Sun, 29 Nov 2026 07:58:55 GMT</pubDate><description><![CDATA[First post]]></description></item></channel></rss>`;
const notes = { items: [
  { type: 'comment', context: { type: 'note' }, comment: { id: 5, user_id: 576076552, body: 'Be the house.', date: '2026-11-30T17:58:30Z', restacked: false } },
  { type: 'comment', context: { type: 'note' }, comment: { id: 6, user_id: 1, body: 'Someone else', date: '2026-11-30T18:00:00Z' } },
] };
const synd = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { timeline: { entries: [
  { content: { tweet: { id_str: '42', full_text: 'Hi from X https://t.co/abc', created_at: 'Mon Nov 30 18:00:00 +0000 2026' } } },
  { content: { tweet: { id_str: '43', full_text: 'reply', created_at: 'Mon Nov 30 18:00:00 +0000 2026', in_reply_to_status_id_str: '1' } } },
] } } } })}</script>`;

test('parses Substack posts, notes and X embed posts', () => {
  const posts = parseRss(rss);
  assert.equal(posts[0].title, 'Hello & welcome');
  const ns = parseSubstackNotes(notes);
  assert.equal(ns.length, 1);
  assert.equal(ns[0].url, 'https://substack.com/@simplemoneyrr/note/c-5');
  const xs = parseSyndication(synd);
  assert.equal(xs.length, 1);
  assert.equal(xs[0].text, 'Hi from X');
  assert.equal(xs[0].url, 'https://x.com/SimpleMoneyRR/status/42');
  const merged = mergeItems([xs, posts, ns]);
  assert.deepEqual(merged.map((i) => i.source), ['x', 'substack-note', 'substack-post']);
});

test('feed survives a failing X source and caches', async () => {
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (url.includes('syndication')) return new Response('Rate limit exceeded', { status: 429 });
    if (url.includes('/api/v1/posts')) return new Response('nope', { status: 404 });
    if (url.endsWith('/feed')) return new Response(rss);
    return new Response(JSON.stringify(notes));
  };
  const getNews = createNews({ fetchImpl, env: {} });
  const first = await getNews();
  assert.equal(first.sources.x, 'unavailable');
  assert.equal(first.items.length, 2);
  await getNews();
  assert.equal(calls, 4); // x, posts API (falls back), RSS, notes
});

test('restores lost line breaks in notes', async () => {
  const { fixRunOns } = await import('../news.js');
  assert.equal(fixRunOns('Myth: big money.Truth: a habit.$50 a month.'), 'Myth: big money.\nTruth: a habit.\n$50 a month.');
  assert.equal(fixRunOns('U.S. stocks rose 1.5% today.'), 'U.S. stocks rose 1.5% today.');
});

test('sanitizes post HTML and parses the posts API', async () => {
  const { sanitizeHtml, parsePostsApi } = await import('../news.js');
  const dirty = '<p onclick="x()">Hi <a href="javascript:alert(1)">bad</a> <a href="https://x.com/a">ok</a></p><script>alert(1)</script><iframe src="https://e.com"></iframe><img src="https://cdn/a.png" onerror="x"><div class="subscription-widget-wrap"><div class="subscription-widget">Subscribe</div></div>';
  const clean = sanitizeHtml(dirty);
  assert.equal(clean.includes('script'), false);
  assert.equal(clean.includes('onclick'), false);
  assert.equal(clean.includes('javascript'), false);
  assert.equal(clean.includes('iframe'), false);
  assert.ok(clean.includes('<a href="https://x.com/a">ok</a>'));
  assert.ok(clean.includes('<img src="https://cdn/a.png" alt="">'));
  const items = parsePostsApi({ posts: [
    { canonical_url: 'https://simplemoneyrr.substack.com/p/a', post_date: '2026-11-29T08:00:00Z', title: 'A', audience: 'everyone', body_html: '<p>Full</p>' },
    { canonical_url: 'https://simplemoneyrr.substack.com/p/b', post_date: '2026-11-28T08:00:00Z', title: 'B', audience: 'only_paid', body_html: '<p>Teaser</p>', description: 'Preview' },
  ] });
  assert.equal(items[0].full, true);
  assert.equal(items[0].html, '<p>Full</p>');
  assert.equal(items[1].full, false);
  assert.equal(items[1].html, null);
});
