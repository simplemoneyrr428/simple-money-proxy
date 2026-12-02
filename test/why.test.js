import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';

import { changePct, createAlerts, createStore, moveMessage, normalizeDevice } from '../alerts.js';
import { createHandler } from '../index.js';

const TOKEN = 'ExponentPushToken[abcdefghijklmnop]';
const q = { symbol: 'NVDA', price: 104.26, previousClose: 100 };

describe('why feature retracted', () => {
  it('big-move alerts are the pre-why wording, with no news line', () => {
    const msg = moveMessage(q, changePct(q));
    assert.equal(msg.title, 'NVDA up +4.3% today');
    assert.equal(
      msg.body,
      'NVDA is at $104.26, up from $100.00 at the last close. Indicative price, not financial advice.',
    );
    assert.equal(msg.body.includes('In the news'), false);
    assert.equal(moveMessage.length, 2);
  });

  it('checkMoves does not attach a news reason even if one is offered', async () => {
    const store = await createStore('');
    await store.putDevice(normalizeDevice({ token: TOKEN, symbols: ['NVDA'], moves: true, pro: true }));
    const sent = [];
    const fetchImpl = async (_u, init) => {
      sent.push(...JSON.parse(init.body));
      return new Response(JSON.stringify({ data: sent.map(() => ({ status: 'ok' })) }));
    };
    const alerts = createAlerts({
      store,
      getNews: async () => ({ items: [] }),
      loadQuotes: async () => [q],
      getReason: async () => '“should never appear” (axios.com)',
      fetchImpl,
      now: () => new Date('2026-11-30T15:00:00Z'),
    });
    assert.equal((await alerts.checkMoves()).sent, 1);
    assert.equal(sent[0].body.includes('In the news'), false);
    assert.equal(sent[0].body.includes('should never appear'), false);
  });

  it('/why is not a public route (404); other routes still work', async () => {
    const handler = createHandler({
      token: 'k',
      proxyToken: 'gate',
      fetchImpl: async (url) => {
        if (url.includes('/iex?')) return new Response(JSON.stringify([]), { status: 200 });
        return new Response(JSON.stringify({ name: 'NVIDIA Corp' }), { status: 200 });
      },
    });
    const server = createServer((req, res) => void handler(req, res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
      const base = `http://127.0.0.1:${port}`;
      const headers = { Authorization: 'Bearer gate' };
      const missing = await fetch(`${base}/why?ticker=NVDA`, { headers });
      assert.equal(missing.status, 404);
      const body = await missing.json().catch(() => ({}));
      const blob = JSON.stringify(body);
      assert.equal(/headline|In the news|axios|tiingo\/news/i.test(blob), false);
      assert.equal((await fetch(`${base}/health`, { headers })).status, 200);
      assert.equal((await fetch(`${base}/quotes?symbols=AAPL`, { headers })).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
