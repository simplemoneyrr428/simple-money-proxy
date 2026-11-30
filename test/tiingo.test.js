import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { describe, it } from 'node:test';

import { createHandler } from '../index.js';
import { barsToPoints, parseIexQuotes, parseUpstreamMessage, quoteFromIexRow } from '../tiingo.js';

const IEX_ROW = {
  ticker: 'aapl',
  timestamp: '2026-11-25T15:00:00.000Z',
  last: 99,
  tngoLast: 10.5,
  prevClose: 10,
  open: 10.1,
  high: 10.8,
  low: 9.9,
  mid: 10.4,
  volume: 1200,
};

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

async function withServer(handler, run) {
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await run(port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

describe('Tiingo indicative prices', () => {
  it('uses tngoLast and ignores the IEX last sale', () => {
    const quote = quoteFromIexRow(IEX_ROW);
    assert.equal(quote.price, 10.5);
    assert.equal(quote.symbol, 'AAPL');
    assert.equal(quote.priceKind, 'indicative');
    assert.equal(quoteFromIexRow({ ...IEX_ROW, tngoLast: null, mid: null, last: 99 }), null);
    assert.equal(quoteFromIexRow({ ...IEX_ROW, tngoLast: null }).price, 10.4);
  });

  it('reads a reference-price websocket update and skips a last-sale trade', () => {
    const reference = parseUpstreamMessage(
      JSON.stringify({ messageType: 'A', service: 'iex', data: ['2026-11-25T15:00:00.000Z', 'msft', 20.25] }),
    );
    assert.deepEqual(reference, [{ symbol: 'MSFT', price: 20.25, updatedAt: Date.parse('2026-11-25T15:00:00.000Z') }]);
    const trade = parseUpstreamMessage(
      JSON.stringify({
        messageType: 'A',
        data: ['T', '2026-11-25T15:00:00.000Z', 1, 'aapl', null, null, null, null, null, 50, 10, 0, 0, 0, 0, 0],
      }),
    );
    assert.deepEqual(trade, []);
    const quote = parseUpstreamMessage(
      JSON.stringify({
        messageType: 'A',
        data: ['Q', '2026-11-25T15:00:00.000Z', 1, 'nvda', 10, 19.5, 20, 20.5, 12, null, null, 0, 0, 0, null, null],
      }),
    );
    assert.equal(quote[0].price, 20);
    assert.equal(quote[0].symbol, 'NVDA');
  });

  it('keeps the latest intraday session and adjusted daily closes', () => {
    const intraday = barsToPoints(
      [
        { date: '2026-11-24T14:30:00.000Z', close: 1 },
        { date: '2026-11-25T14:30:00.000Z', close: 2 },
        { date: '2026-11-25T14:35:00.000Z', close: 3 },
      ],
      { latestDayOnly: true },
    );
    assert.deepEqual(
      intraday.map((point) => point.price),
      [2, 3],
    );
    const daily = barsToPoints([{ date: '2026-01-02T00:00:00.000Z', close: 10, adjClose: 8 }], { adjusted: true });
    assert.equal(daily[0].price, 8);
  });
});

describe('proxy HTTP', () => {
  it('serves the derived quote and does not put the Tiingo key in the URL or the response', async () => {
    const seen = [];
    const handler = createHandler({
      token: 'tiingo-secret',
      proxyToken: 'gate',
      fetchImpl: async (url, init) => {
        seen.push({ url, authorization: init.headers.Authorization });
        assert.equal(url.includes('tiingo-secret'), false);
        assert.equal(init.headers.Authorization, 'Token tiingo-secret');
        if (url.includes('/iex?')) return jsonResponse(200, [IEX_ROW]);
        if (url.includes('/tiingo/daily/aapl/prices')) {
          return jsonResponse(200, [
            { date: '2026-10-01T00:00:00.000Z', close: 9, adjClose: 8.5 },
            { date: '2026-11-25T00:00:00.000Z', close: 11, adjClose: 10.5 },
          ]);
        }
        if (url.includes('/tiingo/daily/aapl')) return jsonResponse(200, { name: 'Apple Inc', exchangeCode: 'NASDAQ' });
        return jsonResponse(404, { detail: 'Not found' });
      },
    });

    await withServer(handler, async (port) => {
      const denied = await fetch(`http://127.0.0.1:${port}/quotes?symbols=AAPL`);
      assert.equal(denied.status, 401);

      const headers = { Authorization: 'Bearer gate' };
      const quotes = await fetch(`http://127.0.0.1:${port}/quotes?symbols=AAPL`, { headers });
      const body = await quotes.json();
      assert.equal(quotes.status, 200);
      assert.equal(body.quotes[0].price, 10.5);
      assert.equal(JSON.stringify(body).includes('99'), false);
      assert.equal(JSON.stringify(body).includes('tiingo-secret'), false);

      const chart = await fetch(`http://127.0.0.1:${port}/chart?symbol=AAPL&range=1Y`, { headers });
      const chartBody = await chart.json();
      assert.equal(chart.status, 200);
      assert.deepEqual(
        chartBody.points.map((point) => point.price),
        [8.5, 10.5],
      );

      const profile = await fetch(`http://127.0.0.1:${port}/profile?symbol=AAPL`, { headers });
      assert.deepEqual(await profile.json(), { name: 'Apple Inc', exchange: 'NASDAQ' });
    });

    assert.equal(seen.length, 3);
    assert.equal(parseIexQuotes([IEX_ROW])[0].price, 10.5);
  });
});
