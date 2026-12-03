import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import {
  STARTING_CASH, contractCost, buyPremium, sellPremium, midPrice, parseNumber,
  buyToOpen, sellToClose, settleExpired, createPortfolio, payoffLong,
  positionPnl, symbolError, normalizeSymbol, isExpired, parseLongDate,
  blackScholes, estimatedChain, formatMoney, equity, intrinsicPerShare,
} from './lib.mjs';
import { createServer as createAppServer, getQuote, getOptions } from './server.mjs';

test('contract cost uses the 100-share multiplier', () => {
  assert.equal(contractCost(2.5, 1), 250);
  assert.equal(contractCost(3.3, 2), 660);
  assert.equal(contractCost(0, 1), 0);
  assert.equal(contractCost(-1, 1), null);
});

test('buy uses ask, sell uses bid, mid is the average', () => {
  const q = { bid: 1.93, ask: 2.04, last: 1.94 };
  assert.deepEqual(buyPremium(q), { premium: 2.04, source: 'ask' });
  assert.deepEqual(sellPremium(q), { premium: 1.93, source: 'bid' });
  assert.equal(midPrice(q), 1.99);
  assert.equal(buyPremium({ last: 3 }).source, 'last');
  assert.equal(sellPremium({ bid: '--', ask: '--', last: 0 }).premium, 0);
  assert.equal(buyPremium({ bid: '--', ask: '--', last: '--' }).premium, null);
});

test('parseNumber understands market shorthand', () => {
  assert.equal(parseNumber('$350.95'), 350.95);
  assert.equal(parseNumber('+1.08'), 1.08);
  assert.equal(parseNumber('-0.07%'), -0.07);
  assert.equal(parseNumber('1,441'), 1441);
  assert.equal(parseNumber('--'), null);
  assert.equal(parseNumber('N/A'), null);
});

test('blocked symbols include IBIT and crypto', () => {
  assert.match(symbolError('IBIT'), /crypto|IBIT/i);
  assert.match(symbolError('btc-usd'), /crypto|IBIT/i);
  assert.equal(symbolError('AAPL'), null);
  assert.equal(symbolError('SPY'), null);
  assert.equal(normalizeSymbol(' aapl '), 'AAPL');
});

test('buy to open spends cash and rejects if short', () => {
  let p = createPortfolio();
  assert.equal(p.cash, STARTING_CASH);
  const bought = buyToOpen(p, {
    symbol: 'AAPL', type: 'call', strike: 350, expiration: '2026-12-04',
    contracts: 1, premium: 3.30, priceSource: 'ask',
  });
  assert.equal(bought.ok, true);
  assert.equal(bought.portfolio.cash, 9670);
  assert.equal(bought.portfolio.positions.length, 1);
  const tooBig = buyToOpen(bought.portfolio, {
    symbol: 'AAPL', type: 'call', strike: 350, expiration: '2026-12-04',
    contracts: 100, premium: 20, priceSource: 'ask',
  });
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.error, /Not enough practice cash/);
  assert.equal(tooBig.portfolio.cash, 9670);
});

test('sell to close returns bid proceeds and records P&L', () => {
  const start = buyToOpen(createPortfolio(), {
    symbol: 'AAPL', type: 'call', strike: 350, expiration: '2026-12-04',
    contracts: 2, premium: 3.30, id: 'p1',
  });
  const sold = sellToClose(start.portfolio, { positionId: 'p1', premium: 3.00, priceSource: 'bid' });
  assert.equal(sold.ok, true);
  assert.equal(sold.closed.proceeds, 600);
  assert.equal(sold.closed.pnl, -60);
  assert.equal(sold.portfolio.positions.length, 0);
  assert.equal(sold.portfolio.cash, STARTING_CASH - 660 + 600);
  assert.equal(sold.portfolio.history[0].closeReason, 'sold');
});

test('refuses a buy or sell when no real premium exists', () => {
  const p = createPortfolio();
  const bought = buyToOpen(p, { symbol: 'AAPL', type: 'put', strike: 350, expiration: '2026-12-04', contracts: 1, premium: null });
  assert.equal(bought.ok, false);
  const sold = sellToClose(p, { positionId: 'nope', premium: 1 });
  assert.equal(sold.ok, false);
});

test('payoff helper: long call and long put break-even and max loss', () => {
  const call = payoffLong({ type: 'call', strike: 350, premium: 3.3, contracts: 1 });
  assert.equal(call.breakeven, 353.3);
  assert.equal(call.maxLoss, 330);
  assert.equal(call.maxGain, null);
  const put = payoffLong({ type: 'put', strike: 350, premium: 2.05, contracts: 2 });
  assert.equal(put.breakeven, 347.95);
  assert.equal(put.maxLoss, 410);
  assert.equal(put.maxGain, 70000 - 410);
});

test('P&L is value minus premium paid', () => {
  const pnl = positionPnl({ premiumPaid: 5, contracts: 1, currentPremium: 8 });
  assert.equal(pnl.cost, 500);
  assert.equal(pnl.value, 800);
  assert.equal(pnl.pnl, 300);
  assert.equal(pnl.pnlPct, 60);
});

