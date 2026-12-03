// Shared practice-account math. Used by the web page and by tests.
// Paper money only — this never places a real order.

export const STARTING_CASH = 10_000;
export const MULTIPLIER = 100;
export const STORAGE_KEY = 'options-practice-v1';

// Never offered for practice trading. Crypto and index tickers stay out.
export const BLOCKED_SYMBOLS = new Set([
  'IBIT', 'FBTC', 'BITB', 'ARKB', 'GBTC', 'BITO', 'BTCO', 'HODL', 'EZBC', 'BRRR', 'BTCW',
  'ETHA', 'ETHE', 'ETH', 'BTC', 'DOGE', 'SOL', 'BNB', 'XRP', 'ADA', 'AVAX', 'DOT', 'SHIB',
  'BTC-USD', 'ETH-USD', 'DOGE-USD', 'SOL-USD',
  'SPX', 'SPXW', 'RUT', 'RUTW', 'VIX', 'VVIX', 'NDX', 'NDXP', 'DJX', 'DJI', 'OEX', 'XSP',
]);

export function normalizeSymbol(raw) {
  if (raw == null) return '';
  return String(raw).trim().toUpperCase().replace(/\s+/g, '');
}

export function isValidSymbol(symbol) {
  return /^[A-Z][A-Z0-9.]{0,6}$/.test(symbol);
}

export function isBlockedSymbol(symbol) {
  const s = normalizeSymbol(symbol);
  if (BLOCKED_SYMBOLS.has(s)) return true;
  if (s.endsWith('-USD') || s.endsWith('USD')) return true;
  if (s.startsWith('BTC') && s !== 'BTCS') return true;
  return false;
}

export function symbolError(raw) {
  const s = normalizeSymbol(raw);
  if (!s) return 'Type a stock or ETF symbol, like AAPL.';
  if (s === 'IBIT' || s.startsWith('BTC') || BLOCKED_SYMBOLS.has(s) || isBlockedSymbol(s)) {
    return 'This practice app is for regular US stocks and ETFs only — no crypto and no IBIT.';
  }
  if (!isValidSymbol(s)) return 'That does not look like a US stock or ETF symbol.';
  return null;
}

