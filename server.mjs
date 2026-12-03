// Options Practice — tiny Node server. Built-ins only, no API keys.
// Serves the static page and proxies delayed public quotes + option chains.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeSymbol, symbolError, parseNumber, parseLongDate, formatExpirationLabel,
  estimatedChain, inferSession, midPrice,
} from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 43190);
const HOST = process.env.HOST || '0.0.0.0';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FETCH_MS = 8000;
const QUOTE_TTL_MS = 12_000;
const OPTIONS_TTL_MS = 45_000;
const KNOWN_ETFS = new Set([
  'SPY', 'QQQ', 'IWM', 'DIA', 'VOO', 'VTI', 'VTV', 'VO', 'VB', 'VEA', 'VWO',
  'TLT', 'IEF', 'SHY', 'LQD', 'HYG', 'BND', 'AGG',
  'GLD', 'SLV', 'IAU', 'GDX',
  'XLF', 'XLE', 'XLK', 'XLV', 'XLI', 'XLY', 'XLP', 'XLU', 'XLB', 'XLRE', 'XLC',
  'SMH', 'SOXX', 'ARKK', 'ARKW', 'ARKG', 'TAN', 'ICLN',
  'TQQQ', 'SQQQ', 'UPRO', 'SPXU', 'UVXY', 'SVXY', 'VXX',
  'EEM', 'EFA', 'IYR', 'XBI', 'XOP', 'KRE', 'GDXJ',
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
};

const cache = new Map();
const inflight = new Map();
const assetClassMemo = new Map();

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const pending = (async () => {
    try {
      const value = await fn();
      cache.set(key, { at: Date.now(), value });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, pending);
  return pending;
}

async function fetchText(url, headers = {}, timeoutMs = FETCH_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: ctrl.signal,
      headers: { 'user-agent': UA, accept: 'application/json,text/plain,*/*', ...headers },
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'timeout' : (err.message || 'network error');
    return { ok: false, status: 0, text: '', reason };
  } finally {
    clearTimeout(t);
  }
}

async function fetchJson(url, headers) {
  const r = await fetchText(url, headers);
  if (!r.ok) return { ...r, json: null };
  try {
    return { ...r, json: JSON.parse(r.text) };
  } catch {
    return { ok: false, status: r.status, text: r.text, json: null, reason: 'not json' };
  }
}

function nasdaqHeaders(referer) {
  return {
    origin: 'https://www.nasdaq.com',
    referer: referer || 'https://www.nasdaq.com/',
    accept: 'application/json',
  };
}

function emptyNum(v) {
  return parseNumber(v);
}

function buildQuote({
  symbol, name, price, change, changePct, previousClose, volume, exchange,
  marketStatus, isRealtime, asOf, source, assetClass,
}) {
  return {
    symbol,
    name: name || symbol,
    price,
    change,
    changePct,
    previousClose,
    volume,
    exchange: exchange || null,
    marketStatus: marketStatus || null,
    delayed: isRealtime === false || isRealtime == null ? true : !isRealtime,
    asOf: asOf || null,
    source,
    assetClass: assetClass || null,
  };
}

async function nasdaqQuote(symbol, assetClass) {
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/info?assetclass=${assetClass}`;
  const r = await fetchJson(url, nasdaqHeaders(`https://www.nasdaq.com/market-activity/${assetClass === 'etf' ? 'etf' : 'stocks'}/${symbol.toLowerCase()}`));
  const data = r.json?.data;
  if (!r.ok || !data || !data.symbol) {
    const msg = r.json?.status?.bCodeMessage?.[0]?.errorMessage || r.reason || `HTTP ${r.status}`;
    return { ok: false, reason: msg, status: r.status };
  }
  const p = data.primaryData || {};
  const price = emptyNum(p.lastSalePrice);
  if (price == null) return { ok: false, reason: 'Nasdaq quote had no last price' };
  const change = emptyNum(p.netChange);
  let changePct = emptyNum(p.percentageChange);
  if (changePct == null && change != null && price - change !== 0) {
    changePct = (change / (price - change)) * 100;
  }
  const previousClose = change != null ? Math.round((price - change) * 10000) / 10000 : null;
  return {
    ok: true,
    quote: buildQuote({
      symbol: data.symbol,
      name: data.companyName,
      price,
      change,
      changePct,
      previousClose,
      volume: emptyNum(p.volume),
      exchange: data.exchange,
      marketStatus: data.marketStatus,
      isRealtime: p.isRealTime,
      asOf: p.lastTradeTimestamp || null,
      source: 'Nasdaq delayed quote',
      assetClass: data.assetClass || assetClass,
    }),
  };
}

async function lookupNasdaqQuote(symbol) {
  const hint = assetClassMemo.get(symbol) || (KNOWN_ETFS.has(symbol) ? 'etf' : 'stocks');
  const first = await nasdaqQuote(symbol, hint);
  if (first.ok) {
    assetClassMemo.set(symbol, first.quote.assetClass === 'ETF' || hint === 'etf' ? 'etf' : 'stocks');
    return first;
  }
  const other = hint === 'etf' ? 'stocks' : 'etf';
  const second = await nasdaqQuote(symbol, other);
  if (second.ok) {
    assetClassMemo.set(symbol, other);
    return second;
  }
  return first.reason ? first : second;
}

function flattenCnbc(json) {
  const block = json?.FormattedQuoteResult?.FormattedQuote || json?.QuickQuoteResult?.QuickQuote;
  if (!block) return [];
  return Array.isArray(block) ? block : [block];
}

function cnbcToQuote(q) {
  const price = emptyNum(q.last);
  if (price == null) return null;
  const change = emptyNum(q.change);
  const changePct = emptyNum(q.change_pct);
  // Some CNBC caches repeat last as previous_day_closing. Prefer a previous close that is consistent with last + change.
  let previousClose = emptyNum(q.previous_day_closing);
  if (change != null) {
    const implied = Math.round((price - change) * 10000) / 10000;
    if (previousClose == null || Math.abs(previousClose - price) < 1e-9) previousClose = implied;
  }
  const statusRaw = String(q.mainmktstatus || q.curmktstatus || '');
  let marketStatus = null;
  if (/CLOSE/i.test(statusRaw) && !/PRE|POST|AFTER|OPEN/i.test(q.mainmktstatus || '')) marketStatus = 'Closed';
  if (/^OPEN$/i.test(q.mainmktstatus || '')) marketStatus = 'Open';
  if (/PRE/i.test(statusRaw)) marketStatus = 'Pre-Market';
  if (/POST|AFTER/i.test(statusRaw) || /POST_MKT/i.test(String(q.ExtendedMktQuote?.type || ''))) {
    if (marketStatus !== 'Open') marketStatus = 'After Hours';
  }
  return buildQuote({
    symbol: q.symbol,
    name: q.name || q.shortName,
    price,
    change,
    changePct,
    previousClose,
    volume: emptyNum(q.volume) ?? emptyNum(String(q.volume || '').replace(/,/g, '')),
    exchange: q.exchange,
    marketStatus,
    isRealtime: String(q.realTime) === 'true' ? true : false,
    asOf: q.last_timedate || q.last_time || null,
    source: 'CNBC quote cache',
    assetClass: /ETF/i.test(q.subType || q.assetSubType || '') ? 'ETF' : (q.type || q.assetType || null),
  });
}

async function cnbcQuotes(symbols) {
  const list = symbols.join('%7C');
  const url = `https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol?symbols=${list}&requestMethod=itv&noform=1&partnerId=2&output=json`;
  const r = await fetchJson(url, { referer: 'https://www.cnbc.com/', origin: 'https://www.cnbc.com', accept: 'application/json' });
  if (!r.ok || !r.json) return { ok: false, reason: r.reason || `HTTP ${r.status}`, quotes: [] };
  const quotes = flattenCnbc(r.json).map(cnbcToQuote).filter(Boolean);
  return { ok: quotes.length > 0, quotes };
}

async function yahooQuote(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=1d`;
  const r = await fetchJson(url, {
    referer: `https://finance.yahoo.com/quote/${symbol}`,
    origin: 'https://finance.yahoo.com',
    accept: 'application/json',
  });
  const result = r.json?.chart?.result?.[0];
  const meta = result?.meta;
  if (!r.ok || !meta || meta.regularMarketPrice == null) {
    return { ok: false, reason: r.status === 429 ? 'Yahoo rate-limited' : (r.reason || `HTTP ${r.status}`) };
  }
  const price = emptyNum(meta.regularMarketPrice);
  const previousClose = emptyNum(meta.chartPreviousClose ?? meta.previousClose ?? meta.regularMarketPreviousClose);
  const change = price != null && previousClose != null ? round4(price - previousClose) : null;
  const changePct = change != null && previousClose ? (change / previousClose) * 100 : null;
  return {
    ok: true,
    quote: buildQuote({
      symbol: meta.symbol || symbol,
      name: meta.shortName || meta.longName || symbol,
      price,
      change,
      changePct,
      previousClose,
      volume: emptyNum(meta.regularMarketVolume),
      exchange: meta.exchangeName,
      marketStatus: meta.marketState === 'REGULAR' ? 'Open' : (meta.marketState === 'PRE' ? 'Pre-Market' : (meta.marketState === 'POST' ? 'After Hours' : 'Closed')),
      isRealtime: false,
      asOf: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null,
      source: 'Yahoo Finance',
      assetClass: meta.instrumentType,
    }),
  };
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function disagreement(a, b) {
  if (!a?.price || !b?.price) return null;
  const diff = Math.abs(a.price - b.price);
  const pct = (diff / a.price) * 100;
  return { a: a.price, b: b.price, sourceA: a.source, sourceB: b.source, diff: round4(diff), pct: round4(pct) };
}

