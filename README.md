# Options Practice

A very simple web app for practicing **stock options with virtual money** and **real delayed US stock prices**.

- Practice money only — **not real trading**. No brokerage account, no Alpaca, no API keys.
- You start with **$10,000** of fake cash. It is saved in this browser (`localStorage`) until you hit Reset.
- You can **buy to open long calls and long puts only**. You cannot sell (write) a contract you do not already own.
- One contract = **100 shares**. Cost = premium × 100 × number of contracts. The app will not let you spend more cash than you have.
- Open contracts show a live value and P&L. You can **sell to close** at the current bid (or mid/last if no bid).
- A simple payoff helper shows **break-even** and **max loss** (the premium you paid).
- Contracts that expire are **settled automatically** at intrinsic value once the expiration date has passed (after the 4:00 PM ET close on expiration day).

Default watchlist: AAPL, MSFT, NVDA, TSLA, AMZN, SPY, QQQ. Crypto and **IBIT** are blocked.

## How to run on a Mac

You need [Node.js](https://nodejs.org/) 18 or newer. In Terminal:

```zsh
export PATH=/usr/local/bin:/opt/homebrew/bin:$PATH
node -v
cd /path/to/options-practice
npm start
```

Then open **http://localhost:43190** in your browser.

To use another port:

```zsh
PORT=43190 npm start
```

Optional tests (needs a network connection for the live-quote checks):

```zsh
npm test
```

To stop the app, press `Ctrl+C` in that Terminal window.

If you want it to keep running while the Mac sleeps:

```zsh
cd /path/to/options-practice
nohup caffeinate -i npm start > ~/options-practice.log 2>&1 &
```

This is a standalone folder. It does not touch any other trading app.

## Data sources

The small server only **reads** public, delayed market data and passes it to the page. Nothing is written to a broker.

| Need | Primary | Cross-check / fallback |
|---|---|---|
| Stock / ETF last price, day change | Nasdaq delayed quote (`api.nasdaq.com`) | CNBC public quote cache. Yahoo Finance is a last resort (it is often rate-limited). |
| Options chain (strike, bid, ask, last, volume, open interest, expirations) | Nasdaq delayed option chain | Yahoo options, if Nasdaq has no chain. |
| Implied volatility | Only when the feed includes it (Yahoo, if used). Nasdaq’s delayed chain typically does **not** include IV, and the page will show "—". | |
| If no real chain exists for a symbol | A **Black-Scholes estimate**, clearly labeled “estimated”, assuming 25% volatility and a 4% interest rate. Estimated premiums are never shown as live market prices. | |

Prices are delayed. The page shows **last checked** time in Pacific Time and whether the regular session is open or closed.

When this project was built (Dec 3, 2026, shortly after midnight PT), Nasdaq and CNBC both printed **AAPL $350.95**, change **−$0.24**. SPY was within a few cents across the two feeds ($738.82 vs $738.86). Yahoo Finance and Cboe were not usable from the build machine (Yahoo HTTP 429, Cboe Cloudflare block). Stooq was also blocked. Those fallbacks stay in the server in case they work from your Mac.

Be gentle with refresh: quotes are cached for 12 seconds and option chains for 45 seconds so the public feeds are not hammered. These unofficial endpoints can rate-limit or change without notice.

## What’s in the folder

- `server.mjs` — Node 18+ static file server plus `/api` proxy. Built-in modules only; no `npm install`.
- `lib.mjs` — practice-account math (cost, P&L, payoff, expire-and-settle). Used by the page and the tests.
- `public/` — the web page (`index.html`, `styles.css`, `app.js`).
- `test.mjs` — unit tests plus live HTTP checks.

Useful URLs:

- `GET /` — the app
- `GET /healthz` — liveness
- `GET /api/quotes?symbols=AAPL,MSFT,SPY`
- `GET /api/quote/AAPL`
- `GET /api/options/AAPL`
- `GET /api/options/AAPL?expiration=2026-12-04`
- `GET /api/options/SPY?from=2026-12-03&to=2026-12-31`

## Known limits

- Delayed, unofficial public data — not a live brokerage feed.
- Nasdaq option chains are fetched by month/date range. Far-dated contracts appear after you pick that month.
- Implied vol is often missing on the Nasdaq delayed chain.
- Bid/ask can be missing overnight; the app will refuse to buy or sell rather than invent a price.
- Holiday closures are taken from the feed when present; otherwise the clock (weekends and 9:30 a.m.–4:00 p.m. ET) is used.
- Practice cash lives only in this browser. A Reset, a different browser, or cleared site data starts over at $10,000.
- Not investment advice. For learning only.

## Public deploy (optional, not required)

This can run as a **Render Web Service** (not a static site), because it needs the tiny Node proxy. The free Web Service plan is enough: start command `npm start`, Node 18+, `PORT` is provided automatically. There are **no secrets and no paid add-ons**.

Caveats: Render’s outbound IP may be rate-limited by Nasdaq/CNBC/Yahoo the same way any datacenter IP can; the app already caches and has fallbacks. The unofficial feeds may also block some clouds. Put the repo on GitHub, create a Web Service pointing at this folder, and deploy only if you accept those limits. Do not attach a database or a paid instance unless you choose to.
