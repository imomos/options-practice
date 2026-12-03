import {
  STARTING_CASH, STORAGE_KEY, MULTIPLIER,
  normalizeSymbol, symbolError, formatMoney, formatPct,
  buyPremium, sellPremium, midPrice, contractCost, payoffLong,
  createPortfolio, buyToOpen, sellToClose, settleExpired, equity, positionPnl,
  formatExpirationLabel,
} from '/lib.mjs';

const WATCH = ['AAPL', 'MSFT', 'NVDA', 'TSLA', 'AMZN', 'SPY', 'QQQ'];
const REFRESH_MS = 12_000;

const $ = (id) => document.getElementById(id);

const state = {
  portfolio: loadPortfolio(),
  quotes: {},
  symbol: 'AAPL',
  chain: null,
  selected: null, // { type, strike, row }
  session: null,
  fetchedAt: null,
  timer: null,
};

function loadPortfolio() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createPortfolio();
    const data = JSON.parse(raw);
    if (!data || typeof data.cash !== 'number' || !Array.isArray(data.positions)) return createPortfolio();
    data.history = data.history || [];
    return data;
  } catch {
    return createPortfolio();
  }
}

function savePortfolio() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.portfolio));
}

function clsDir(n) {
  if (n == null || n === 0) return 'flat';
  return n > 0 ? 'up' : 'down';
}