test('expired contracts settle at intrinsic value only when a spot is known', () => {
  const opened = buyToOpen(createPortfolio(), {
    symbol: 'AAPL', type: 'call', strike: 100, expiration: '2020-01-17',
    contracts: 1, premium: 2, id: 'old',
  });
  const noSpot = settleExpired(opened.portfolio, { now: new Date('2026-12-03T20:00:00Z'), spots: {} });
  assert.equal(noSpot.settled.length, 0);
  assert.equal(noSpot.portfolio.positions.length, 1);
  const done = settleExpired(opened.portfolio, { now: new Date('2026-12-03T20:00:00Z'), spots: { AAPL: 350 } });
  assert.equal(done.settled.length, 1);
  assert.equal(done.settled[0].proceeds, 25000); // (350-100)*100
  assert.equal(done.settled[0].closeReason, 'expired');
  assert.equal(done.portfolio.positions.length, 0);
  assert.equal(done.portfolio.cash, STARTING_CASH - 200 + 25000);

  const put = buyToOpen(createPortfolio(), {
    symbol: 'AAPL', type: 'put', strike: 10, expiration: '2020-01-17',
    contracts: 1, premium: 1, id: 'put1',
  });
  const worthless = settleExpired(put.portfolio, { now: new Date('2026-12-03T20:00:00Z'), spots: { AAPL: 350 } });
  assert.equal(worthless.settled[0].proceeds, 0);
});

test('isExpired is true after the 4pm ET close on expiration day', () => {
  // 1:00 PM PT = 4:00 PM ET on Dec 4, 2026 (Friday).
  assert.equal(isExpired('2026-12-04', new Date('2026-12-04T21:00:00Z')), true);
  assert.equal(isExpired('2026-12-04', new Date('2026-12-04T20:59:00Z')), false);
  assert.equal(isExpired('2026-12-05', new Date('2026-12-04T21:00:00Z')), false);
  assert.equal(isExpired('2026-12-03', new Date('2026-12-04T10:00:00Z')), true);
});

test('parseLongDate reads Nasdaq group labels', () => {
  assert.equal(parseLongDate('December 4, 2026'), '2026-12-04');
  assert.equal(parseLongDate('January 15, 2027'), '2027-01-15');
  assert.equal(parseLongDate('2026-12-04'), '2026-12-04');
});

test('Black-Scholes call is at least intrinsic and estimated chains are labeled', () => {
  const call = blackScholes({ spot: 100, strike: 100, years: 1, rate: 0.04, vol: 0.25, type: 'call' });
  const put = blackScholes({ spot: 100, strike: 100, years: 1, rate: 0.04, vol: 0.25, type: 'put' });
  assert.ok(call > 0 && put > 0);
  // Rough put-call parity: call - put ≈ S - K e^{-rT}
  const parity = 100 - 100 * Math.exp(-0.04);
  assert.ok(Math.abs((call - put) - parity) < 0.05);
  const chain = estimatedChain({ spot: 350.95, asOf: '2026-12-03T08:00:00Z' });
  assert.equal(chain.estimated, true);
  assert.match(chain.estimatedNote, /estimated/i);
  assert.ok(chain.expirations.length >= 1);
});

test('formatMoney and equity helpers', () => {
  assert.equal(formatMoney(10000), '$10,000.00');
  assert.equal(formatMoney(-12.5), '-$12.50');
  const p = buyToOpen(createPortfolio(), {
    symbol: 'MSFT', type: 'put', strike: 470, expiration: '2026-12-18',
    contracts: 1, premium: 5, id: 'x',
  }).portfolio;
  assert.equal(equity(p, { x: 5 }), STARTING_CASH);
  assert.equal(equity(p, { x: 8 }), STARTING_CASH + 300);
  assert.equal(intrinsicPerShare('call', 350, 355), 5);
  assert.equal(intrinsicPerShare('put', 350, 340), 10);
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { port, close: () => new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve())) };
}

test('healthz and static page', async () => {
  const app = createAppServer();
  const { port, close } = await listen(app);
  try {
    const health = await (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.paperOnly, true);
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(html, /Practice money only/);
    assert.match(html, /not real trading/i);
  } finally {
    await close();
  }
});

