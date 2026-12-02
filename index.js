import { createServer } from 'node:http';
import { PRIVACY_HTML, SUPPORT_HTML } from './pages.js';
import { createNews } from './news.js';
import { createWhy } from './why.js';
import { createAlerts, createStore, normalizeDevice, validToken } from './alerts.js';
import { pathToFileURL } from 'node:url';

import { WebSocket, WebSocketServer } from 'ws';

import {
  barsToPoints,
  chartCaption,
  chartQuery,
  parseIexQuotes,
  parseUpstreamMessage,
  profileFromMeta,
  TiingoError,
  tiingoGet,
} from './tiingo.js';

const SYMBOL = /^[A-Z]{1,5}(?:\.[A-Z])?$/;
const MAX_SYMBOLS = 30;

export function normalizeSymbols(value) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(',');
  const symbols = [];
  for (const item of raw) {
    const symbol = String(item).trim().toUpperCase();
    if (!SYMBOL.test(symbol) || symbols.includes(symbol)) continue;
    symbols.push(symbol);
    if (symbols.length >= MAX_SYMBOLS) break;
  }
  return symbols;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function presentedToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice('Bearer '.length).trim();
  const url = new URL(req.url || '/', 'http://localhost');
  return url.searchParams.get('access_token') || '';
}

function allowed(req, proxyToken) {
  if (!proxyToken) return true;
  return presentedToken(req) === proxyToken;
}

async function readJson(req, limit = 8192) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    return null;
  }
}

async function loadQuotes(symbols, deps) {
  try {
    const body = await tiingoGet(`/iex?tickers=${symbols.map((symbol) => symbol.toLowerCase()).join(',')}`, deps);
    return parseIexQuotes(body);
  } catch (error) {
    if (error instanceof TiingoError && error.status === 404) return [];
    throw error;
  }
}

async function loadChart(symbol, range, deps) {
  const query = chartQuery(range);
  const ticker = symbol.toLowerCase();
  try {
    if (query.kind === 'intraday') {
      const body = await tiingoGet(
        `/iex/${encodeURIComponent(ticker)}/prices?startDate=${query.startDate}&resampleFreq=${query.resampleFreq}&columns=open,high,low,close`,
        deps,
      );
      return { points: barsToPoints(body, { latestDayOnly: true }), caption: chartCaption(range) };
    }
    const body = await tiingoGet(`/tiingo/daily/${encodeURIComponent(ticker)}/prices?startDate=${query.startDate}`, deps);
    return { points: barsToPoints(body, { adjusted: true }), caption: chartCaption(range) };
  } catch (error) {
    if (error instanceof TiingoError && error.status === 404) return { points: [], caption: chartCaption(range) };
    throw error;
  }
}

export function createHub({ token, WebSocketImpl = WebSocket } = {}) {
  const clients = new Set();
  let upstream = null;
  let generation = 0;
  let subscribed = '';
  let retry = 0;
  let timer = null;

  function wanted() {
    const set = new Set();
    for (const client of clients) {
      for (const symbol of client.symbols) set.add(symbol);
    }
    return [...set].sort();
  }

  function broadcast(tick) {
    const payload = JSON.stringify({ type: 'tick', symbol: tick.symbol, price: tick.price, updatedAt: tick.updatedAt });
    for (const client of clients) {
      if (client.symbols.includes(tick.symbol)) client.send(payload);
    }
  }

  function connect() {
    const symbols = wanted();
    if (symbols.length === 0 || !token) return;
    const gen = generation;
    const socket = new WebSocketImpl('wss://api.tiingo.com/iex');
    upstream = socket;
    socket.on('open', () => {
      if (gen !== generation) return;
      retry = 0;
      subscribed = symbols.join(',');
      socket.send(
        JSON.stringify({
          eventName: 'subscribe',
          authorization: token,
          eventData: { thresholdLevel: 6, tickers: symbols.map((symbol) => symbol.toLowerCase()) },
        }),
      );
    });
    socket.on('message', (data) => {
      if (gen !== generation) return;
      const raw = typeof data === 'string' ? data : data.toString();
      for (const tick of parseUpstreamMessage(raw)) broadcast(tick);
    });
    socket.on('error', () => {
      socket.close();
    });
    socket.on('close', () => {
      if (gen !== generation) return;
      upstream = null;
      if (wanted().length === 0) return;
      const delay = Math.min(30_000, 1000 * 2 ** retry);
      retry += 1;
      timer = setTimeout(connect, delay);
    });
  }

  function resync() {
    const next = wanted().join(',');
    if (next === subscribed && upstream && upstream.readyState === 1) return;
    generation += 1;
    subscribed = '';
    if (timer) clearTimeout(timer);
    if (upstream) {
      const old = upstream;
      upstream = null;
      old.close();
    }
    if (next) connect();
  }

  return {
    add(client) {
      clients.add(client);
      resync();
    },
    remove(client) {
      clients.delete(client);
      resync();
    },
    resync,
    stop() {
      generation += 1;
      if (timer) clearTimeout(timer);
      upstream?.close();
      upstream = null;
      clients.clear();
    },
  };
}