function fmtPx(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtInt(n) {
  if (n == null) return '—';
  return Number(n).toLocaleString('en-US');
}

function fmtIv(n) {
  if (n == null) return '—';
  return `${(n <= 1.5 ? n * 100 : n).toFixed(1)}%`;
}

function formatUpdated(iso) {
  if (!iso) return 'Last updated —';
  const d = new Date(iso);
  const s = d.toLocaleString('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  return `Last checked ${s} PT`;
}

function toast(msg) {
  let list = document.querySelector('.toast-list');
  if (!list) {
    list = document.createElement('div');
    list.className = 'toast-list';
    document.body.appendChild(list);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  list.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

async function api(path) {
  const res = await fetch(path, { headers: { accept: 'application/json' } });
  let data;
  try { data = await res.json(); } catch { data = { ok: false, error: 'The server sent a bad answer.' }; }
  if (!res.ok && !data.error) data.error = `Server error ${res.status}`;
  return data;
}

function renderMoney() {
  const marks = {};
  for (const pos of state.portfolio.positions) {
    const q = markFor(pos);
    if (q != null) marks[pos.id] = q;
  }
  $('cash').textContent = formatMoney(state.portfolio.cash);
  $('equity').textContent = formatMoney(equity(state.portfolio, marks));
  if (state.fetchedAt) $('updated').textContent = formatUpdated(state.fetchedAt);
  const sess = state.session;
  const pill = $('session-pill');
  if (sess) {
    pill.textContent = sess.label || sess.status;
    pill.className = `pill ${sess.status || ''}`;
  }
}

function renderTicker() {
  const parts = WATCH.map((sym) => {
    const q = state.quotes[sym];
    if (!q) return `<span class="tick"><span class="sym">${sym}</span><span class="flat">…</span></span>`;
    const sign = q.change > 0 ? '+' : '';
    return `<span class="tick"><span class="sym">${sym}</span><span class="${clsDir(q.change)}">${fmtPx(q.price)} ${sign}${fmtPx(q.change)} (${formatPct(q.changePct)})</span></span>`;
  });
  // Duplicate so the CSS scroll can loop cleanly.
  $('ticker').innerHTML = parts.join('') + parts.join('');
}

function renderWatch() {
  $('watch').innerHTML = WATCH.map((sym) => {
    const q = state.quotes[sym];
    const chg = q ? `<span class="chg ${clsDir(q.change)}">${q.change > 0 ? '+' : ''}${fmtPx(q.change)}</span>` : '';
    const active = state.symbol === sym ? ' active' : '';
    return `<button type="button" class="chip${active}" data-symbol="${sym}">${sym} ${chg}</button>`;
  }).join('');
  $('watch').querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => selectSymbol(btn.dataset.symbol));
  });
}

function renderQuote() {
  const q = state.quotes[state.symbol];
  const box = $('quote');
  if (!q) { box.hidden = true; return; }
  box.hidden = false;
  const sign = q.change > 0 ? '+' : '';
  const agree = q.crossCheck
    ? (q.crossCheck.agrees
      ? ` Checked against ${q.crossCheck.source}: ${fmtPx(q.crossCheck.price)}.`
      : ` ${q.crossCheck.source} showed ${fmtPx(q.crossCheck.price)} — feeds can differ a little when prices are delayed.`)
    : '';
  box.innerHTML = `
    <div class="name">${escapeHtml(q.name || q.symbol)} · ${escapeHtml(q.exchange || 'US market')}</div>
    <div class="px ${clsDir(q.change)}">${fmtPx(q.price)} <span>${sign}${fmtPx(q.change)} (${formatPct(q.changePct)})</span></div>
    <div class="meta">
      Delayed ${escapeHtml(q.source || 'public feed')}${q.asOf ? ` · as of ${escapeHtml(q.asOf)}` : ''}.${agree}
    </div>
  `;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function renderChain() {
  const note = $('chain-note');
  const err = $('chain-error');
  const chain = state.chain;
  if (!chain) {
    note.hidden = true;
    return;
  }
  err.hidden = !chain.error;
  if (chain.error) err.textContent = chain.error;

  if (chain.estimated) {
    note.hidden = false;
    note.className = 'note';
    note.textContent = chain.estimatedNote || 'These option prices are ESTIMATED, not from a real options market.';
  } else if (chain.ok) {
    note.hidden = false;
    note.className = 'note ok';
    const iv = chain.ivNote ? ` ${chain.ivNote}` : '';
    note.textContent = `Real delayed option prices from ${chain.source}. Last trade on the stock: ${chain.lastTrade || 'n/a'}.${iv}`;
  } else {
    note.hidden = true;
  }

  const sel = $('expiration');
  const exps = chain.expirations || [];
  sel.disabled = exps.length === 0;
  sel.innerHTML = exps.length
    ? exps.map((e) => `<option value="${e.iso}" ${e.iso === chain.selectedExpiration ? 'selected' : ''}>${escapeHtml(e.label || formatExpirationLabel(e.iso))}</option>`).join('')
    : '<option>No expirations available</option>';

  const months = chain.monthRanges || [];
  const monthWrap = $('month-wrap');
  if (months.length > 1) {
    monthWrap.hidden = false;
    const monthSel = $('month-range');
    const current = `${chain._from || ''}|${chain._to || ''}`;
    monthSel.innerHTML = months.map((m) => {
      const val = `${m.from}|${m.to}`;
      const selected = val === current || (m.from !== 'all' && chain.selectedExpiration && chain.selectedExpiration >= m.from && chain.selectedExpiration <= m.to);
      return `<option value="${escapeHtml(val)}" ${selected ? 'selected' : ''}>${escapeHtml(m.label)}</option>`;
    }).join('');
  } else {
    monthWrap.hidden = true;
  }

  renderSide('calls-body', chain.calls || [], 'call');
  renderSide('puts-body', chain.puts || [], 'put');
}

function renderSide(bodyId, rows, type) {
  const body = $(bodyId);
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">No contracts in this list.</td></tr>';
    return;
  }
  const spot = state.quotes[state.symbol]?.price;
  // Show a window around the stock price so beginners are not lost in deep strikes.
  let view = rows;
  if (spot && rows.length > 16) {
    const ranked = rows
      .map((r, i) => ({ i, dist: Math.abs(r.strike - spot) }))
      .sort((a, b) => a.dist - b.dist);
    const keep = new Set();
    for (const r of ranked.slice(0, 14)) keep.add(r.i);
    // Always include the selected strike.
    if (state.selected?.type === type) {
      const idx = rows.findIndex((r) => r.strike === state.selected.strike);
      if (idx >= 0) keep.add(idx);
    }
    view = rows.filter((_, i) => keep.has(i)).sort((a, b) => a.strike - b.strike);
  }
  body.innerHTML = view.map((row) => {
    const selected = state.selected && state.selected.type === type && state.selected.strike === row.strike;
    return `<tr class="${row.inTheMoney ? 'itm ' : ''}${selected ? 'selected' : ''}" data-type="${type}" data-strike="${row.strike}">
      <td>${fmtPx(row.strike)}</td>
      <td>${fmtPx(row.bid)}</td>
      <td>${fmtPx(row.ask)}</td>
      <td>${fmtPx(row.last)}</td>
      <td>${fmtInt(row.volume)}</td>
      <td>${fmtInt(row.openInterest)}</td>
      <td>${fmtIv(row.iv)}</td>
    </tr>`;
  }).join('');
  body.querySelectorAll('tr[data-strike]').forEach((tr) => {
    tr.addEventListener('click', () => {
      const type = tr.dataset.type;
      const strike = Number(tr.dataset.strike);
      const row = (type === 'call' ? state.chain.calls : state.chain.puts).find((r) => r.strike === strike);
      state.selected = { type, strike, row };
      renderChain();
      renderBuy();
      $('buy-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  });
}

function renderBuy() {
  const panel = $('buy-panel');
  const sel = state.selected;
  if (!sel || !state.chain) { panel.hidden = true; return; }
  panel.hidden = false;
  const q = sel.row;
  const buy = buyPremium(q);
  const payoff = buy.premium != null ? payoffLong({ type: sel.type, strike: sel.strike, premium: buy.premium, contracts: 1 }) : null;
  const name = state.quotes[state.symbol]?.name || state.symbol;
  const exp = state.chain.selectedExpiration;
  const kind = sel.type === 'call' ? 'CALL (you want the stock to go up)' : 'PUT (you want the stock to go down)';
  const est = q.estimated || state.chain.estimated
    ? '<p class="note">This premium is estimated, not a real market quote.</p>'
    : '';
  const can = buy.premium != null;
  $('buy-body').innerHTML = `
    <div class="buy-grid">
      <div>
        <strong>${escapeHtml(name)}</strong> · ${kind}<br>
        Strike ${formatMoney(sel.strike)} · Expires ${escapeHtml(formatExpirationLabel(exp))}
      </div>
      ${est}
      <div class="cost-line">
        ${can
          ? `Buy price (the <strong>${buy.source}</strong>): <strong>${formatMoney(buy.premium)}</strong> per share.
             One contract = 100 shares, so 1 contract costs <strong>${formatMoney(contractCost(buy.premium, 1))}</strong>.`
          : 'No live premium is available on this row, so it cannot be bought right now.'}
      </div>
      <form class="buy-form" id="buy-form">
        <label>Contracts
          <span class="hint">Whole number. Each is 100 shares.</span>
          <input type="number" id="contracts" min="1" max="100" step="1" value="1" ${can ? '' : 'disabled'}>
        </label>
        <div class="cost-line" id="live-cost"></div>
        <button class="btn success" type="submit" ${can ? '' : 'disabled'}>Buy with practice money</button>
      </form>
      ${payoff ? `<div class="payoff"><strong>If you hold until expiration</strong>${escapeHtml(payoff.explanation)}
        <div>Break-even stock price: <strong>${formatMoney(payoff.breakeven)}</strong></div>
        <div>Most you can lose: <strong>${formatMoney(payoff.maxLoss)}</strong> (the premium you pay)</div>
        <div>Most you can make: <strong>${payoff.maxGain == null ? payoff.maxGainLabel : formatMoney(payoff.maxGain)}</strong></div>
      </div>` : ''}
    </div>
  `;
  const form = $('buy-form');
  const contractsEl = $('contracts');
  const live = $('live-cost');
  const updateCost = () => {
    const n = Number(contractsEl.value);
    if (!can || !Number.isInteger(n) || n < 1) { live.textContent = ''; return; }
    const cost = contractCost(buy.premium, n);
    live.innerHTML = `${n} contract${n > 1 ? 's' : ''} would cost <strong>${formatMoney(cost)}</strong>. You have ${formatMoney(state.portfolio.cash)}.`;
  };
  updateCost();
  contractsEl.addEventListener('input', updateCost);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const contracts = Number(contractsEl.value);
    const result = buyToOpen(state.portfolio, {
      symbol: state.symbol,
      name,
      type: sel.type,
      strike: sel.strike,
      expiration: exp,
      contracts,
      premium: buy.premium,
      priceSource: buy.source,
      estimated: Boolean(q.estimated || state.chain.estimated),
    });
    if (!result.ok) { toast(result.error); return; }
    state.portfolio = result.portfolio;
    savePortfolio();
    renderMoney();
    renderPositions();
    toast(`Bought ${contracts} ${state.symbol} ${sel.type} at ${formatMoney(buy.premium)} (practice money).`);
  });
}

function markFor(pos) {
  if (state.chain && normalizeSymbol(state.chain.symbol || state.symbol) === pos.symbol && state.chain.byExpiration?.[pos.expiration]) {
    const side = pos.type === 'put' ? 'puts' : 'calls';
    const row = state.chain.byExpiration[pos.expiration][side].find((r) => r.strike === pos.strike);
    if (row) {
      const mid = midPrice(row);
      if (mid != null) return mid;
      const sell = sellPremium(row);
      if (sell.premium != null) return sell.premium;
    }
  }
  return state._marks?.[posKey(pos)] ?? null;
}

function posKey(pos) {
  return `${pos.symbol}|${pos.type}|${pos.strike}|${pos.expiration}`;
}

function renderPositions() {
  const root = $('positions');
  const list = state.portfolio.positions;
  if (!list.length) {
    root.innerHTML = '<p class="lead">You do not have any practice contracts yet. Pick a stock, tap a call or put, and buy one with virtual money.</p>';
  } else {
    root.className = 'positions';
    root.innerHTML = list.map((pos) => {
      const current = markFor(pos);
      const pnl = positionPnl({ premiumPaid: pos.premiumPaid, contracts: pos.contracts, currentPremium: current });
      const sell = current == null ? { premium: null } : sellPremiumFromMark(pos, current);
      const dir = clsDir(pnl.pnl);
      return `<article class="pos" data-id="${escapeHtml(pos.id)}">
        <div>
          <h3>${escapeHtml(pos.symbol)} ${pos.type.toUpperCase()} ${formatMoney(pos.strike)}</h3>
          <div class="detail">
            ${pos.contracts} contract${pos.contracts > 1 ? 's' : ''} · expires ${escapeHtml(formatExpirationLabel(pos.expiration))}
            · paid ${formatMoney(pos.premiumPaid)} (${pos.priceSource})
            ${pos.estimated ? ' · estimated price' : ''}
          </div>
          <div class="detail">Now ${current == null ? 'waiting for a live price' : formatMoney(current)} · value ${pnl.value == null ? '—' : formatMoney(pnl.value)}</div>
        </div>
        <div>
          <div class="pnl ${dir}">${pnl.pnl == null ? '—' : formatMoney(pnl.pnl)} <span>${pnl.pnlPct == null ? '' : formatPct(pnl.pnlPct)}</span></div>
          <button type="button" class="btn danger sell-btn" ${sell.premium == null ? 'disabled' : ''}>Sell to close${sell.premium == null ? '' : ` at ${formatMoney(sell.premium)}`}</button>
        </div>
      </article>`;
    }).join('');
    root.querySelectorAll('.sell-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.closest('.pos').dataset.id;
        const pos = state.portfolio.positions.find((p) => p.id === id);
        if (!pos) return;
        const sell = liveSell(pos);
        if (sell.premium == null) { toast('No live sell price is available yet.'); return; }
        if (!confirm(`Sell ${pos.contracts} ${pos.symbol} ${pos.type} for ${formatMoney(sell.premium)} each (the ${sell.source})? This is practice money only.`)) return;
        const result = sellToClose(state.portfolio, { positionId: pos.id, premium: sell.premium, priceSource: sell.source });
        if (!result.ok) { toast(result.error); return; }
        state.portfolio = result.portfolio;
        savePortfolio();
        renderMoney();
        renderPositions();
        toast(`Sold. Practice P&L: ${formatMoney(result.closed.pnl)}.`);
      });
    });
  }

  const hist = state.portfolio.history || [];
  $('history-wrap').hidden = hist.length === 0;
  $('history').innerHTML = hist.slice(0, 12).map((h) => {
    const why = h.closeReason === 'expired' ? `expired and settled at ${formatMoney(h.closePremium)} (stock ${formatMoney(h.settleSpot)})` : `sold at ${formatMoney(h.closePremium)}`;
    return `<div class="history-item">${escapeHtml(h.symbol)} ${h.type} ${formatMoney(h.strike)} · ${why} · P&L ${formatMoney(h.pnl)}</div>`;
  }).join('');
}

function sellPremiumFromMark(pos, mark) {
  return { premium: mark, source: 'mid' };
}

function liveSell(pos) {
  if (state.chain && normalizeSymbol(state.chain.symbol || state.symbol) === pos.symbol && state.chain.byExpiration?.[pos.expiration]) {
    const side = pos.type === 'put' ? 'puts' : 'calls';
    const row = state.chain.byExpiration[pos.expiration][side].find((r) => r.strike === pos.strike);
    if (row) return sellPremium(row);
  }
  const mark = markFor(pos);
  return mark == null ? { premium: null, source: null } : { premium: mark, source: 'mid' };
}

async function loadQuotes() {
  const extra = new Set(WATCH);
  extra.add(state.symbol);
  for (const p of state.portfolio.positions) extra.add(p.symbol);
  const data = await api(`/api/quotes?symbols=${[...extra].join(',')}`);
  if (data.quotes) {
    for (const q of data.quotes) state.quotes[q.symbol] = q;
  }
  state.session = data.session || state.session;
  state.fetchedAt = data.fetchedAt || new Date().toISOString();
  if (data.errors) {
    const blocked = Object.entries(data.errors).filter(([, msg]) => /crypto|IBIT/i.test(msg));
    if (blocked.length) $('search-error').hidden = false;
  }
  renderTicker();
  renderWatch();
  renderQuote();
  renderMoney();
  return data;
}

async function settleIfNeeded() {
  const spots = {};
  for (const pos of state.portfolio.positions) {
    if (state.quotes[pos.symbol]?.price != null) spots[pos.symbol] = state.quotes[pos.symbol].price;
  }
  const marketClosed = !state.session || state.session.status === 'closed' || state.session.status === 'after-hours';
  const result = settleExpired(state.portfolio, { now: new Date(), spots, marketClosed });
  if (result.settled.length) {
    state.portfolio = result.portfolio;
    savePortfolio();
    for (const s of result.settled) {
      toast(`${s.symbol} ${s.type} expired and was settled for ${formatMoney(s.proceeds)}.`);
    }
    renderMoney();
    renderPositions();
  }
}

async function loadChain({ expiration, from, to } = {}) {
  const params = new URLSearchParams();
  if (expiration) params.set('expiration', expiration);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const qs = params.toString();
  const data = await api(`/api/options/${encodeURIComponent(state.symbol)}${qs ? `?${qs}` : ''}`);
  data._from = from;
  data._to = to;
  state.chain = data;
  if (data.quote) state.quotes[data.quote.symbol || state.symbol] = { ...state.quotes[data.quote.symbol || state.symbol], ...data.quote, crossCheck: data.crossCheck || data.quote.crossCheck };
  if (data.fetchedAt) state.fetchedAt = data.fetchedAt;
  // Keep a mark cache so positions in this chain can be priced.
  state._marks = state._marks || {};
  if (data.byExpiration) {
    for (const pos of state.portfolio.positions) {
      const block = data.byExpiration[pos.expiration];
      if (!block || pos.symbol !== state.symbol) continue;
      const row = (pos.type === 'put' ? block.puts : block.calls).find((r) => r.strike === pos.strike);
      if (!row) continue;
      const mid = midPrice(row);
      const sell = sellPremium(row);
      if (mid != null) state._marks[posKey(pos)] = mid;
      else if (sell.premium != null) state._marks[posKey(pos)] = sell.premium;
    }
  }
  renderQuote();
  renderChain();
  renderBuy();
  renderPositions();
  renderMoney();
  return data;
}

async function selectSymbol(raw) {
  const errBox = $('search-error');
  const symbol = normalizeSymbol(raw);
  const err = symbolError(symbol);
  if (err) {
    errBox.hidden = false;
    errBox.textContent = err;
    return;
  }
  errBox.hidden = true;
  state.symbol = symbol;
  state.selected = null;
  state.chain = null;
  $('symbol-input').value = symbol;
  renderWatch();
  await loadQuotes();
  await loadChain();
  await settleIfNeeded();
}

async function refresh() {
  try {
    await loadQuotes();
    if (state.symbol) {
      await loadChain({
        expiration: state.chain?.selectedExpiration,
        from: state.chain?._from,
        to: state.chain?._to,
      });
    }
    await settleIfNeeded();
  } catch (e) {
    console.warn('refresh failed', e);
  }
}

function bind() {
  $('search-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    selectSymbol($('symbol-input').value);
  });
  $('expiration').addEventListener('change', () => {
    state.selected = null;
    loadChain({ expiration: $('expiration').value });
  });
  $('month-range').addEventListener('change', () => {
    const [from, to] = $('month-range').value.split('|');
    state.selected = null;
    if (from === 'all') loadChain();
    else loadChain({ from, to });
  });
  $('reset-btn').addEventListener('click', () => {
    if (!confirm(`Reset your practice account to ${formatMoney(STARTING_CASH)} and erase these practice trades?`)) return;
    state.portfolio = createPortfolio();
    savePortfolio();
    renderMoney();
    renderPositions();
    toast('Practice account reset to $10,000.');
  });
}

async function start() {
  bind();
  renderMoney();
  renderPositions();
  renderWatch();
  $('symbol-input').value = state.symbol;
  try {
    const status = await api('/api/status');
    if (status.session) {
      state.session = {
        status: status.session.status,
        label: status.session.status === 'open' ? 'Market is open' : status.session.status === 'closed' ? 'Market is closed' : status.session.status,
      };
    }
    renderMoney();
  } catch { /* first paint can use quotes instead */ }
  await selectSymbol(state.symbol);
  state.timer = setInterval(refresh, REFRESH_MS);
}

start();

void MULTIPLIER;