export async function getQuote(symbol) {
  const s = normalizeSymbol(symbol);
  const err = symbolError(s);
  if (err) return { ok: false, error: err, status: 400 };
  return cached(`quote:${s}`, QUOTE_TTL_MS, async () => {
    const [nasdaq, cnbc] = await Promise.all([
      lookupNasdaqQuote(s),
      cnbcQuotes([s]),
    ]);
    const cnbcQ = cnbc.quotes?.[0] && normalizeSymbol(cnbc.quotes[0].symbol) === s ? cnbc.quotes[0] : null;
    let quote = nasdaq.ok ? nasdaq.quote : cnbcQ;
    let secondary = nasdaq.ok ? cnbcQ : null;
    const tried = [];
    if (nasdaq.ok) tried.push('Nasdaq delayed quote');
    else tried.push(`Nasdaq failed (${nasdaq.reason || 'no data'})`);
    if (cnbcQ) tried.push('CNBC quote cache');
    else tried.push(`CNBC failed (${cnbc.reason || 'no data'})`);

    if (!quote) {
      const y = await yahooQuote(s);
      if (y.ok) {
        quote = y.quote;
        tried.push('Yahoo Finance');
      } else {
        tried.push(`Yahoo failed (${y.reason || 'no data'})`);
      }
    }

    if (!quote) {
      return {
        ok: false,
        error: `No live quote is available for ${s} right now.`,
        sourcesTried: tried,
        fetchedAt: new Date().toISOString(),
      };
    }

    const check = disagreement(quote, secondary);
    return {
      ok: true,
      quote,
      crossCheck: secondary ? {
        source: secondary.source,
        price: secondary.price,
        change: secondary.change,
        changePct: secondary.changePct,
        agrees: !check || check.pct <= 0.5,
        difference: check,
      } : null,
      sourcesTried: tried,
      fetchedAt: new Date().toISOString(),
      delayed: true,
    };
  });
}

