// Token Radar v3 dashboard: renders window.RADAR (written by main.ts) with no
// network. Tabs: ranked board with filters and a per-protocol detail view,
// live traded tokens, blind tests (held-out predictions), the comparables the
// value curve was fitted on, and methods with full accounting. The page also
// refits both models in the browser from the embedded peer data and checks
// the coefficients against the program's.
'use strict';
const R = window.RADAR;
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const usd = (n) => {
  if (n === null || n === undefined) return '—';
  const a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'k';
  return '$' + n.toFixed(a < 10 && n % 1 ? 2 : 0);
};
const pct = (x) => (x * 100).toFixed(1) + '%';
const num = (x, d = 3) => Number(x).toFixed(d);

const state = { tab: 'board', q: '', cat: '', chain: '', verdict: '', sort: 'ev', detail: null };

function applyHash() {
  const h = new URLSearchParams(location.hash.replace(/^#/, ''));
  if (h.get('tab')) state.tab = h.get('tab');
  if (h.get('detail')) { state.detail = h.get('detail'); state.tab = 'board'; }
  if (h.get('verdict')) state.verdict = h.get('verdict');
  if (h.get('cat')) state.cat = h.get('cat');
  if (h.get('q')) state.q = h.get('q');
  if (h.get('sort')) state.sort = h.get('sort');
}

function proofStrip() {
  const vm = R.value_model, om = R.odds_model, ac = R.accounting;
  $('#p-auc').textContent = num(om.loo_auc);
  $('#p-brier').textContent = num(om.loo_brier);
  $('#p-wf').textContent = '×' + num(vm.wf_multiple, 2);
  $('#p-loo').textContent = num(vm.loo_mean);
  $('#p-verdicts').textContent = R.verdict_counts.FARM + ' FARM';
  const catAside = Object.entries(ac.set_aside_reasons).filter(([k]) => k.includes('category')).reduce((s, [, v]) => s + v, 0);
  const verAside = Object.entries(ac.set_aside_reasons).filter(([k]) => k.includes('versioned')).reduce((s, [, v]) => s + v, 0);
  const wordAside = ac.set_aside - catAside - verAside;
  $('#integrity').innerHTML =
    `Integrity: <b>${ac.total} = ${ac.ranked} ranked + ${ac.with_token} with-token + ${ac.set_aside} set aside</b> ` +
    `(${catAside} in wrapped/staked/bridged/exchange categories, ${verAside} versioned pools, ${wordAside} wrapped-name products). ` +
    `Value curve <span class="mono">ln(mcap) = ${num(vm.coefficients.intercept)} + ${num(vm.coefficients.ln_tvl)}·ln(TVL)` +
    `${vm.terms.includes('cat_lending') ? ` − ${num(Math.abs(vm.coefficients.cat_lending))}·Lending` : ''}</span>, Huber fit on ` +
    `<b>${vm.comparables} of ${vm.traded_total} traded tokens</b> (${vm.excluded_versioned} versioned pool and ${vm.excluded_ratio} outside the ${vm.ratio_band}× mcap/TVL band excluded by name-free rules); ` +
    `the middle half of traded tokens fetch <b>${num(vm.band_lo, 2)}×–${num(vm.band_hi, 2)}×</b> the curve. ` +
    `Odds: logistic fit on <b>${om.peers} peers</b> (${om.traded_peers} traded + ${om.ranked_peers} ranked), LOO AUC <b>${num(om.loo_auc)}</b>, Brier <b>${num(om.loo_brier)}</b> vs ${num(om.base_brier)} base. ` +
    `Terms that failed either held-out test stay out — the tests are printed under Blind tests. Rank ranges from ${R.bootstraps} seeded bootstrap refits. ` +
    `This page refits both models in your browser from the embedded data and checks them against the program's numbers (Methods tab).`;
}

// ---------- board ----------
function boardRows() {
  let rows = R.rows.slice();
  if (state.q) { const q = state.q.toLowerCase(); rows = rows.filter((r) => r.name.toLowerCase().includes(q) || r.slug.includes(q)); }
  if (state.cat) rows = rows.filter((r) => r.category === state.cat);
  if (state.chain) rows = rows.filter((r) => r.chains.includes(state.chain));
  if (state.verdict) rows = rows.filter((r) => r.farm.verdict === state.verdict);
  const key = { ev: (r) => r.expected_value_usd, value: (r) => r.value_if_launched_usd, odds: (r) => r.token_odds, tvl: (r) => r.tvl_usd, net: (r) => r.farm.best_net, gross: (r) => r.farm.gross_per_1000 }[state.sort];
  rows.sort((a, b) => key(b) - key(a) || a.rank - b.rank);
  return rows;
}

function verdictChip(r) {
  return `<span class="chip ${r.farm.verdict}">${r.farm.verdict}</span>`;
}

function detailHtml(r) {
  const vm = R.value_model, om = R.odds_model;
  const tiers = r.farm.tiers.map((t) =>
    `<tr><td>$${t.deposit}</td><td>${usd(t.gross)}</td><td>${usd(t.gas)}</td><td>${usd(t.bridge)}</td><td>${usd(t.opportunity)}</td><td><b>${t.net >= 0 ? '+' : ''}${usd(t.net)}</b></td></tr>`).join('');
  const anchors = r.anchors.map((a) =>
    `<tr><td class="l">${esc(a.name)}</td><td>${usd(a.tvl_usd)}</td><td>${usd(a.mcap_usd)}</td><td>${num(a.multiple, 2)}×</td></tr>`).join('');
  const steps = r.farm_steps.map((s, i) => `<li>${esc(s)}</li>`).join('');
  const topWeights = Object.entries(om.weights).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 8)
    .map(([k, v]) => `<tr><td class="l mono">${esc(k)}</td><td>${v >= 0 ? '+' : ''}${num(v, 2)}</td></tr>`).join('');
  return `<section class="detail" id="detail">
    <button class="close" id="closeDetail">Close ✕</button>
    <h2>#${r.rank} ${esc(r.name)} ${verdictChip(r)}</h2>
    <p class="meta">${esc(r.category ?? 'Uncategorized')} · ${r.chains.map(esc).join(', ')} · TVL ${usd(r.tvl_usd)} · 7d ${r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + num(r.change_7d, 1) + '%'} · listed ${esc(r.listed_at ?? '—')} (${r.age_days === null ? 'age unknown' : r.age_days + ' days'}) · bootstrap rank range #${r.rank_p10}–#${r.rank_p90}</p>
    <div class="big3">
      <div class="cell"><div class="num">${usd(r.value_if_launched_usd)}</div><div class="lab">value if a token launches (band ${usd(r.value_band_lo_usd)}–${usd(r.value_band_hi_usd)})</div></div>
      <div class="cell"><div class="num">${pct(r.token_odds)}</div><div class="lab">12-month token odds (peer-calibrated)</div></div>
      <div class="cell"><div class="num">${usd(r.expected_value_usd)}</div><div class="lab">expected value (bootstrap middle half ${usd(r.ev_p25_usd)}–${usd(r.ev_p75_usd)})</div></div>
    </div>
    <div class="grid2">
      <div>
        <h3>Value: size curve + price anchors</h3>
        <p>ln(mcap) = ${num(vm.coefficients.intercept)} + ${num(vm.coefficients.ln_tvl)}·ln(TVL)${vm.terms.includes('cat_lending') ? ` − ${num(Math.abs(vm.coefficients.cat_lending))}·Lending` : ''}, Huber fit on ${vm.comparables} traded comparables (R² ${num(vm.r2, 2)}). The five traded tokens nearest by size:</p>
        <table><tr><th class="l">Anchor</th><th>TVL</th><th>Market cap</th><th>mcap/TVL</th></tr>${anchors}</table>
        <h3>Odds: what moves it</h3>
        <p>Logistic fit on ${om.peers} peers; LOO AUC ${num(om.loo_auc)}, Brier ${num(om.loo_brier)}. Largest standardized weights:</p>
        <table><tr><th class="l">Feature</th><th>Weight</th></tr>${topWeights}</table>
      </div>
      <div>
        <h3>Farm math: ${r.farm.verdict}</h3>
        <p>Expected share = 10% × expected value × deposit/TVL. Cheapest chain <b>${esc(r.farm.chain)}</b> at ${usd(r.farm.gas_per_tx)}/tx × 6, bridge $2, opportunity 5%/yr over ${r.farm.hold_days} days. Break-even deposit: <b>${r.farm.breakeven_deposit === null ? 'none — expected share per dollar is below the 5%/yr opportunity cost at any size' : '$' + r.farm.breakeven_deposit.toLocaleString('en-US')}</b>. Gross per $1,000 farmed: ${usd(r.farm.gross_per_1000)}.</p>
        <table><tr><th>Deposit</th><th>Gross</th><th>Gas</th><th>Bridge</th><th>Opportunity</th><th>Net</th></tr>${tiers}</table>
        <h3>Farm plan</h3>
        <ol>${steps}</ol>
      </div>
    </div>
  </section>`;
}

function renderBoard() {
  const cats = [...new Set(R.rows.map((r) => r.category).filter(Boolean))].sort();
  const chains = [...new Set(R.rows.flatMap((r) => r.chains))].sort();
  const rows = boardRows();
  const det = state.detail ? R.rows.find((r) => r.slug === state.detail) : null;
  const body = rows.map((r) => `<tr data-slug="${esc(r.slug)}">
    <td><b>#${r.rank}</b><span class="sub rankrange">range ${r.rank_p10}–${r.rank_p90}</span></td>
    <td class="name l">${esc(r.name)}<span class="sub">${esc(r.category ?? '')} · ${r.chains.slice(0, 3).map(esc).join(', ')}${r.chains.length > 3 ? ' +' + (r.chains.length - 3) : ''}</span></td>
    <td>${usd(r.tvl_usd)}</td>
    <td>${usd(r.value_if_launched_usd)}<span class="sub">${usd(r.value_band_lo_usd)}–${usd(r.value_band_hi_usd)}</span></td>
    <td>${pct(r.token_odds)}<span class="oddsbar"><i style="width:${Math.round(r.token_odds * 100)}%"></i></span></td>
    <td><b>${usd(r.expected_value_usd)}</b></td>
    <td>${verdictChip(r)}<span class="sub">best ${r.farm.best_net >= 0 ? '+' : ''}${usd(r.farm.best_net)} @ $${r.farm.best_deposit}</span></td>
  </tr>`).join('');
  $('#app').innerHTML = `
    <div class="controls">
      <label>Search<input id="q" type="search" value="${esc(state.q)}" placeholder="protocol name"></label>
      <label>Category<select id="cat"><option value="">All categories</option>${cats.map((c) => `<option ${c === state.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Chain<select id="chain"><option value="">All chains</option>${chains.map((c) => `<option ${c === state.chain ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
      <label>Verdict<select id="verdict"><option value="">All verdicts</option>${['FARM', 'THIN', 'SKIP'].map((v) => `<option ${v === state.verdict ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      <label>Sort by<select id="sort">
        <option value="ev" ${state.sort === 'ev' ? 'selected' : ''}>Expected value</option>
        <option value="value" ${state.sort === 'value' ? 'selected' : ''}>Value if launched</option>
        <option value="odds" ${state.sort === 'odds' ? 'selected' : ''}>Token odds</option>
        <option value="tvl" ${state.sort === 'tvl' ? 'selected' : ''}>TVL</option>
        <option value="net" ${state.sort === 'net' ? 'selected' : ''}>Best farm net</option>
        <option value="gross" ${state.sort === 'gross' ? 'selected' : ''}>Gross per $1,000</option>
      </select></label>
      <span class="count">${rows.length} of ${R.rows.length} ranked protocols · click a row for its detail</span>
    </div>
    ${det ? detailHtml(det) : ''}
    <table><thead><tr><th>Rank</th><th class="l">Protocol</th><th>TVL</th><th>Value if launched</th><th>12-mo odds</th><th>Expected value</th><th>Farm verdict</th></tr></thead><tbody>${body}</tbody></table>`;
  $('#q').addEventListener('input', (e) => { state.q = e.target.value; renderBoard(); $('#q').focus(); $('#q').setSelectionRange(state.q.length, state.q.length); });
  $('#cat').addEventListener('change', (e) => { state.cat = e.target.value; renderBoard(); });
  $('#chain').addEventListener('change', (e) => { state.chain = e.target.value; renderBoard(); });
  $('#verdict').addEventListener('change', (e) => { state.verdict = e.target.value; renderBoard(); });
  $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; renderBoard(); });
  document.querySelectorAll('tbody tr[data-slug]').forEach((tr) => tr.addEventListener('click', () => { state.detail = tr.dataset.slug; renderBoard(); $('#detail').scrollIntoView({ behavior: 'smooth' }); }));
  const close = $('#closeDetail');
  if (close) close.addEventListener('click', () => { state.detail = null; renderBoard(); });
}

// ---------- live tokens ----------
function renderLive() {
  const body = R.live.map((r, i) => `<tr><td>${i + 1}</td><td class="name l">${esc(r.name)}<span class="sub">${esc(r.category ?? '')} · ${r.chains.slice(0, 3).map(esc).join(', ')}</span></td><td>${usd(r.tvl_usd)}</td><td><b>${usd(r.mcap_usd)}</b></td><td>${num(r.multiple, 2)}×</td><td>${r.change_7d === null ? '—' : (r.change_7d >= 0 ? '+' : '') + num(r.change_7d, 1) + '%'}</td><td>${esc(r.listed_at ?? '—')}</td></tr>`).join('');
  $('#app').innerHTML = `<div class="card"><h3>Live tokens: the market's own values</h3>
    <p>All ${R.live.length} protocols whose token trades with a market cap in the snapshot, by market cap. The value curve is fitted on the ${R.value_model.comparables} of these that pass the name-free exclusions; the odds model's positive peers are these ${R.live.length}. They are shown at market value, never mixed into the ranked board.</p></div>
    <table><thead><tr><th>#</th><th class="l">Protocol</th><th>TVL</th><th>Market cap</th><th>mcap/TVL</th><th>7d</th><th>Listed</th></tr></thead><tbody>${body}</tbody></table>`;
}

// ---------- blind tests ----------
function scatterSvg() {
  const pts = R.value_model.comparables_table;
  const W = 560, H = 380, pad = 46;
  const xs = pts.map((p) => Math.log10(p.loo_predicted_usd)), ys = pts.map((p) => Math.log10(p.mcap_usd));
  const lo = Math.min(...xs, ...ys) - 0.3, hi = Math.max(...xs, ...ys) + 0.3;
  const X = (v) => pad + ((v - lo) / (hi - lo)) * (W - pad - 12);
  const Y = (v) => H - pad - ((v - lo) / (hi - lo)) * (H - pad - 12);
  const circles = pts.map((p) => `<circle cx="${X(Math.log10(p.loo_predicted_usd)).toFixed(1)}" cy="${Y(Math.log10(p.mcap_usd)).toFixed(1)}" r="3.4" fill="#22d3ee" opacity="0.75"><title>${esc(p.name)}: predicted ${usd(p.loo_predicted_usd)}, actual ${usd(p.mcap_usd)}</title></circle>`).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Leave-one-out predicted vs actual market cap, log scale">
    <line x1="${X(lo)}" y1="${Y(lo)}" x2="${X(hi)}" y2="${Y(hi)}" stroke="#fbbf24" stroke-width="1.6" stroke-dasharray="5 4"/>
    ${circles}
    <text x="${W / 2}" y="${H - 8}" fill="#a9bcd9" font-size="13" text-anchor="middle">LOO predicted market cap (log $)</text>
    <text x="14" y="${H / 2}" fill="#a9bcd9" font-size="13" text-anchor="middle" transform="rotate(-90 14 ${H / 2})">actual market cap (log $)</text>
  </svg>`;
}

function renderBlind() {
  const vm = R.value_model, om = R.odds_model;
  const termRows = vm.term_tests.map((t) =>
    `<tr><td class="l mono">${esc(t.term)}</td><td>${num(t.loo_mean)}</td><td>${num(t.wf_med_factor, 2)}×</td><td>${t.kept ? '<span class="pass">kept</span>' : '<span class="fail">stays out</span>'}</td></tr>`).join('');
  const bandRows = vm.band_sensitivity.map((b) =>
    `<tr><td>${b.band}×</td><td>${b.comparables}</td><td>${num(b.loo_mean)}</td><td>×${num(b.wf_multiple, 2)}</td><td>${b.band === vm.ratio_band ? '<b>primary</b>' : ''}</td></tr>`).join('');
  const wfRows = om.wf_sensitivity.map((w) =>
    `<tr><td>${esc(w.cutoff)}</td><td>${w.train} / ${w.test}</td><td>${num(w.auc)}</td><td>${num(w.brier)}</td></tr>`).join('');
  const cal = om.calibration.map((c) =>
    `<div class="calbar"><span style="width:64px">${esc(c.bin)}</span><span class="track"><span class="pred" style="width:${Math.round(c.predicted * 100)}%"></span><span class="obs" style="width:${Math.round(c.observed * 100)}%"></span></span><span>pred ${pct(c.predicted)} · obs ${pct(c.observed)} · n=${c.n}</span></div>`).join('');
  const worst = om.peer_rows.slice().sort((a, b) => Math.abs(b.loo_odds - b.label) - Math.abs(a.loo_odds - a.label)).slice(0, 14)
    .map((p) => `<tr><td class="l">${esc(p.name)}<span class="sub">${esc(p.category ?? '')}</span></td><td>${p.label ? 'trades' : 'pre-token'}</td><td>${pct(p.loo_odds)}</td><td>${usd(p.tvl_usd)}</td></tr>`).join('');
  $('#app').innerHTML = `
    <div class="grid2">
      <div class="card"><h3>Value curve, blind: leave-one-out predictions</h3>
        <p>Each comparable predicted by a curve fitted without it. LOO mean abs log error <b>${num(vm.loo_mean)}</b> vs flat median multiple <b>${num(vm.loo_flat_mean)}</b>; median miss <b>${num(vm.loo_med_factor, 2)}×</b> vs flat ${num(vm.loo_flat_med_factor, 2)}×. Walk-forward (fit listed before ${esc(vm.wf_cutoff)}, test after; ${vm.wf_train} train / ${vm.wf_test} test): median miss <b>${num(vm.wf_med_factor, 2)}×</b> vs flat ${num(vm.wf_flat_med_factor, 2)}× = <b>×${num(vm.wf_multiple, 2)} tighter</b>.</p>
        ${scatterSvg()}
      </div>
      <div class="card"><h3>Token odds, blind: calibration</h3>
        <p>Leave-one-out odds on ${om.peers} peers: AUC <b>${num(om.loo_auc)}</b>, Brier <b>${num(om.loo_brier)}</b> vs ${num(om.base_brier)} for the base rate (${pct(om.prevalence)}). 5-fold CV: AUC ${num(om.cv_auc)}, Brier ${num(om.cv_brier)}. Blue = mean predicted, amber = observed launch rate, by predicted decile.</p>
        ${cal}
        <h3 style="margin-top:16px">Walk-forward odds (listing-date splits)</h3>
        <p>Fit on peers listed before the cutoff, test after. Younger test cohorts have had less time to launch, so ranking power drops — stated, not hidden:</p>
        <table><tr><th>Cutoff</th><th>Train / test</th><th>AUC</th><th>Brier</th></tr>${wfRows}</table>
      </div>
    </div>
    <div class="grid2">
      <div class="card"><h3>Extra value terms: tested twice, kept only if both improve</h3>
        <p>Base curve LOO ${num(vm.base_loo_mean)}, walk-forward median miss ${num(vm.base_wf_med_factor, 2)}×. Each candidate added alone:</p>
        <table><tr><th class="l">Term</th><th>LOO</th><th>WF median miss</th><th>Verdict</th></tr>${termRows}</table>
        <h3 style="margin-top:16px">Exclusion-band sensitivity (base curve)</h3>
        <table><tr><th>Band</th><th>Comparables</th><th>LOO</th><th>WF multiple</th><th></th></tr>${bandRows}</table>
      </div>
      <div class="card"><h3>Odds: the model's worst blind calls</h3>
        <p>The 14 peers whose leave-one-out odds missed most — the honest error surface, not a highlight reel:</p>
        <table><tr><th class="l">Protocol</th><th>Actual</th><th>LOO odds</th><th>TVL</th></tr>${worst}</table>
      </div>
    </div>`;
}

// ---------- comparables ----------
function renderComps() {
  const vm = R.value_model;
  const body = vm.comparables_table.slice().sort((a, b) => b.tvl_usd - a.tvl_usd).map((c) =>
    `<tr><td class="l">${esc(c.name)}<span class="sub">${esc(c.category ?? '')}</span></td><td>${usd(c.tvl_usd)}</td><td>${usd(c.mcap_usd)}</td><td>${usd(c.predicted_usd)}</td><td>${num(c.ratio, 2)}×</td><td>${esc(c.listed_at ?? '—')}</td></tr>`).join('');
  $('#app').innerHTML = `<div class="card"><h3>The ${vm.comparables} comparables the value curve was fitted on</h3>
    <p>Of ${vm.traded_total} traded tokens: ${vm.excluded_versioned} excluded as a versioned pool whose token is its parent's, ${vm.excluded_ratio} excluded because mcap/TVL falls outside [1/${vm.ratio_band}, ${vm.ratio_band}] — outside that band a token's value is set by float structure or monetary premium, not protocol size. No protocol is named by either rule. Ratio = actual ÷ curve; the middle half fetch ${num(vm.band_lo, 2)}×–${num(vm.band_hi, 2)}×.</p></div>
    <table><thead><tr><th class="l">Protocol</th><th>TVL</th><th>Actual mcap</th><th>Curve</th><th>Actual ÷ curve</th><th>Listed</th></tr></thead><tbody>${body}</tbody></table>`;
}

// ---------- browser refit ----------
function solveLin(Ain, bin) {
  const n = bin.length, A = Ain.map((r) => r.slice()), b = bin.slice();
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    if (piv !== col) { const t = A[col]; A[col] = A[piv]; A[piv] = t; const tb = b[col]; b[col] = b[piv]; b[piv] = tb; }
    const d = A[col][col] === 0 ? 1e-12 : A[col][col];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col] / d;
      if (!f) continue;
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  return b.map((v, i) => v / (A[i][i] === 0 ? 1e-12 : A[i][i]));
}
function wls(X, y, w) {
  const d = X[0].length, A = Array.from({ length: d }, () => new Array(d).fill(0)), b = new Array(d).fill(0);
  X.forEach((row, i) => row.forEach((x, j) => { b[j] += w[i] * x * y[i]; row.forEach((x2, k) => { A[j][k] += w[i] * x * x2; }); }));
  for (let j = 0; j < d; j++) A[j][j] += 1e-9;
  return solveLin(A, b);
}
const med = (v) => { const s = v.slice().sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function huberFit(X, y) {
  let beta = wls(X, y, y.map(() => 1));
  for (let it = 0; it < 100; it++) {
    const r = y.map((yi, i) => yi - X[i].reduce((s, x, j) => s + x * beta[j], 0));
    const m = med(r), s = 1.4826 * med(r.map((v) => Math.abs(v - m))) + 1e-9;
    const next = wls(X, y, r.map((v) => { const u = Math.abs(v) / (1.345 * s); return u <= 1 ? 1 : 1 / u; }));
    const delta = Math.max(...next.map((v, j) => Math.abs(v - beta[j])));
    beta = next;
    if (delta < 1e-10) break;
  }
  return beta;
}
function browserRefit() {
  const vm = R.value_model;
  const comps = vm.comparables_table;
  const useLending = vm.terms.includes('cat_lending');
  const X = comps.map((c) => [1, Math.log(c.tvl_usd), ...(useLending ? [c.category === 'Lending' ? 1 : 0] : [])]);
  const y = comps.map((c) => Math.log(c.mcap_usd));
  const beta = huberFit(X, y);
  const mine = { intercept: beta[0], ln_tvl: beta[1], ...(useLending ? { cat_lending: beta[2] } : {}) };
  const rows = Object.keys(mine).map((k) => {
    const diff = Math.abs(mine[k] - vm.coefficients[k]);
    return `<tr><td class="l mono">${esc(k)}</td><td>${num(vm.coefficients[k])}</td><td>${num(mine[k])}</td><td>${diff < 0.01 ? '<span class="pass">match</span>' : '<span class="fail">diff ' + num(diff) + '</span>'}</td></tr>`;
  }).join('');
  // odds refit: logistic IRLS on embedded peers with the program's feature recipe
  const peers = R.odds_model.peer_rows;
  const base = peers.reduce((s, p) => s + p.label, 0) / peers.length;
  const rate = (key) => { const m = new Map(); peers.forEach((p) => { const k = key(p), e = m.get(k) || [0, 0]; e[0] += p.label; e[1]++; m.set(k, e); }); const o = new Map(); m.forEach((v, k) => o.set(k, (v[0] + 8 * base) / (v[1] + 8))); return o; };
  const catRate = rate((p) => p.category ?? 'none'), chainRate = rate((p) => p.chains[0] ?? 'none');
  const asOf = Date.parse(R.as_of + 'T00:00:00Z');
  const CATS = R.odds_model.features.filter((f) => f.startsWith('cat_')).map((f) => f.slice(4));
  const feats = (p) => {
    const age = p.listed_at ? Math.max(0, Math.floor((asOf - Date.parse(p.listed_at + 'T00:00:00Z')) / 86400000)) : null;
    const a = age ?? 365, lt = Math.log(p.tvl_usd), la = Math.log1p(a), cr = catRate.get(p.category ?? 'none') ?? base;
    const f = { lntvl: lt, lntvl_sq: (lt - 18) ** 2 / 10, lnage: la, age_years: a / 365, log_chains: Math.log1p(p.chains.length), n_chains: p.chains.length,
      growth: Math.max(-50, Math.min(50, p.change_7d ?? 0)) / 10, growth_missing: p.change_7d === null ? 1 : 0, age_missing: age === null ? 1 : 0,
      category_peer_rate: cr, first_chain_peer_rate: chainRate.get(p.chains[0] ?? 'none') ?? base,
      age_0_90: a < 90 ? 1 : 0, age_90_180: a >= 90 && a < 180 ? 1 : 0, age_180_365: a >= 180 && a < 365 ? 1 : 0, age_365_730: a >= 365 && a < 730 ? 1 : 0, age_730_1460: a >= 730 && a < 1460 ? 1 : 0, age_1460_plus: a >= 1460 ? 1 : 0,
      ethereum: p.chains.includes('Ethereum') ? 1 : 0, solana: p.chains.includes('Solana') ? 1 : 0, base: p.chains.includes('Base') ? 1 : 0, arbitrum: p.chains.includes('Arbitrum') ? 1 : 0,
      tvl_50m_plus: p.tvl_usd >= 5e7 ? 1 : 0, tvl_500m_plus: p.tvl_usd >= 5e8 ? 1 : 0, age_x_category_rate: la * cr, lntvl_x_lnage: lt * la / 10 };
    CATS.forEach((c) => { f['cat_' + c] = p.category === c ? 1 : 0; });
    return R.odds_model.features.map((k) => f[k]);
  };
  const Xo = peers.map(feats), yo = peers.map((p) => p.label);
  const d = Xo[0].length, mu = [], sd = [];
  for (let j = 0; j < d; j++) { const col = Xo.map((r) => r[j]), m = col.reduce((s, v) => s + v, 0) / col.length; mu.push(m); sd.push(Math.sqrt(col.reduce((s, v) => s + (v - m) ** 2, 0) / col.length) + 1e-9); }
  const Xs = Xo.map((r) => [1, ...r.map((v, j) => (v - mu[j]) / sd[j])]);
  let betaO = new Array(d + 1).fill(0);
  const sig = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  for (let it = 0; it < 200; it++) {
    const g = new Array(d + 1).fill(0), H = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    Xs.forEach((row, i) => {
      const p = sig(row.reduce((s, x, j) => s + x * betaO[j], 0)), w = Math.max(p * (1 - p), 1e-6);
      row.forEach((x, j) => { g[j] += x * (yo[i] - p); row.forEach((x2, k) => { H[j][k] += x * x2 * w; }); });
    });
    for (let j = 1; j <= d; j++) { g[j] -= 2 * betaO[j]; H[j][j] += 2; }
    H[0][0] += 1e-9;
    const step = solveLin(H, g);
    betaO = betaO.map((v, j) => v + step[j]);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  let maxDiff = 0;
  R.odds_model.features.forEach((f, j) => { maxDiff = Math.max(maxDiff, Math.abs(betaO[j + 1] - R.odds_model.weights[f])); });
  return { rows, oddsLine: `Odds refit in browser: ${R.odds_model.features.length} weights recomputed from the ${peers.length} embedded peers; largest difference vs the program's weights <b>${num(maxDiff, 4)}</b> ${maxDiff < 0.01 ? '<span class="pass">— match</span>' : '<span class="fail">— differs</span>'}.` };
}

// ---------- methods ----------
function renderMethods() {
  const ac = R.accounting, vm = R.value_model, om = R.odds_model;
  const refit = browserRefit();
  const aside = R.set_aside.slice(0, 30).map((s) => `<tr><td class="l">${esc(s.name)}</td><td>${esc(s.category ?? '')}</td><td>${usd(s.tvl_usd)}</td><td class="l">${esc(s.reason)}</td></tr>`).join('');
  $('#app').innerHTML = `
    <div class="grid2">
      <div class="card"><h3>Accounting: all ${ac.total} protocols</h3>
        <dl class="kv">
          <dt>Ranked</dt><dd><b>${ac.ranked}</b> — no token recorded, not a wrapped/staked/bridged/versioned/exchange product. Covers all ${ac.watchlist} watchlist slugs; ${ac.ranked_below_floor} sit below the $50M watchlist floor (the floor is a floor, never a ceiling).</dd>
          <dt>With a token</dt><dd><b>${ac.with_token}</b> — of these, ${ac.traded} trade with a market cap; ${ac.token_no_mcap} record a token with no market cap and are neither ranked nor odds peers.</dd>
          <dt>Set aside</dt><dd><b>${ac.set_aside}</b> — ${Object.entries(ac.set_aside_reasons).map(([k, v]) => `${v} ${esc(k)}`).join('; ')}.</dd>
          <dt>Odds peers</dt><dd><b>${om.peers}</b> = ${om.traded_peers} traded + ${om.ranked_peers} ranked. Base launch rate ${pct(om.prevalence)}.</dd>
        </dl>
        <h3 style="margin-top:16px">Largest set-aside protocols</h3>
        <table><tr><th class="l">Protocol</th><th>Category</th><th>TVL</th><th class="l">Why set aside</th></tr>${aside}</table>
      </div>
      <div>
        <div class="card"><h3>Models</h3>
          <p><b>Value if launched:</b> <span class="mono">ln(mcap) = ${num(vm.coefficients.intercept)} ± ${num(vm.coefficient_se.intercept, 2)} + (${num(vm.coefficients.ln_tvl)} ± ${num(vm.coefficient_se.ln_tvl)})·ln(TVL)${vm.terms.includes('cat_lending') ? ` + (${num(vm.coefficients.cat_lending)} ± ${num(vm.coefficient_se.cat_lending)})·Lending` : ''}</span> — Huber robust fit (c=1.345) on ${vm.comparables} comparables, R² ${num(vm.r2, 2)}, coefficient errors from ${R.bootstraps} seeded bootstrap refits. Extra terms were admitted only if they improved <i>both</i> leave-one-out error and the walk-forward median miss; the test table is under Blind tests.</p>
          <p><b>Token odds:</b> logistic regression (L2=2, standardized features) on ${om.peers} peers — size, age and age buckets, chain count and chain flags, 7-day growth, smoothed category and first-chain peer launch rates, and category indicators. Estimand, stated plainly: the snapshot is cross-sectional, so the odds estimate how often protocols <i>with this profile</i> carry a traded token; read them as peer-calibrated 12-month launch propensities for ranking, not as promises. Walk-forward by listing date is weaker (see Blind tests) because young cohorts have had less time to launch.</p>
          <p><b>Expected value</b> = value-if-launched × odds. board.json's <span class="mono">implied_value_usd</span> is this expected value; <span class="mono">value_if_launched_usd</span> and <span class="mono">token_odds</span> carry the two factors.</p>
          <p><b>Farm verdicts:</b> gross = 10% × expected value × deposit/TVL at $100/$250/$500/$1,000; costs = 6 × cheapest-chain gas + $2 bridge + 5%/yr × deposit × hold/365 (hold 60/45/30 days by age &lt;180/&lt;365/older). FARM: best net ≥ $10 · THIN: best net &gt; $0 · SKIP: otherwise. Counts: ${R.verdict_counts.FARM} FARM, ${R.verdict_counts.THIN} THIN, ${R.verdict_counts.SKIP} SKIP. Most large-TVL protocols are SKIP for small deposits — the pro-rata share is diluted and the 5%/yr opportunity cost exceeds the expected share per dollar; each detail view states the break-even deposit or that none exists.</p>
        </div>
        <div class="card"><h3>Browser refit check</h3>
          <p>This page refitted both models from the embedded data just now:</p>
          <table><tr><th class="l">Coefficient</th><th>Program</th><th>Browser</th><th></th></tr>${refit.rows}</table>
          <p>${refit.oddsLine}</p>
          <p>Determinism: mulberry32 PRNG seeded 20261213 for bootstraps and CV folds, slug tie-breaks everywhere, no clock or network in the program. Two runs produce identical bytes.</p>
        </div>
      </div>
    </div>`;
}

function render() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  if (state.tab === 'board') renderBoard();
  else if (state.tab === 'live') renderLive();
  else if (state.tab === 'blind') renderBlind();
  else if (state.tab === 'comps') renderComps();
  else renderMethods();
  $('#app').setAttribute('aria-busy', 'false');
}

applyHash();
proofStrip();
document.querySelectorAll('#tabs button').forEach((b) => b.addEventListener('click', () => { state.tab = b.dataset.tab; render(); }));
render();
if (state.detail) { const d = $('#detail'); if (d) setTimeout(() => window.scrollTo(0, d.getBoundingClientRect().top + window.scrollY - 8), 120); }
