// Push alerts for the Simple Money app, sent through the Expo Push Service.
// Stored per device: the anonymous Expo push token, watchlist symbols, two switches and a Pro flag.
// No names, emails, or account data. Devices re-register on every app launch, so the store can be
// rebuilt if the (free, in-memory) Key Value instance ever restarts.

export const MOVE_THRESHOLD_PCT = 3;
const DEVICE_TTL_S = 60 * 24 * 3600; // forget devices that have not opened the app in 60 days
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const TOKEN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,}\]$/;
const SYMBOL = /^[A-Z]{1,5}(?:\.[A-Z])?$/;

export function validToken(value) {
  return typeof value === 'string' && TOKEN.test(value);
}

export function normalizeDevice(body) {
  if (!body || typeof body !== 'object' || !validToken(body.token)) return null;
  const symbols = [];
  for (const raw of Array.isArray(body.symbols) ? body.symbols : []) {
    const s = String(raw).trim().toUpperCase();
    if (SYMBOL.test(s) && !symbols.includes(s)) symbols.push(s);
    if (symbols.length >= 30) break;
  }
  return {
    token: body.token,
    symbols,
    posts: body.posts !== false,
    moves: body.moves === true,
    pro: body.pro === true,
    updatedAt: Date.now(),
  };
}

/** US regular session, Mon–Fri 9:30–16:00 America/New_York (exchange holidays not excluded). */
export function marketSession(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const weekday = !['Sat', 'Sun'].includes(parts.weekday);
  return { open: weekday && minutes >= 570 && minutes < 960, day: `${parts.year}-${parts.month}-${parts.day}` };
}

export function changePct(quote) {
  if (!quote || !(quote.price > 0) || !(quote.previousClose > 0)) return null;
  return ((quote.price - quote.previousClose) / quote.previousClose) * 100;
}

export function moveMessage(quote, pct, reason = null) {
  const up = pct > 0;
  const sign = up ? '+' : '−';
  return {
    title: `${quote.symbol} ${up ? 'up' : 'down'} ${sign}${Math.abs(pct).toFixed(1)}% today`,
    body: `${quote.symbol} is at $${quote.price.toFixed(2)}, ${up ? 'up' : 'down'} from $${quote.previousClose.toFixed(2)} at the last close.${reason ? ` In the news: ${reason}.` : ''} Indicative price, not financial advice.`,
  };
}

export function postMessage(item) {
  const text = (item.title || item.text || '').replace(/\s+/g, ' ').trim();
  return {
    title: 'Latest news',
    body: text.length > 140 ? `${text.slice(0, 137)}…` : text,
  };
}

/** Store backed by Redis/Valkey (Render Key Value) when REDIS_URL is set, otherwise memory. */
export async function createStore(url) {
  if (!url) {
    const kv = new Map();
    const devices = new Map();
    return {
      kind: 'memory',
      async putDevice(d) { devices.set(d.token, d); },
      async deleteDevice(token) { devices.delete(token); },
      async getDevice(token) { return devices.get(token) ?? null; },
      async allDevices() { return [...devices.values()]; },
      async get(key) { return kv.get(key) ?? null; },
      async set(key, value) { kv.set(key, value); },
      async claim(key) { if (kv.has(key)) return false; kv.set(key, '1'); return true; },
    };
  }
  const { createClient } = await import('redis');
  const client = createClient({
    url,
    socket: { connectTimeout: 5000, reconnectStrategy: (retries) => Math.min(500 * (retries + 1), 5000) },
  });
  client.on('error', (e) => console.error('kv error', e.message));
  await Promise.race([
    client.connect(),
    new Promise((_, reject) => setTimeout(() => reject(new Error('Key Value connect timeout')), 10000)),
  ]);
  return {
    kind: 'redis',
    async putDevice(d) {
      await client.set(`dev:${d.token}`, JSON.stringify(d), { EX: DEVICE_TTL_S });
      await client.sAdd('devices', d.token);
    },
    async deleteDevice(token) {
      await client.del(`dev:${token}`);
      await client.sRem('devices', token);
    },
    async getDevice(token) {
      const raw = await client.get(`dev:${token}`);
      return raw ? JSON.parse(raw) : null;
    },
    async allDevices() {
      const tokens = await client.sMembers('devices');
      if (!tokens.length) return [];
      const raws = await client.mGet(tokens.map((t) => `dev:${t}`));
      const out = [];
      for (let i = 0; i < tokens.length; i += 1) {
        if (raws[i]) out.push(JSON.parse(raws[i]));
        else await client.sRem('devices', tokens[i]);
      }
      return out;
    },
    async get(key) { return client.get(key); },
    async set(key, value) { await client.set(key, value); },
    async claim(key) { return (await client.set(key, '1', { NX: true, EX: 3 * 24 * 3600 })) === 'OK'; },
  };
}

