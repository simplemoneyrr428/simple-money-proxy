/**
 * Tiingo helpers. The displayed price is tngoLast (or the websocket reference
 * price), which Tiingo calculates. IEX last sale (`last`, TOPS index 9) is not
 * used. That figure is not the official consolidated last sale.
 */

const TIINGO_ORIGIN = 'https://api.tiingo.com';

export class TiingoError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'TiingoError';
    this.status = status;
  }
}

export function formatDay(ms) {
  const date = new Date(ms);
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

export function chartQuery(range, now = Date.now()) {
  if (range === '1D') {
    return { kind: 'intraday', startDate: formatDay(now - 4 * 24 * 60 * 60 * 1000), resampleFreq: '5min' };
  }
  if (range === '1M') {
    return { kind: 'daily', startDate: formatDay(now - 40 * 24 * 60 * 60 * 1000) };
  }
  return { kind: 'daily', startDate: formatDay(now - 380 * 24 * 60 * 60 * 1000) };
}

/** Prefer Tiingo's derived price. Never fall back to IEX last sale. */
export function indicativePrice(row) {
  if (!row || typeof row !== 'object') return null;
  if (typeof row.tngoLast === 'number' && row.tngoLast > 0) return row.tngoLast;
  if (typeof row.mid === 'number' && row.mid > 0) return row.mid;
  return null;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function quoteFromIexRow(row) {
  const price = indicativePrice(row);
  const symbol = typeof row?.ticker === 'string' ? row.ticker.toUpperCase() : '';
  const previousClose = num(row?.prevClose);
  const open = num(row?.open);
  const high = num(row?.high);
  const low = num(row?.low);
  if (!symbol || price == null || previousClose == null || open == null || high == null || low == null) return null;
  const updatedAt = Date.parse(row.timestamp);
  return {
    symbol,
    price,
    previousClose,
    open,
    high,
    low,
    volume: num(row.volume),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    priceKind: 'indicative',
  };
}

export function parseIexQuotes(body) {
  const rows = Array.isArray(body) ? body : body ? [body] : [];
  const quotes = [];
  for (const row of rows) {
    const quote = quoteFromIexRow(row);
    if (quote) quotes.push(quote);
  }
  return quotes;
}

/**
 * thresholdLevel 6 reference update: [datetime, ticker, referencePrice].
 * A TOPS quote ("Q") may contribute its Tiingo mid (index 6).
 * A TOPS trade last sale (index 9) is ignored.
 */
export function parseUpstreamMessage(raw) {
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!message || message.messageType !== 'A' || !Array.isArray(message.data)) return [];
  const data = message.data;
  if (typeof data[0] === 'string' && data[0].includes('-') && typeof data[1] === 'string' && typeof data[2] === 'number' && data[2] > 0) {
    const updatedAt = Date.parse(data[0]);
    return [{ symbol: data[1].toUpperCase(), price: data[2], updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now() }];
  }
  if (data[0] === 'Q' && typeof data[3] === 'string' && typeof data[6] === 'number' && data[6] > 0) {
    const updatedAt = Date.parse(data[1]);
    return [{ symbol: data[3].toUpperCase(), price: data[6], updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now() }];
  }
  return [];
}

export function barsToPoints(rows, { adjusted = false, latestDayOnly = false } = {}) {
  if (!Array.isArray(rows)) return [];
  const points = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.date !== 'string') continue;
    const adjustedPrice = adjusted ? num(row.adjClose) : undefined;
    const price = adjustedPrice && adjustedPrice > 0 ? adjustedPrice : num(row.close);
    const t = Date.parse(row.date);
    if (price == null || price <= 0 || !Number.isFinite(t)) continue;
    points.push({ t, price, day: row.date.slice(0, 10) });
  }
  points.sort((a, b) => a.t - b.t);
  const scoped = latestDayOnly && points.length ? points.filter((point) => point.day === points[points.length - 1].day) : points;
  return scoped.map(({ t, price }) => ({ t, price }));
}

export function profileFromMeta(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { name: undefined, exchange: undefined };
  return {
    name: typeof body.name === 'string' ? body.name : undefined,
    exchange: typeof body.exchangeCode === 'string' ? body.exchangeCode : undefined,
  };
}

export function statusMessage(status) {
  if (status === 401 || status === 403) return 'Tiingo refused the API key.';
  if (status === 429) return 'Tiingo rate limit reached. Wait a minute, then refresh.';
  return 'Tiingo could not complete that request.';
}

export async function tiingoGet(path, { token, fetchImpl = fetch } = {}) {
  if (!token) throw new TiingoError('The proxy has no Tiingo key.', 503);
  const response = await fetchImpl(`${TIINGO_ORIGIN}${path}`, {
    headers: { Authorization: `Token ${token}` },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new TiingoError(statusMessage(response.status), response.status);
  return body;
}

export function chartCaption(range) {
  if (range === '1D') return 'Indicative intraday prices';
  return 'Daily prices, adjusted when Tiingo provides them';
}
