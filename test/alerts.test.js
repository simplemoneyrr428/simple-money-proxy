import assert from 'node:assert/strict';
import { test } from 'node:test';

import { changePct, createAlerts, createStore, marketSession, moveMessage, normalizeDevice } from '../alerts.js';

const TOKEN = 'ExponentPushToken[abcdefghijklmnop]';

test('device validation keeps only safe fields', () => {
  assert.equal(normalizeDevice({ token: 'nope' }), null);
  const d = normalizeDevice({ token: TOKEN, symbols: ['aapl', 'AAPL', 'bad!'], moves: true, pro: true, email: 'x@y.z' });
  assert.deepEqual(d.symbols, ['AAPL']);
  assert.equal(d.posts, true);
  assert.equal('email' in d, false);
});

test('market session is US regular hours on weekdays', () => {
  assert.equal(marketSession(new Date('2026-11-30T15:00:00Z')).open, true); // Mon 10:00 ET
  assert.equal(marketSession(new Date('2026-11-30T21:30:00Z')).open, false); // 16:30 ET
  assert.equal(marketSession(new Date('2026-11-29T15:00:00Z')).open, false); // Sunday
  assert.equal(marketSession(new Date('2026-11-30T15:00:00Z')).day, '2026-11-30');
});

test('move message', () => {
  const q = { symbol: 'NVDA', price: 103.5, previousClose: 100 };
  const pct = changePct(q);
  assert.equal(moveMessage(q, pct).title, 'NVDA up +3.5% today');
});

function fakeExpo() {
  const sent = [];
  const fetchImpl = async (_url, init) => {
    const msgs = JSON.parse(init.body);
    sent.push(...msgs);
    return new Response(JSON.stringify({ data: msgs.map(() => ({ status: 'ok' })) }));
  };
  return { sent, fetchImpl };
}

test('news alerts: baseline first, then one push per new item', async () => {
  const store = await createStore('');
  await store.putDevice(normalizeDevice({ token: TOKEN, posts: true }));
  const now = new Date('2026-11-30T15:00:00Z');
  let items = [{ id: 'a', source: 'substack-note', text: 'old', url: 'https://substack.com/a', publishedAt: '2026-11-30T14:00:00Z' }];
  const expo = fakeExpo();
  const alerts = createAlerts({ store, getNews: async () => ({ items }), loadQuotes: async () => [], fetchImpl: expo.fetchImpl, now: () => now });
  assert.equal((await alerts.checkNews()).baseline, true);
  items = [{ id: 'b', source: 'substack-note', text: 'Be the house', url: 'https://substack.com/b', publishedAt: '2026-11-30T14:59:00Z' }, ...items];
  assert.equal((await alerts.checkNews()).sent, 1);
  assert.equal(expo.sent[0].data.url, 'https://substack.com/b');
  assert.equal((await alerts.checkNews()).sent, 0);
});

test('move alerts: Pro only, threshold, once per stock per day, market hours', async () => {
  const store = await createStore('');
  await store.putDevice(normalizeDevice({ token: TOKEN, symbols: ['NVDA', 'AAPL'], moves: true, pro: true }));
  await store.putDevice(normalizeDevice({ token: 'ExponentPushToken[freefreefreefree]', symbols: ['NVDA'], moves: true, pro: false }));
  const expo = fakeExpo();
  let now = new Date('2026-11-30T15:00:00Z');
  const loadQuotes = async () => [
    { symbol: 'NVDA', price: 96, previousClose: 100 },
    { symbol: 'AAPL', price: 101, previousClose: 100 },
  ];
  const alerts = createAlerts({ store, getNews: async () => ({ items: [] }), loadQuotes, fetchImpl: expo.fetchImpl, now: () => now });
  assert.equal((await alerts.checkMoves()).sent, 1);
  assert.equal(expo.sent[0].data.symbol, 'NVDA');
  assert.equal(expo.sent[0].to, TOKEN);
  assert.equal((await alerts.checkMoves()).sent, 0);
  now = new Date('2026-11-30T22:00:00Z');
  assert.equal((await alerts.checkMoves()).closed, true);
});