test('live quotes: AAPL matches a second source, watchlist loads, IBIT is blocked', async () => {
  const app = createAppServer();
  const { port, close } = await listen(app);
  try {
    const aapl = await (await fetch(`http://127.0.0.1:${port}/api/quote/AAPL`)).json();
    assert.equal(aapl.ok, true, aapl.error || 'AAPL quote failed');
    assert.equal(typeof aapl.quote.price, 'number');
    assert.ok(aapl.quote.price > 50, `unexpected AAPL price ${aapl.quote.price}`);
    assert.equal(aapl.delayed, true);
    assert.ok(aapl.fetchedAt);
    assert.ok(aapl.crossCheck, 'expected a CNBC cross-check on AAPL');
    assert.equal(aapl.crossCheck.agrees, true, `feeds disagreed: ${JSON.stringify(aapl.crossCheck)}`);
    // Keep this for the report: both sources and the printed price.
    console.log(`  AAPL primary ${aapl.quote.source} ${aapl.quote.price}  check ${aapl.crossCheck.source} ${aapl.crossCheck.price}`);

    const blocked = await fetch(`http://127.0.0.1:${port}/api/quote/IBIT`);
    assert.equal(blocked.status, 400);
    const blockedJson = await blocked.json();
    assert.match(blockedJson.error, /crypto|IBIT/i);

    const batch = await (await fetch(`http://127.0.0.1:${port}/api/quotes?symbols=AAPL,MSFT,NVDA,TSLA,AMZN,SPY,QQQ`)).json();
    assert.equal(batch.ok, true);
    const syms = batch.quotes.map((q) => q.symbol).sort();
    assert.deepEqual(syms, ['AAPL', 'AMZN', 'MSFT', 'NVDA', 'QQQ', 'SPY', 'TSLA']);
    for (const q of batch.quotes) assert.equal(typeof q.price, 'number');
    if (batch.session) console.log(`  session: ${batch.session.status} (${batch.session.label})`);
  } finally {
    await close();
  }
});

test('live options chain for AAPL is real (not estimated) and has bid/ask', async () => {
  const app = createAppServer();
  const { port, close } = await listen(app);
  try {
    const chain = await (await fetch(`http://127.0.0.1:${port}/api/options/AAPL`)).json();
    assert.equal(chain.ok, true, chain.error || 'options failed');
    assert.equal(chain.estimated, false, `expected a real chain, got estimated: ${chain.estimatedNote || chain.source}`);
    assert.match(chain.source, /Nasdaq/i);
    assert.ok(chain.expirations.length >= 1);
    assert.ok(chain.calls.length >= 5, `only ${chain.calls.length} calls`);
    const atm = chain.calls.reduce((best, row) => {
      const spot = chain.quote?.price;
      if (!spot) return best || row;
      if (!best) return row;
      return Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best;
    }, null);
    assert.ok(atm, 'no ATM call');
    assert.ok(atm.bid != null || atm.ask != null || atm.last != null, 'ATM row had no prices');
    const buy = buyPremium(atm);
    assert.ok(buy.premium > 0, 'ATM call had no usable premium');
    console.log(`  AAPL ${chain.selectedExpiration} ATM call strike ${atm.strike} ask/last ${buy.premium} (${buy.source}) vol ${atm.volume} oi ${atm.openInterest}`);
    // ETF chain
    const spy = await (await fetch(`http://127.0.0.1:${port}/api/options/SPY`)).json();
    assert.equal(spy.ok, true, spy.error || 'SPY options failed');
    assert.equal(spy.estimated, false);
    assert.ok(spy.calls.length >= 5);
  } finally {
    await close();
  }
});

test('headless buy then sell against a live AAPL chain', async () => {
  const app = createAppServer();
  const { port, close } = await listen(app);
  try {
    const chain = await (await fetch(`http://127.0.0.1:${port}/api/options/AAPL`)).json();
    assert.equal(chain.ok, true);
    assert.equal(chain.estimated, false);
    const row = chain.calls.find((r) => buyPremium(r).premium && sellPremium(r).premium && buyPremium(r).premium < 15)
      || chain.calls.find((r) => buyPremium(r).premium);
    assert.ok(row, 'no callable row');
    const buy = buyPremium(row);
    let book = createPortfolio();
    const opened = buyToOpen(book, {
      symbol: 'AAPL',
      type: 'call',
      strike: row.strike,
      expiration: chain.selectedExpiration,
      contracts: 1,
      premium: buy.premium,
      priceSource: buy.source,
    });
    assert.equal(opened.ok, true);
    assert.equal(opened.portfolio.cash, STARTING_CASH - contractCost(buy.premium, 1));
    const sell = sellPremium(row);
    const closed = sellToClose(opened.portfolio, { positionId: opened.position.id, premium: sell.premium, priceSource: sell.source });
    assert.equal(closed.ok, true);
    assert.equal(closed.portfolio.positions.length, 0);
    const expectedPnl = contractCost(sell.premium, 1) - contractCost(buy.premium, 1);
    assert.equal(closed.closed.pnl, expectedPnl);
    console.log(`  live buy/sell AAPL ${chain.selectedExpiration} ${row.strike}c  buy ${buy.premium} (${buy.source}) sell ${sell.premium} (${sell.source}) pnl ${closed.closed.pnl}`);
  } finally {
    await close();
  }
});

// Direct helper smoke test so failures are not only HTTP-shaped.
test('getQuote/getOptions helpers return data or a clear error', async () => {
  const q = await getQuote('MSFT');
  assert.equal(q.ok, true, q.error);
  const o = await getOptions('MSFT');
  assert.equal(o.ok, true, o.error);
});
