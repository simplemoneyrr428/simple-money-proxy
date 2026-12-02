import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';

import { changePct, createAlerts, createStore, moveMessage, normalizeDevice } from '../alerts.js';
import { createHandler } from '../index.js';
import { createWhy, NO_NEWS, nameKey, pickHeadlines, reasonLine, summarize, WHY_TTL_MS } from '../why.js';

const NOW = Date.parse('2026-12-02T18:00:00Z');
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();

const ROWS = [
  { title: 'Nvidia raises its sales outlook for the quarter', source: 'reuters.com', publishedDate: ago(2), tickers: ['nvda'], url: 'https://reuters.com/a' },
  { title: 'Nvidia raises its sales outlook for the quarter!', source: 'aol.com', publishedDate: ago(1), tickers: ['nvda'] }, // duplicate title
  { title: 'Chip stocks climb as traders eye rate cuts', source: 'cnbc.com', publishedDate: ago(3), tickers: ['nvda', 'amd', 'avgo', 'intc'] },
  { title: '25 stocks to watch this week', source: 'spam.example', publishedDate: ago(1), tickers: Array.from({ length: 25 }, (_, i) => `t${i}`) },
  { title: 'Old Nvidia story', source: 'old.example', publishedDate: ago(60), tickers: ['nvda'] },
  { title: 'Nvidia javascript:alert', source: 'x.example', publishedDate: ago(4), tickers: ['nvda'], url: 'javascript:alert(1)' },
  { title: '   ', source: 'blank.example', publishedDate: ago(1), tickers: ['nvda'] },
];

describe('why: picking headlines', () => {
  it('finds the company key word', () => {
    assert.equal(nameKey('NVIDIA Corp'), 'nvidia');
    assert.equal(nameKey('A Co'), '');
  });

  it('drops duplicates, old items, big roundups, bad URLs; ranks specific stories first', () => {
    const picks = pickHeadlines(ROWS, { ticker: 'NVDA', name: 'NVIDIA Corp', now: NOW });
    assert.equal(picks[0].title, 'Nvidia raises its sales outlook for the quarter');
    assert.equal(picks[0].source, 'reuters.com');
    assert.equal(picks[0].url, 'https://reuters.com/a');
    const titles = picks.map((p) => p.title);
    assert.equal(titles.filter((t) => t.startsWith('Nvidia raises')).length, 1);
    assert.ok(!titles.some((t) => t.includes('25 stocks')));
    assert.ok(!titles.some((t) => t.includes('Old Nvidia')));
    assert.equal(picks.find((p) => p.title.includes('javascript')).url, undefined);
    assert.ok(picks.length <= 3);
  });

  it('returns nothing for empty or junk input', () => {
    assert.deepEqual(pickHeadlines(null, { ticker: 'NVDA', name: '', now: NOW }), []);
    assert.deepEqual(pickHeadlines([{ title: 5 }, null], { ticker: 'NVDA', name: '', now: NOW }), []);
  });
});

describe('why: plain-English text', () => {
  const headlines = pickHeadlines(ROWS, { ticker: 'NVDA', name: 'NVIDIA Corp', now: NOW });

  it('restates the real headlines and the move without claiming a cause', () => {
    const text = summarize({ ticker: 'NVDA', headlines, changePercent: 4.26 });
    assert.match(text, /^NVDA is up 4\.3% today, and the top headline is “Nvidia raises its sales outlook for the quarter” \(reuters\.com\)\./);
    assert.match(text, /Also in the news: “/);
    assert.ok(!/because|caused|due to|drove/i.test(text));
    assert.match(summarize({ ticker: 'AMD', headlines: headlines.slice(0, 1), changePercent: -3.04 }), /^AMD is down 3\.0% today/);
    assert.match(summarize({ ticker: 'AMD', headlines: headlines.slice(0, 1), changePercent: null }), /^The top headline on AMD today is /);
  });

  it('says so when there is no news', () => {
    assert.equal(summarize({ ticker: 'NVDA', headlines: [], changePercent: 5 }), NO_NEWS);
    assert.equal(NO_NEWS, "No clear news found for today's move.");
    assert.equal(reasonLine([]), null);
  });

  it('makes a short one-line reason', () => {
    const line = reasonLine([{ title: 'x'.repeat(200), source: 'a.com', publishedAt: ago(1) }]);
    assert.ok(line.length < 110);
    assert.match(line, /…” \(a\.com\)$/);
  });
});

function newsFetch(counter, { rows = ROWS, fail = false } = {}) {
  return async (url, init) => {
    assert.equal(init.headers.Authorization, 'Token k');
    assert.equal(url.includes('k&') || url.includes('token='), false);
    counter.n += 1;
    if (url.includes('/tiingo/news')) {
      if (fail) return new Response('nope', { status: 500 });
      return new Response(JSON.stringify(rows), { status: 200 });
    }
    return new Response(JSON.stringify({ name: 'NVIDIA Corp' }), { status: 200 });
  };
}