export async function getQuotes(symbols) {
  const unique = [];
  const errors = {};
  for (const raw of symbols) {
    const s = normalizeSymbol(raw);
    const err = symbolError(s);
    if (err) { errors[s || String(raw)] = err; continue; }
    if (!unique.includes(s)) unique.push(s);
  }
  if (!unique.length) {
    return { ok: false, error: 'No valid symbols were requested.', errors, quotes: [] };
  }
  return cached(`quotes:${unique.join(',')}`, QUOTE_TTL_MS, async () => {
    const [cnbc, ...nasdaqs] = await Promise.all([
      cnbcQuotes(unique),
      ...unique.map((s) => lookupNasdaqQuote(s)),
    ]);
    const cnbcMap = new Map((cnbc.quotes || []).map((q) => [normalizeSymbol(q.symbol), q]));
    const quotes = [];
    for (let i = 0; i < unique.length; i++) {
      const s = unique[i];
      const nq = nasdaqs[i];
      const cq = cnbcMap.get(s);
      let quote = nq.ok ? nq.quote : cq;
      if (!quote) {
        const y = await yahooQuote(s);
        if (y.ok) quote = y.quote;
      }
      if (!quote) {
        errors[s] = nq.reason || 'No quote available';
        continue;
      }
      const other = nq.ok ? cq : null;
      const check = disagreement(quote, other);
      quotes.push({
        ...quote,
        crossCheck: other ? { source: other.source, price: other.price, agrees: !check || check.pct <= 0.5, difference: check } : null,
      });
    }
    return {
      ok: quotes.length > 0,
      quotes,
      errors: Object.keys(errors).length ? errors : undefined,
      fetchedAt: new Date().toISOString(),
      delayed: true,
      session: sessionFromQuotes(quotes),
    };
  });
}