export async function sendPushes(messages, { fetchImpl = fetch, accessToken = '', store } = {}) {
  let sent = 0;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    try {
      const res = await fetchImpl(EXPO_PUSH_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify(chunk),
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.json().catch(() => null);
      const tickets = Array.isArray(body?.data) ? body.data : [];
      tickets.forEach((t, j) => {
        if (t?.status === 'ok') sent += 1;
        else if (t?.details?.error === 'DeviceNotRegistered' && store) void store.deleteDevice(chunk[j].to);
        else if (t) console.error('push error', t.details?.error ?? t.message);
      });
      if (!res.ok) console.error('push http', res.status, body?.errors?.[0]?.message);
    } catch (e) {
      console.error('push send failed', e.message);
    }
  }
  return sent;
}

export function createAlerts({ store, getNews, loadQuotes, getReason = null, fetchImpl = fetch, accessToken = '', now = () => new Date() }) {
  const send = (messages) => sendPushes(messages, { fetchImpl, accessToken, store });

  async function checkNews() {
    const news = await getNews();
    const items = (news?.items ?? []).filter((i) => i.source !== 'x' || i.id);
    const ids = items.map((i) => i.id);
    const raw = await store.get('news:seen');
    if (!raw) {
      // First run (or the store was reset): remember what exists and alert nothing.
      await store.set('news:seen', JSON.stringify(ids));
      return { baseline: true, sent: 0 };
    }
    const seen = new Set(JSON.parse(raw));
    const cutoff = now().getTime() - 24 * 3600 * 1000;
    const fresh = items.filter((i) => !seen.has(i.id) && Date.parse(i.publishedAt) > cutoff);
    await store.set('news:seen', JSON.stringify([...new Set([...ids, ...seen])].slice(0, 300)));
    if (!fresh.length) return { sent: 0 };
    const newest = fresh[0];
    const msg = postMessage(newest);
    if (fresh.length > 1) msg.body = `${msg.body} (+${fresh.length - 1} more)`;
    const devices = (await store.allDevices()).filter((d) => d.posts);
    const sent = await send(
      devices.map((d) => ({ to: d.token, sound: 'default', ...msg, data: { type: 'post', url: newest.url } })),
    );
    return { sent, item: newest.id };
  }

  async function checkMoves() {
    const session = marketSession(now());
    if (!session.open) return { closed: true, sent: 0 };
    const devices = (await store.allDevices()).filter((d) => d.moves && d.pro && d.symbols.length);
    const symbols = [...new Set(devices.flatMap((d) => d.symbols))].sort();
    if (!symbols.length) return { sent: 0 };
    const quotes = [];
    for (let i = 0; i < symbols.length; i += 50) quotes.push(...(await loadQuotes(symbols.slice(i, i + 50))));
    const messages = [];
    for (const quote of quotes) {
      const pct = changePct(quote);
      if (pct === null || Math.abs(pct) < MOVE_THRESHOLD_PCT) continue;
      // At most one alert per stock per day.
      if (!(await store.claim(`moved:${session.day}:${quote.symbol}`))) continue;
      let reason = null;
      try {
        reason = getReason ? await getReason(quote.symbol, pct) : null;
      } catch {
        reason = null; // the alert still goes out without a reason
      }
      const msg = moveMessage(quote, pct, reason);
      for (const d of devices) {
        if (d.symbols.includes(quote.symbol)) {
          messages.push({ to: d.token, sound: 'default', ...msg, data: { type: 'stock', symbol: quote.symbol } });
        }
      }
    }
    return { sent: messages.length ? await send(messages) : 0 };
  }

  async function testPush(token) {
    const device = await store.getDevice(token);
    if (!device) return { ok: false, error: 'This device is not registered for alerts yet.' };
    if (!(await store.claim(`test:${token}:${Math.floor(now().getTime() / 60000)}`))) {
      return { ok: false, error: 'Wait a minute before sending another test.' };
    }
    const sent = await send([
      {
        to: token,
        sound: 'default',
        title: 'Simple Money alerts are on',
        body: 'This is a test. Be the house, not the gambler.',
        data: { type: 'news' },
      },
    ]);
    return { ok: sent === 1 };
  }

  function startPolling({ newsEveryMs = 5 * 60_000, movesEveryMs = 2 * 60_000 } = {}) {
    const safe = (fn, name) => () => fn().catch((e) => console.error(`${name} failed`, e.message));
    const n = safe(checkNews, 'news alerts');
    const m = safe(checkMoves, 'move alerts');
    setTimeout(n, 20_000);
    setTimeout(m, 30_000);
    const timers = [setInterval(n, newsEveryMs), setInterval(m, movesEveryMs)];
    return () => timers.forEach(clearInterval);
  }

  return { checkNews, checkMoves, testPush, startPolling };
}