export function createHandler(deps) {
  const { proxyToken = '' } = deps;
  return async function handler(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      res.end();
      return;
    }
    const url = new URL(req.url || '/', 'http://localhost');
    const publicPage = { '/privacy': PRIVACY_HTML, '/support': SUPPORT_HTML }[url.pathname.replace(/\/$/, '')];
    if (req.method === 'GET' && publicPage) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      res.end(publicPage);
      return;
    }
    if (!allowed(req, proxyToken)) {
      sendJson(res, 401, { error: 'The price server refused the request.' });
      return;
    }
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/news') {
        const getNews = deps.news ?? (deps.news = createNews({ fetchImpl: deps.fetchImpl ?? fetch }));
        res.writeHead(200, { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=120' });
        res.end(JSON.stringify(await getNews()));
        return;
      }
      if (req.method === 'POST' && url.pathname.startsWith('/devices')) {
        if (!deps.alerts) {
          sendJson(res, 503, { error: 'Alerts are not available right now.' });
          return;
        }
        const { store, alerts } = await deps.alerts;
        const body = await readJson(req).catch(() => null);
        if (url.pathname === '/devices') {
          const device = normalizeDevice(body);
          if (!device) {
            sendJson(res, 400, { error: 'Send a valid push token.' });
            return;
          }
          if (!device.posts && !device.moves) await store.deleteDevice(device.token);
          else await store.putDevice(device);
          sendJson(res, 200, { ok: true, posts: device.posts, moves: device.moves && device.pro });
          return;
        }
        if (url.pathname === '/devices/remove' && validToken(body?.token)) {
          await store.deleteDevice(body.token);
          sendJson(res, 200, { ok: true });
          return;
        }
        if (url.pathname === '/devices/test' && validToken(body?.token)) {
          const result = await alerts.testPush(body.token);
          sendJson(res, result.ok ? 200 : 400, result);
          return;
        }
        sendJson(res, 400, { error: 'Send a valid push token.' });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/quotes') {
        const symbols = normalizeSymbols(url.searchParams.get('symbols'));
        if (symbols.length === 0) {
          sendJson(res, 400, { error: 'Name at least one ticker.' });
          return;
        }
        sendJson(res, 200, { quotes: await loadQuotes(symbols, deps) });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/chart') {
        const [symbol] = normalizeSymbols(url.searchParams.get('symbol'));
        const range = url.searchParams.get('range');
        if (!symbol || (range !== '1D' && range !== '1M' && range !== '1Y')) {
          sendJson(res, 400, { error: 'Use a ticker and a range of 1D, 1M, or 1Y.' });
          return;
        }
        sendJson(res, 200, await loadChart(symbol, range, deps));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/profile') {
        const [symbol] = normalizeSymbols(url.searchParams.get('symbol'));
        if (!symbol) {
          sendJson(res, 400, { error: 'Name a ticker.' });
          return;
        }
        const body = await tiingoGet(`/tiingo/daily/${encodeURIComponent(symbol.toLowerCase())}`, deps);
        sendJson(res, 200, profileFromMeta(body));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/why') {
        const [ticker] = normalizeSymbols(url.searchParams.get('ticker'));
        if (!ticker) {
          sendJson(res, 400, { error: 'Name a ticker.' });
          return;
        }
        const why =
          deps.why ??
          (deps.why = createWhy({
            token: deps.token,
            fetchImpl: deps.fetchImpl ?? fetch,
            loadQuotes: (symbols) => loadQuotes(symbols, deps),
          }));
        sendJson(res, 200, await why.why(ticker));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/stream') {
        const symbols = normalizeSymbols(url.searchParams.get('symbols'));
        if (symbols.length === 0 || !deps.hub) {
          sendJson(res, 400, { error: 'Name at least one ticker.' });
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'Access-Control-Allow-Origin': '*',
        });
        const client = {
          symbols,
          send(payload) {
            res.write(`data: ${payload}\n\n`);
          },
        };
        deps.hub.add(client);
        req.on('close', () => deps.hub.remove(client));
        return;
      }
      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      const status = error instanceof TiingoError && error.status ? error.status : 502;
      const message = error instanceof TiingoError ? error.message : 'The price server could not complete that request.';
      sendJson(res, status === 503 ? 503 : status >= 400 && status < 600 ? status : 502, { error: message });
    }
  };
}