function sessionFromQuotes(quotes) {
  const inferred = inferSession();
  const statuses = quotes.map((q) => String(q.marketStatus || '').toLowerCase()).filter(Boolean);
  if (statuses.some((s) => s === 'open')) return { status: 'open', label: 'Market is open', source: 'Nasdaq' };
  if (statuses.some((s) => s.includes('pre'))) return { status: 'pre-market', label: 'Pre-market', source: 'Nasdaq' };
  if (statuses.some((s) => s.includes('after'))) return { status: 'after-hours', label: 'After hours', source: 'Nasdaq' };
  if (statuses.some((s) => s.includes('closed') || s === 'close')) {
    return { status: 'closed', label: 'Market is closed', source: 'Nasdaq' };
  }
  const labels = {
    open: 'Market is open',
    'pre-market': 'Pre-market (estimated from the clock)',
    'after-hours': 'After hours (estimated from the clock)',
    closed: 'Market is closed (estimated from the clock)',
  };
  return { status: inferred.status, label: labels[inferred.status], source: 'clock (America/New_York)' };
}

function parseNasdaqChain(json, symbol) {
  const data = json?.data;
  if (!data || !data.table) return { ok: false, reason: json?.status?.bCodeMessage?.[0]?.errorMessage || 'No option-chain data' };
  const rows = data.table.rows || [];
  let groupIso = null;
  let groupLabel = null;
  const byExpiration = {};
  const expirations = [];
  for (const row of rows) {
    if (row.expirygroup) {
      groupLabel = row.expirygroup;
      groupIso = parseLongDate(row.expirygroup);
      if (groupIso && !byExpiration[groupIso]) {
        byExpiration[groupIso] = { calls: [], puts: [] };
        expirations.push({ iso: groupIso, label: groupLabel || formatExpirationLabel(groupIso) });
      }
      continue;
    }
    const strike = emptyNum(row.strike);
    if (strike == null || !groupIso) continue;
    const call = {
      strike,
      last: emptyNum(row.c_Last),
      change: emptyNum(row.c_Change),
      bid: emptyNum(row.c_Bid),
      ask: emptyNum(row.c_Ask),
      volume: emptyNum(row.c_Volume),
      openInterest: emptyNum(row.c_Openinterest),
      iv: null,
      inTheMoney: Boolean(row.c_colour),
      estimated: false,
    };
    const put = {
      strike,
      last: emptyNum(row.p_Last),
      change: emptyNum(row.p_Change),
      bid: emptyNum(row.p_Bid),
      ask: emptyNum(row.p_Ask),
      volume: emptyNum(row.p_Volume),
      openInterest: emptyNum(row.p_Openinterest),
      iv: null,
      inTheMoney: Boolean(row.p_colour),
      estimated: false,
    };
    byExpiration[groupIso].calls.push(call);
    byExpiration[groupIso].puts.push(put);
  }
  const monthRanges = (data.filterlist?.fromdate?.filter || []).map((f) => {
    if (f.value === 'all') return { label: f.label, from: 'all', to: 'all' };
    const [from, to] = String(f.value).split('|');
    return { label: f.label, from, to };
  });
  const lastTrade = data.lastTrade || null;
  const lastTradePrice = emptyNum((lastTrade || '').replace(/LAST TRADE:/i, '').split('(')[0]);
  return {
    ok: expirations.length > 0,
    symbol,
    lastTrade,
    lastTradePrice,
    expirations,
    monthRanges,
    byExpiration,
    totalRecords: data.totalRecord,
    estimated: false,
    source: 'Nasdaq delayed option chain',
  };
}

