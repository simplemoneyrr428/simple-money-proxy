// "Why is it moving?": today's Tiingo news for one ticker, turned into a short plain-English note.
// Deterministic on purpose: the text only restates real headlines (title, source, time) and the quote's
// own move. It never guesses a cause, and there is no LLM, so nothing can be invented.
// Results are cached for 15 minutes per ticker.

import { formatDay, tiingoGet } from './tiingo.js';

export const WHY_TTL_MS = 15 * 60_000;
const NAME_TTL_MS = 24 * 3600_000;
const LOOKBACK_MS = 30 * 3600_000;
const MIN_SCORE = 3;
const MAX_HEADLINES = 3;
const MAX_CACHE = 200;
export const NO_NEWS = "No clear news found for today's move.";

function clip(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function normTitle(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** First distinctive word of a company name ("NVIDIA Corp" -> "nvidia"); empty when too generic. */
export function nameKey(name) {
  const first = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .find(Boolean);
  return first && first.length >= 4 ? first : '';
}

function mentions(title, ticker, key) {
  const t = String(title ?? '').toLowerCase();
  const words = t.split(/[^a-z0-9.]+/);
  if (words.includes(ticker.toLowerCase())) return true;
  return key ? t.includes(key) : false;
}

export function scoreArticle(article, { ticker, key, now }) {
  const count = Array.isArray(article.tickers) ? article.tickers.length : 99;
  let score = 0;
  if (count <= 1) score += 3;
  else if (count <= 3) score += 2;
  else if (count <= 6) score += 1;
  if (mentions(article.title, ticker, key)) score += 3;
  const age = now - Date.parse(article.publishedDate);
  if (age <= 3 * 3600_000) score += 3;
  else if (age <= 8 * 3600_000) score += 2;
  else if (age <= 24 * 3600_000) score += 1;
  return score;
}

/** Keep recent, relevant, de-duplicated articles, best first (ties: newest first). */
export function pickHeadlines(rows, { ticker, name, now }) {
  const key = nameKey(name);
  const seen = new Set();
  const scored = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row.title !== 'string' || !row.title.trim()) continue;
    const published = Date.parse(row.publishedDate);
    if (!Number.isFinite(published) || published > now + 5 * 60_000 || now - published > LOOKBACK_MS) continue;
    const dup = normTitle(row.title);
    if (!dup || seen.has(dup)) continue;
    seen.add(dup);
    const score = scoreArticle(row, { ticker, key, now });
    if (score < MIN_SCORE) continue;
    scored.push({ row, score, published });
  }
  scored.sort((a, b) => b.score - a.score || b.published - a.published);
  return scored.slice(0, MAX_HEADLINES).map(({ row, published }) => ({
    title: clip(row.title, 160),
    source: clip(row.source, 40) || 'news',
    publishedAt: new Date(published).toISOString(),
    url: typeof row.url === 'string' && /^https:\/\//i.test(row.url) ? row.url : undefined,
  }));
}

function quoted(headline, max) {
  return `“${clip(headline.title, max)}” (${headline.source})`;
}

/** One-line reason for a push alert. */
export function reasonLine(headlines) {
  return headlines.length ? quoted(headlines[0], 90) : null;
}

/** 1–2 plain sentences that only restate the real headline(s) and the day's move. */
export function summarize({ ticker, headlines, changePercent }) {
  if (!headlines.length) return NO_NEWS;
  const move =
    typeof changePercent === 'number' && Number.isFinite(changePercent) && Math.abs(changePercent) >= 0.05
      ? `${ticker} is ${changePercent > 0 ? 'up' : 'down'} ${Math.abs(changePercent).toFixed(1)}% today, and the top headline is `
      : `The top headline on ${ticker} today is `;
  const first = `${move}${quoted(headlines[0], 120)}.`;
  if (headlines.length < 2) return first;
  return `${first} Also in the news: ${quoted(headlines[1], 110)}.`;
}

export function createWhy({ token, fetchImpl = fetch, loadQuotes, now = () => Date.now() } = {}) {
  const cache = new Map();
  const inflight = new Map();
  const names = new Map();

  async function companyName(ticker) {
    const hit = names.get(ticker);
    if (hit && hit.until > now()) return hit.name;
    let name = '';
    try {
      const body = await tiingoGet(`/tiingo/daily/${encodeURIComponent(ticker.toLowerCase())}`, { token, fetchImpl });
      name = typeof body?.name === 'string' ? body.name : '';
    } catch {
      name = '';
    }
    names.set(ticker, { name, until: now() + NAME_TTL_MS });
    return name;
  }

  async function move(ticker) {
    if (!loadQuotes) return null;
    try {
      const [quote] = await loadQuotes([ticker]);
      if (!quote || !(quote.price > 0) || !(quote.previousClose > 0)) return null;
      return ((quote.price - quote.previousClose) / quote.previousClose) * 100;
    } catch {
      return null;
    }
  }

  async function build(ticker) {
    const t = now();
    const startDate = formatDay(t - 2 * 24 * 3600_000);
    const [rows, name, changePercent] = await Promise.all([
      tiingoGet(`/tiingo/news?tickers=${encodeURIComponent(ticker.toLowerCase())}&limit=30&sortBy=publishedDate&startDate=${startDate}`, {
        token,
        fetchImpl,
      }),
      companyName(ticker),
      move(ticker),
    ]);
    const headlines = pickHeadlines(rows, { ticker, name, now: t });
    return {
      ticker,
      kind: headlines.length ? 'headlines' : 'none',
      summary: summarize({ ticker, headlines, changePercent }),
      reason: reasonLine(headlines),
      headlines,
      changePercent: typeof changePercent === 'number' ? Math.round(changePercent * 100) / 100 : null,
      generatedAt: new Date(t).toISOString(),
    };
  }

  /** Cached result for a ticker. Throws if Tiingo fails and nothing usable is cached. */
  async function why(ticker) {
    const key = ticker.toUpperCase();
    const hit = cache.get(key);
    if (hit && hit.until > now()) return hit.value;
    if (inflight.has(key)) return inflight.get(key);
    const job = build(key)
      .then((value) => {
        if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
        cache.set(key, { value, until: now() + WHY_TTL_MS });
        return value;
      })
      .catch((error) => {
        if (hit) return hit.value; // serve a stale answer rather than nothing
        throw error;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, job);
    return job;
  }

  /** The one-line reason for a push, or null. Never throws; gives up after a few seconds. */
  async function reason(ticker, timeoutMs = 4000) {
    try {
      const result = await Promise.race([
        why(ticker),
        new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs).unref?.()),
      ]);
      return result?.reason ?? null;
    } catch {
      return null;
    }
  }

  return { why, reason };
}