/** Parse Nasdaq/CNBC number strings like "$350.95", "+1.08", "-0.07%", "1,441", "--". */
export function parseNumber(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).trim();
  if (!s || s === '--' || s === '—' || s === '-' || /^n\/?a$/i.test(s)) return null;
  const n = Number(s.replace(/[$,+%]/g, '').replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

export function roundMoney(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function roundPremium(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function formatMoney(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const v = roundMoney(n);
  const abs = Math.abs(v).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  return v < 0 ? `-${abs}` : abs;
}

export function formatPct(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  const sign = n > 0 ? '+' : '';
  return `${sign}${n.toFixed(2)}%`;
}

export function contractCost(premium, contracts) {
  const p = Number(premium);
  const c = Number(contracts);
  if (!Number.isFinite(p) || !Number.isFinite(c) || p < 0 || c <= 0) return null;
  return roundMoney(p * MULTIPLIER * c);
}

export function midPrice({ bid, ask } = {}) {
  const b = parseNumber(bid);
  const a = parseNumber(ask);
  if (b != null && a != null && a > 0 && b >= 0) return roundPremium((b + a) / 2);
  return null;
}

/** Price you pay to buy: ask, then mid, then last. */
export function buyPremium(quote = {}) {
  const ask = parseNumber(quote.ask);
  if (ask != null && ask > 0) return { premium: roundPremium(ask), source: 'ask' };
  const mid = midPrice(quote);
  if (mid != null && mid > 0) return { premium: mid, source: 'mid' };
  const last = parseNumber(quote.last);
  if (last != null && last > 0) return { premium: roundPremium(last), source: 'last' };
  return { premium: null, source: null };
}

/** Price you receive to sell: bid, then mid, then last. */
export function sellPremium(quote = {}) {
  const bid = parseNumber(quote.bid);
  if (bid != null && bid > 0) return { premium: roundPremium(bid), source: 'bid' };
  const mid = midPrice(quote);
  if (mid != null && mid > 0) return { premium: mid, source: 'mid' };
  const last = parseNumber(quote.last);
  if (last != null && last >= 0) return { premium: roundPremium(last), source: 'last' };
  return { premium: null, source: null };
}

export function intrinsicPerShare(type, strike, spot) {
  const k = Number(strike);
  const s = Number(spot);
  if (!Number.isFinite(k) || !Number.isFinite(s)) return null;
  if (type === 'call') return roundPremium(Math.max(0, s - k));
  if (type === 'put') return roundPremium(Math.max(0, k - s));
  return null;
}

export function intrinsicValue({ type, strike, spot, contracts }) {
  const per = intrinsicPerShare(type, strike, spot);
  if (per == null) return null;
  return contractCost(per, contracts);
}

export function positionPnl({ premiumPaid, contracts, currentPremium }) {
  const cost = contractCost(premiumPaid, contracts);
  const value = currentPremium == null ? null : contractCost(currentPremium, contracts);
  if (cost == null) return { cost: null, value: null, pnl: null, pnlPct: null };
  if (value == null) return { cost, value: null, pnl: null, pnlPct: null };
  const pnl = roundMoney(value - cost);
  const pnlPct = cost === 0 ? null : roundMoney((pnl / cost) * 100);
  return { cost, value, pnl, pnlPct };
}

export function payoffLong({ type, strike, premium, contracts }) {
  const p = Number(premium);
  const k = Number(strike);
  const maxLoss = contractCost(p, contracts);
  if (!Number.isFinite(p) || !Number.isFinite(k) || maxLoss == null) return null;
  if (type === 'call') {
    return {
      type,
      breakeven: roundPremium(k + p),
      maxLoss,
      maxGain: null,
      maxGainLabel: 'No cap — the stock can keep going up',
      explanation: `You start making money if the stock is above ${formatMoney(k + p)} at expiration. The most you can lose is the ${formatMoney(maxLoss)} you paid.`,
    };
  }
  if (type === 'put') {
    const maxGain = contractCost(k, contracts) != null ? roundMoney(contractCost(k, contracts) - maxLoss) : null;
    return {
      type,
      breakeven: roundPremium(k - p),
      maxLoss,
      maxGain,
      maxGainLabel: maxGain == null ? null : `${formatMoney(maxGain)} if the stock goes to $0`,
      explanation: `You start making money if the stock is below ${formatMoney(k - p)} at expiration. The most you can lose is the ${formatMoney(maxLoss)} you paid.`,
    };
  }
  return null;
}

export function createPortfolio() {
  return {
    version: 1,
    cash: STARTING_CASH,
    positions: [],
    history: [],
    createdAt: new Date().toISOString(),
  };
}

function clonePortfolio(portfolio) {
  return {
    ...portfolio,
    positions: portfolio.positions.map((p) => ({ ...p })),
    history: (portfolio.history || []).map((h) => ({ ...h })),
  };
}

export function buyToOpen(portfolio, order) {
  const next = clonePortfolio(portfolio);
  const contracts = Number(order.contracts);
  const premium = parseNumber(order.premium);
  const strike = parseNumber(order.strike);
  const symbol = normalizeSymbol(order.symbol);
  const type = order.type === 'put' ? 'put' : order.type === 'call' ? 'call' : null;

  if (!Number.isInteger(contracts) || contracts < 1 || contracts > 100) {
    return { ok: false, error: 'Pick a whole number of contracts between 1 and 100.', portfolio };
  }
  if (type == null) return { ok: false, error: 'Choose a call or a put.', portfolio };
  if (symbolError(symbol)) return { ok: false, error: symbolError(symbol), portfolio };
  if (premium == null || premium <= 0) {
    return { ok: false, error: 'No live premium is available for this contract, so it was not bought.', portfolio };
  }
  if (strike == null || strike <= 0) return { ok: false, error: 'That strike price is not valid.', portfolio };
  if (!order.expiration) return { ok: false, error: 'Pick an expiration date.', portfolio };

  const cost = contractCost(premium, contracts);
  if (cost == null) return { ok: false, error: 'Could not work out the cost.', portfolio };
  if (roundMoney(next.cash) + 1e-9 < cost) {
    return {
      ok: false,
      error: `Not enough practice cash. This would cost ${formatMoney(cost)}, and you have ${formatMoney(next.cash)}.`,
      portfolio,
    };
  }

  const position = {
    id: order.id || `p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    symbol,
    name: order.name || symbol,
    type,
    strike,
    expiration: order.expiration,
    contracts,
    premiumPaid: roundPremium(premium),
    cost,
    priceSource: order.priceSource || 'ask',
    openedAt: order.openedAt || new Date().toISOString(),
    estimated: Boolean(order.estimated),
  };
  next.cash = roundMoney(next.cash - cost);
  next.positions.push(position);
  return { ok: true, portfolio: next, position };
}

export function sellToClose(portfolio, { positionId, premium, priceSource, closedAt } = {}) {
  const next = clonePortfolio(portfolio);
  const idx = next.positions.findIndex((p) => p.id === positionId);
  if (idx < 0) return { ok: false, error: 'That contract is not in your account.', portfolio };
  const px = parseNumber(premium);
  if (px == null || px < 0) {
    return { ok: false, error: 'No live sell price is available for this contract, so it was not sold.', portfolio };
  }
  const pos = next.positions[idx];
  const proceeds = contractCost(px, pos.contracts);
  if (proceeds == null) return { ok: false, error: 'Could not work out the sale value.', portfolio };
  const pnl = roundMoney(proceeds - pos.cost);
  next.cash = roundMoney(next.cash + proceeds);
  next.positions.splice(idx, 1);
  const closed = {
    ...pos,
    closedAt: closedAt || new Date().toISOString(),
    closePremium: roundPremium(px),
    closeSource: priceSource || 'bid',
    proceeds,
    pnl,
    closeReason: 'sold',
  };
  next.history = [closed, ...(next.history || [])].slice(0, 50);
  return { ok: true, portfolio: next, closed };
}

/**
 * Options typically stop trading at the 4:00 PM ET close on expiration day.
 * After that (or on a later day) we settle at intrinsic value using the latest stock price.
 */
export function isExpired(expiration, now = new Date()) {
  if (!expiration) return false;
  const exp = String(expiration).slice(0, 10);
  const etDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
  if (etDate > exp) return true;
  if (etDate < exp) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return hour * 60 + minute >= 16 * 60;
}

export function settleExpired(portfolio, { now = new Date(), spots = {}, marketClosed = false } = {}) {
  const next = clonePortfolio(portfolio);
  const settled = [];
  const remaining = [];
  for (const pos of next.positions) {
    // If the calendar date is expiration and the session is already marked closed, settle too.
    const expired = isExpired(pos.expiration, now) || (
      String(pos.expiration).slice(0, 10) === new Intl.DateTimeFormat('en-CA', {
        timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      }).format(now) && marketClosed
    );
    if (!expired) {
      remaining.push(pos);
      continue;
    }
    const spot = parseNumber(spots[pos.symbol]);
    if (spot == null) {
      // Keep the position until we have a real price — never invent a settlement.
      remaining.push(pos);
      continue;
    }
    const per = intrinsicPerShare(pos.type, pos.strike, spot);
    const proceeds = contractCost(per, pos.contracts);
    next.cash = roundMoney(next.cash + proceeds);
    const closed = {
      ...pos,
      closedAt: now.toISOString(),
      closePremium: per,
      closeSource: 'intrinsic',
      proceeds,
      pnl: roundMoney(proceeds - pos.cost),
      closeReason: 'expired',
      settleSpot: spot,
    };
    settled.push(closed);
    next.history = [closed, ...(next.history || [])].slice(0, 50);
  }
  next.positions = remaining;
  return { portfolio: next, settled };
}

export function equity(portfolio, marks = {}) {
  let openValue = 0;
  for (const pos of portfolio.positions) {
    const mark = marks[pos.id];
    const value = mark == null ? pos.cost : contractCost(mark, pos.contracts);
    if (value != null) openValue += value;
  }
  return roundMoney((portfolio.cash || 0) + openValue);
}

// --- Black-Scholes used only when a real chain is unavailable, and always labeled estimated.

function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * ax);
  const y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
  return sign * y;
}

function normCdf(x) {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}

export function blackScholes({ spot, strike, years, rate = 0.04, vol = 0.25, type = 'call' }) {
  const S = Number(spot);
  const K = Number(strike);
  const T = Math.max(Number(years), 1 / 365);
  const r = Number(rate);
  const s = Math.max(Number(vol), 0.01);
  if (![S, K, T, r, s].every(Number.isFinite) || S <= 0 || K <= 0) return null;
  const sqrtT = Math.sqrt(T);
  const d1 = (Math.log(S / K) + (r + 0.5 * s * s) * T) / (s * sqrtT);
  const d2 = d1 - s * sqrtT;
  if (type === 'call') return roundPremium(S * normCdf(d1) - K * Math.exp(-r * T) * normCdf(d2));
  return roundPremium(K * Math.exp(-r * T) * normCdf(-d2) - S * normCdf(-d1));
}

export function thirdFriday(year, monthIndex) {
  const d = new Date(Date.UTC(year, monthIndex, 1));
  const dow = d.getUTCDay();
  const firstFriday = 1 + ((5 - dow + 7) % 7);
  const day = firstFriday + 14;
  return new Date(Date.UTC(year, monthIndex, day));
}

export function isoDateUTC(d) {
  return d.toISOString().slice(0, 10);
}

export function estimatedExpirations(from = new Date()) {
  const et = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(from);
  const [y, m, d] = et.split('-').map(Number);
  const out = [];
  // This week's Friday, then the next four monthly 3rd Fridays.
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const daysToFri = (5 - dow + 7) % 7;
  const thisFri = new Date(Date.UTC(y, m - 1, d + daysToFri));
  if (isoDateUTC(thisFri) >= et) out.push(isoDateUTC(thisFri));
  let yy = y;
  let mm = m - 1;
  for (let i = 0; i < 6 && out.length < 5; i++) {
    const fr = thirdFriday(yy, mm);
    const iso = isoDateUTC(fr);
    if (iso >= et && !out.includes(iso)) out.push(iso);
    mm += 1;
    if (mm > 11) { mm = 0; yy += 1; }
  }
  return out;
}

export function estimatedChain({ spot, asOf, vol = 0.25, rate = 0.04, expirations }) {
  const S = Number(spot);
  if (!Number.isFinite(S) || S <= 0) return null;
  const exps = expirations || estimatedExpirations(asOf ? new Date(asOf) : new Date());
  const strikes = [];
  const step = S >= 200 ? 5 : S >= 50 ? 2.5 : S >= 20 ? 1 : 0.5;
  const lo = Math.max(step, Math.round((S * 0.85) / step) * step);
  const hi = Math.round((S * 1.15) / step) * step;
  for (let k = lo; k <= hi + 1e-9; k = roundPremium(k + step)) strikes.push(roundPremium(k));

  const now = asOf ? new Date(asOf) : new Date();
  const expirationsOut = [];
  const byExpiration = {};
  for (const exp of exps) {
    const years = Math.max((new Date(`${exp}T16:00:00-05:00`) - now) / (365.25 * 24 * 3600 * 1000), 1 / 365);
    const calls = [];
    const puts = [];
    for (const strike of strikes) {
      const call = blackScholes({ spot: S, strike, years, rate, vol, type: 'call' });
      const put = blackScholes({ spot: S, strike, years, rate, vol, type: 'put' });
      calls.push({
        strike, bid: null, ask: null, last: call, volume: null, openInterest: null, iv: vol,
        estimated: true,
      });
      puts.push({
        strike, bid: null, ask: null, last: put, volume: null, openInterest: null, iv: vol,
        estimated: true,
      });
    }
    expirationsOut.push({ iso: exp, label: formatExpirationLabel(exp) });
    byExpiration[exp] = { calls, puts };
  }
  return {
    estimated: true,
    estimatedNote: `Estimated with the Black-Scholes formula, assuming ${Math.round(vol * 100)}% volatility and a ${Math.round(rate * 100)}% interest rate. This is not a real options market price.`,
    vol,
    rate,
    expirations: expirationsOut,
    byExpiration,
  };
}

export function formatExpirationLabel(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(date);
}

export function parseLongDate(text) {
  if (!text) return null;
  const t = String(text).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
  const months = {
    january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
    july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
    jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
  };
  const m = t.match(/^([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})$/);
  if (m && months[m[1].toLowerCase()]) {
    return `${m[3]}-${String(months[m[1].toLowerCase()]).padStart(2, '0')}-${String(Number(m[2])).padStart(2, '0')}`;
  }
  return null;
}

export function nyDateParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    weekday: get('weekday'),
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    iso: `${get('year')}-${get('month')}-${get('day')}`,
  };
}

/** Rough session status when an upstream feed does not say. Weekends = closed. Holidays are not fully listed. */
export function inferSession(now = new Date()) {
  const p = nyDateParts(now);
  const mins = p.hour * 60 + p.minute;
  const weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  const open = !weekend && mins >= 9 * 60 + 30 && mins < 16 * 60;
  const pre = !weekend && mins >= 4 * 60 && mins < 9 * 60 + 30;
  const after = !weekend && mins >= 16 * 60 && mins < 20 * 60;
  let status = 'closed';
  if (open) status = 'open';
  else if (pre) status = 'pre-market';
  else if (after) status = 'after-hours';
  return { status, weekend, et: p };
}