async function nasdaqChain(symbol, assetClass, from, to) {
  const params = new URLSearchParams({ assetclass: assetClass });
  if (from && to) {
    params.set('fromdate', from);
    params.set('todate', to);
  }
  const kind = assetClass === 'etf' ? 'etf' : 'stocks';
  const url = `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/option-chain?${params}`;
  const r = await fetchJson(url, nasdaqHeaders(`https://www.nasdaq.com/market-activity/${kind}/${symbol.toLowerCase()}/option-chain`));
  if (!r.ok || !r.json) return { ok: false, reason: r.reason || `HTTP ${r.status}` };
  return parseNasdaqChain(r.json, symbol);
}

async function yahooChain(symbol, expirationEpoch) {
  let url = `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(symbol)}`;
  if (expirationEpoch) url += `?date=${expirationEpoch}`;
  const r = await fetchJson(url, {
    referer: `https://finance.yahoo.com/quote/${symbol}/options`,
    origin: 'https://finance.yahoo.com',
    accept: 'application/json',
  });
  const opt = r.json?.optionChain?.result?.[0];
  if (!r.ok || !opt) {
    return { ok: false, reason: r.status === 429 ? 'Yahoo rate-limited' : (r.reason || `HTTP ${r.status}`) };
  }
  const expirations = (opt.expirationDates || []).map((epoch) => {
    const iso = new Date(epoch * 1000).toISOString().slice(0, 10);
    return { iso, label: formatExpirationLabel(iso), epoch };
  });
  const byExpiration = {};
  const mapSide = (rows = []) => rows.map((row) => ({
    strike: emptyNum(row.strike),
    last: emptyNum(row.lastPrice),
    change: emptyNum(row.change),
    bid: emptyNum(row.bid),
    ask: emptyNum(row.ask),
    volume: emptyNum(row.volume),
    openInterest: emptyNum(row.openInterest),
    iv: emptyNum(row.impliedVolatility),
    inTheMoney: Boolean(row.inTheMoney),
    estimated: false,
  })).filter((row) => row.strike != null);
  const option = (opt.options || [])[0];
  if (option) {
    const iso = new Date(option.expirationDate * 1000).toISOString().slice(0, 10);
    byExpiration[iso] = { calls: mapSide(option.calls), puts: mapSide(option.puts) };
  }
  return {
    ok: Object.keys(byExpiration).length > 0,
    symbol,
    expirations,
    monthRanges: [],
    byExpiration,
    estimated: false,
    source: 'Yahoo Finance options',
  };
}