describe('why: service', () => {
  it('caches for 15 minutes, then refreshes', async () => {
    const counter = { n: 0 };
    let now = NOW;
    const why = createWhy({
      token: 'k',
      fetchImpl: newsFetch(counter),
      loadQuotes: async () => [{ symbol: 'NVDA', price: 104.26, previousClose: 100 }],
      now: () => now,
    });
    const first = await why.why('NVDA');
    assert.equal(first.kind, 'headlines');
    assert.equal(first.changePercent, 4.26);
    assert.match(first.summary, /up 4\.3%/);
    const calls = counter.n;
    await why.why('NVDA');
    assert.equal(counter.n, calls);
    now += WHY_TTL_MS + 1;
    await why.why('NVDA');
    assert.ok(counter.n > calls);
  });

  it('reports "no clear news" and still works when the quote lookup fails', async () => {
    const why = createWhy({
      token: 'k',
      fetchImpl: newsFetch({ n: 0 }, { rows: [] }),
      loadQuotes: async () => {
        throw new Error('down');
      },
      now: () => NOW,
    });
    const result = await why.why('NVDA');
    assert.equal(result.kind, 'none');
    assert.equal(result.summary, NO_NEWS);
    assert.deepEqual(result.headlines, []);
    assert.equal(result.reason, null);
  });

  it('reason() never throws and returns null when Tiingo fails', async () => {
    const why = createWhy({ token: 'k', fetchImpl: newsFetch({ n: 0 }, { fail: true }), now: () => NOW });
    assert.equal(await why.reason('NVDA'), null);
    await assert.rejects(() => why.why('NVDA'));
  });
});

describe('why: push alert reason', () => {
  const TOKEN = 'ExponentPushToken[abcdefghijklmnop]';
  const q = { symbol: 'NVDA', price: 104.26, previousClose: 100 };

  it('leaves the old message unchanged without a reason and adds one line with it', () => {
    assert.equal(moveMessage(q, 4.26).body, 'NVDA is at $104.26, up from $100.00 at the last close. Indicative price, not financial advice.');
    const body = moveMessage(q, 4.26, '“Nvidia raises outlook” (reuters.com)').body;
    assert.equal(
      body,
      'NVDA is at $104.26, up from $100.00 at the last close. In the news: “Nvidia raises outlook” (reuters.com). Indicative price, not financial advice.',
    );
    assert.equal(changePct(q) > 4, true);
  });

  async function run(getReason) {
    const store = await createStore('');
    await store.putDevice(normalizeDevice({ token: TOKEN, symbols: ['NVDA'], moves: true, pro: true }));
    const sent = [];
    const fetchImpl = async (_u, init) => {
      const msgs = JSON.parse(init.body);
      sent.push(...msgs);
      return new Response(JSON.stringify({ data: msgs.map(() => ({ status: 'ok' })) }));
    };
    const alerts = createAlerts({
      store,
      getNews: async () => ({ items: [] }),
      loadQuotes: async () => [q],
      getReason,
      fetchImpl,
      now: () => new Date('2026-11-30T15:00:00Z'),
    });
    await alerts.checkMoves();
    return sent;
  }

  it('big-move push carries the reason when there is one', async () => {
    const sent = await run(async (symbol) => (symbol === 'NVDA' ? '“Nvidia raises outlook” (reuters.com)' : null));
    assert.equal(sent.length, 1);
    assert.match(sent[0].body, /In the news: “Nvidia raises outlook” \(reuters\.com\)/);
  });

  it('still sends the alert if the reason lookup fails or is empty', async () => {
    for (const getReason of [
      async () => {
        throw new Error('boom');
      },
      async () => null,
    ]) {
      const sent = await run(getReason);
      assert.equal(sent.length, 1);
      assert.ok(!sent[0].body.includes('In the news'));
    }
  });
});

describe('why: HTTP route', () => {
  it('serves /why, validates the ticker, and leaves other routes alone', async () => {
    const handler = createHandler({
      token: 'k',
      proxyToken: 'gate',
      fetchImpl: async (url, init) => {
        if (url.includes('/tiingo/news')) return new Response(JSON.stringify(ROWS), { status: 200 });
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
      assert.equal((await fetch(`${base}/why?ticker=NVDA`)).status, 401);
      assert.equal((await fetch(`${base}/why?ticker=bad!`, { headers })).status, 400);
      const ok = await fetch(`${base}/why?ticker=nvda`, { headers });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.equal(body.ticker, 'NVDA');
      assert.equal(body.kind, 'headlines');
      assert.ok(body.headlines.length >= 1);
      assert.equal(JSON.stringify(body).includes('Token k'), false);
      assert.equal((await fetch(`${base}/health`, { headers })).status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