export function start(env = process.env) {
  const token = (env.TIINGO_API_KEY || '').trim();
  const proxyToken = (env.PROXY_TOKEN || '').trim();
  const port = Number(env.PORT) || 8787;
  const hub = createHub({ token });
  const deps = { token, proxyToken, fetchImpl: fetch, hub };
  deps.news = createNews({ fetchImpl: fetch });
  deps.why = createWhy({ token, fetchImpl: fetch, loadQuotes: (symbols) => loadQuotes(symbols, deps) });
  deps.alerts = createStore((env.REDIS_URL || '').trim())
    .catch((error) => {
      console.error('Key Value unavailable, using memory store:', error.message);
      return createStore('');
    })
    .then((store) => {
      const alerts = createAlerts({
        store,
        getNews: deps.news,
        loadQuotes: (symbols) => loadQuotes(symbols, deps),
        getReason: (symbol) => deps.why.reason(symbol),
        accessToken: (env.EXPO_PUSH_ACCESS_TOKEN || '').trim(),
      });
      if (env.ALERTS_DISABLED !== '1') alerts.startPolling();
      console.log(`alerts ready (store: ${store.kind})`);
      return { store, alerts };
    })
    .catch((error) => {
      console.error('alerts unavailable', error.message);
      deps.alerts = null;
      throw error;
    });
  deps.alerts.catch(() => undefined);
  const handler = createHandler(deps);
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/stream') {
      socket.destroy();
      return;
    }
    if (!allowed(req, proxyToken)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client = { symbols: [], send: (payload) => ws.send(payload) };
      hub.add(client);
      ws.on('message', (data) => {
        let message;
        try {
          message = JSON.parse(data.toString());
        } catch {
          return;
        }
        if (message?.type !== 'subscribe') return;
        client.symbols = normalizeSymbols(message.symbols);
        hub.resync();
        ws.send(JSON.stringify({ type: 'subscribed', symbols: client.symbols }));
      });
      ws.on('close', () => hub.remove(client));
    });
  });
  server.listen(port);
  return server;
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun && !process.env.VERCEL) {
  start();
}

const token = (process.env.TIINGO_API_KEY || '').trim();
const proxyToken = (process.env.PROXY_TOKEN || '').trim();
export default createHandler({ token, proxyToken, fetchImpl: fetch, hub: createHub({ token }) });