export async function getOptions(symbol, { expiration, from, to } = {}) {
  const s = normalizeSymbol(symbol);
  const err = symbolError(s);
  if (err) return { ok: false, error: err, status: 400 };
  const cacheKey = `opt:${s}:${expiration || ''}:${from || ''}:${to || ''}`;
  return cached(cacheKey, OPTIONS_TTL_MS, async () => {
    const quoteRes = await getQuote(s);
    const quote = quoteRes.ok ? quoteRes.quote : null;
    const assetClass = assetClassMemo.get(s) || (KNOWN_ETFS.has(s) ? 'etf' : 'stocks');
    let fromDate = from;
    let toDate = to;
    if (expiration && !fromDate) {
      fromDate = expiration;
      toDate = expiration;
    }

    let chain = await nasdaqChain(s, assetClass, fromDate, toDate);
    if (!chain.ok && !fromDate) {
      const other = assetClass === 'etf' ? 'stocks' : 'etf';
      const retry = await nasdaqChain(s, other, fromDate, toDate);
      if (retry.ok) {
        assetClassMemo.set(s, other);
        chain = retry;
      }
    }

    let sourcesTried = [chain.ok ? chain.source : `Nasdaq chain failed (${chain.reason || 'no data'})`];
    if (!chain.ok) {
      const y = await yahooChain(s, expiration ? Math.floor(new Date(`${expiration}T20:00:00Z`).getTime() / 1000) : undefined);
      sourcesTried.push(y.ok ? y.source : `Yahoo chain failed (${y.reason || 'no data'})`);
      if (y.ok) chain = y;
    }

    if (chain.ok) {
      // If a specific expiration was requested but not in this payload, try that exact date.
      if (expiration && !chain.byExpiration[expiration] && chain.monthRanges?.length) {
        const range = chain.monthRanges.find((m) => m.from !== 'all' && expiration >= m.from && expiration <= m.to);
        if (range) {
          const more = await nasdaqChain(s, assetClassMemo.get(s) || assetClass, range.from, range.to);
          if (more.ok) {
            chain = {
              ...chain,
              ...more,
              expirations: mergeExpirations(chain.expirations, more.expirations),
              byExpiration: { ...chain.byExpiration, ...more.byExpiration },
              monthRanges: more.monthRanges?.length ? more.monthRanges : chain.monthRanges,
            };
          }
        }
      }
      const selected = expiration && chain.byExpiration[expiration]
        ? expiration
        : (chain.expirations[0]?.iso || null);
      return {
        ok: true,
        symbol: s,
        quote: quote || null,
        estimated: false,
        delayed: true,
        source: chain.source,
        ivAvailable: hasAnyIv(chain.byExpiration),
        ivNote: hasAnyIv(chain.byExpiration) ? null : 'Implied volatility is not included in this delayed Nasdaq chain.',
        lastTrade: chain.lastTrade || null,
        expirations: chain.expirations,
        monthRanges: chain.monthRanges || [],
        selectedExpiration: selected,
        calls: selected ? chain.byExpiration[selected].calls : [],
        puts: selected ? chain.byExpiration[selected].puts : [],
        byExpiration: chain.byExpiration,
        fetchedAt: new Date().toISOString(),
        sourcesTried,
        crossCheck: quoteRes.crossCheck || null,
      };
    }

    // Real chain unavailable: clearly labeled Black-Scholes estimate, only if we have a real spot price.
    if (!quote?.price) {
      return {
        ok: false,
        error: `No real options chain (or stock price) is available for ${s} right now.`,
        sourcesTried,
        fetchedAt: new Date().toISOString(),
        status: 502,
      };
    }
    const est = estimatedChain({ spot: quote.price, asOf: new Date(), vol: 0.25, rate: 0.04 });
    const selected = expiration && est.byExpiration[expiration] ? expiration : est.expirations[0]?.iso;
    return {
      ok: true,
      symbol: s,
      quote,
      estimated: true,
      delayed: true,
      source: 'Black-Scholes estimate',
      estimatedNote: est.estimatedNote,
      ivAvailable: false,
      ivNote: 'These premiums are estimated; implied vol is the 25% assumption used in the formula.',
      expirations: est.expirations,
      monthRanges: [],
      selectedExpiration: selected,
      calls: selected ? est.byExpiration[selected].calls : [],
      puts: selected ? est.byExpiration[selected].puts : [],
      byExpiration: est.byExpiration,
      fetchedAt: new Date().toISOString(),
      sourcesTried,
    };
  });
}

function mergeExpirations(a = [], b = []) {
  const seen = new Set();
  const out = [];
  for (const item of [...a, ...b]) {
    if (!item?.iso || seen.has(item.iso)) continue;
    seen.add(item.iso);
    out.push(item);
  }
  out.sort((x, y) => x.iso.localeCompare(y.iso));
  return out;
}

function hasAnyIv(byExpiration = {}) {
  for (const block of Object.values(byExpiration)) {
    for (const row of [...(block.calls || []), ...(block.puts || [])]) {
      if (row.iv != null) return true;
    }
  }
  return false;
}

export function createServer() {
  return http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return send(res, 400, { ok: false, error: 'bad url' }); }
    const p = url.pathname;
    const method = req.method || 'GET';

    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      return send(res, 405, { ok: false, error: 'This server is read-only. Practice trades stay in your browser.' });
    }

    if (p === '/healthz') {
      return send(res, 200, {
        ok: true,
        paperOnly: true,
        service: 'options-practice',
        now: new Date().toISOString(),
        session: inferSession(),
      });
    }

    if (p === '/api/status') {
      const inferred = inferSession();
      return send(res, 200, {
        ok: true,
        paperOnly: true,
        delayed: true,
        session: inferred,
        banner: 'Practice money only — not real trading. Prices may be delayed.',
        fetchedAt: new Date().toISOString(),
      });
    }

    if (p === '/api/quotes') {
      const symbols = String(url.searchParams.get('symbols') || '').split(/[,\s]+/).filter(Boolean);
      const data = await getQuotes(symbols);
      return send(res, data.ok ? 200 : (data.error ? 400 : 502), data);
    }

    if (p.startsWith('/api/quote/')) {
      const symbol = decodeURIComponent(p.slice('/api/quote/'.length).split('/')[0] || '');
      const data = await getQuote(symbol);
      return send(res, data.ok ? 200 : (data.status || 502), data);
    }

    if (p.startsWith('/api/options/')) {
      const symbol = decodeURIComponent(p.slice('/api/options/'.length).split('/')[0] || '');
      const data = await getOptions(symbol, {
        expiration: url.searchParams.get('expiration') || undefined,
        from: url.searchParams.get('from') || undefined,
        to: url.searchParams.get('to') || undefined,
      });
      return send(res, data.ok ? 200 : (data.status || 502), data);
    }

    if (p === '/lib.mjs') {
      const buf = await fs.readFile(path.join(__dirname, 'lib.mjs'));
      return send(res, 200, method === 'HEAD' ? '' : buf, 'text/javascript; charset=utf-8');
    }

    if (p.startsWith('/api/')) return send(res, 404, { ok: false, error: 'unknown api path' });

    let rel = decodeURIComponent(p === '/' ? '/index.html' : p);
    const file = path.normalize(path.join(PUBLIC_DIR, rel));
    if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
      return send(res, 403, { ok: false, error: 'forbidden' });
    }
    try {
      const buf = await fs.readFile(file);
      return send(res, 200, method === 'HEAD' ? '' : buf, MIME[path.extname(file)] || 'application/octet-stream');
    } catch {
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    }
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createServer().listen(PORT, HOST, () => {
    console.log(`[options-practice] paper-only practice app on http://${HOST}:${PORT}`);
    console.log('[options-practice] no real orders, no API keys, delayed public prices');
  });
}

// midPrice imported so tests can re-export if needed; silence unused in some lint setups
void midPrice;
