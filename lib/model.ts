// Token Radar v3 model: one sealed DefiLlama snapshot in, one ranked board out.
//
// Ranking: expected value = (value if a token launches) x (12-month token odds).
//
// Value-if-launched: a size curve ln(mcap) = a + b*ln(TVL) (+ any extra term that
// passes both held-out tests), Huber robust fit on the snapshot's traded tokens
// after name-free exclusions (a versioned pool whose token is its parent's, and
// mcap/TVL outside [1/30, 30]: outside that band a token's value is dominated
// by float structure or monetary premium, not protocol size; the dashboard
// shows the validation at wider and narrower bands too). Held out twice:
// leave-one-out and walk-forward
// (fit on comparables listed before the median listing date, test after),
// each against a flat median-multiple baseline.
//
// Token odds: logistic regression on the 326 launch peers (128 protocols whose
// token trades today + the 198 ranked pre-token protocols), features from the
// snapshot only (size, age, chains, growth, category and first-chain peer rates).
// Held out by leave-one-out, 5-fold cross-validation, and a walk-forward split
// at the peers' median listing date. The snapshot is cross-sectional, so the
// odds are peer-calibrated launch propensities, not promises; the dashboard
// states the estimand and its limits.
//
// Farm verdicts: expected airdrop share = 10% of expected value x deposit/TVL
// (pro-rata; Arbitrum's 11.62% user share is the cited anchor for the 10%),
// at deposit tiers $100/$250/$500/$1,000, costs netted to the dollar
// (6 transactions at the cheapest chain's gas, $2 bridge, 5%/yr opportunity
// cost over a 60/45/30-day hold by age). FARM: best net >= $10; THIN: best
// net > $0; SKIP: no tier nets positive. Each row also states its break-even
// deposit (the size at which net crosses $0), or that none exists.
//
// Rank ranges: 200 seeded bootstrap refits of both models. Everything is
// deterministic: seeded PRNG, slug tie-breaks, no clock, no network.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export class SnapshotError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotError'; }
}

export const MODEL_VERSION = 'radar-3';
const DAY_MS = 86_400_000;
const RATIO_BAND = 30;
const BOOTSTRAPS = 200;
const BOOT_SEED = 20261213;

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

// ---------- deterministic PRNG (mulberry32) ----------
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- small linear algebra (stdlib only) ----------
type Vec = number[];
type Mat = number[][];

function solve(Ain: Mat, bin: Vec): Vec {
  const n = bin.length;
  const A = Ain.map((r) => r.slice());
  const b = bin.slice();
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
    if (piv !== col) { const tr = A[col]!; A[col] = A[piv]!; A[piv] = tr; const tb = b[col]!; b[col] = b[piv]!; b[piv] = tb; }
    const d = A[col]![col]! === 0 ? 1e-12 : A[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c < n; c++) A[r]![c]! -= f * A[col]![c]!;
      b[r]! -= f * b[col]!;
    }
  }
  return b.map((v, i) => v / (A[i]![i]! === 0 ? 1e-12 : A[i]![i]!));
}

function wls(X: Mat, y: Vec, w: Vec, ridge = 1e-9): Vec {
  const d = X[0]!.length;
  const A: Mat = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const b: Vec = new Array<number>(d).fill(0);
  for (let i = 0; i < X.length; i++) {
    const wi = w[i]!;
    for (let j = 0; j < d; j++) {
      b[j]! += wi * X[i]![j]! * y[i]!;
      for (let k = 0; k < d; k++) A[j]![k]! += wi * X[i]![j]! * X[i]![k]!;
    }
  }
  for (let j = 0; j < d; j++) A[j]![j]! += ridge;
  return solve(A, b);
}

const median = (v: Vec): number => {
  const s = v.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const quantile = (v: Vec, q: number): number => {
  const s = v.slice().sort((a, b) => a - b);
  const at = q * (s.length - 1);
  const lo = Math.floor(at), hi = Math.ceil(at);
  return lo === hi ? s[lo]! : s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
};
const mean = (v: Vec): number => v.reduce((s, x) => s + x, 0) / v.length;

/** Huber robust linear fit (IRLS, c = 1.345, MAD scale). */
function huber(X: Mat, y: Vec): Vec {
  let beta = wls(X, y, y.map(() => 1));
  for (let it = 0; it < 100; it++) {
    const r = y.map((yi, i) => yi - X[i]!.reduce((s, x, j) => s + x * beta[j]!, 0));
    const med = median(r);
    const s = 1.4826 * median(r.map((v) => Math.abs(v - med))) + 1e-9;
    const w = r.map((v) => { const u = Math.abs(v) / (1.345 * s); return u <= 1 ? 1 : 1 / u; });
    const next = wls(X, y, w);
    const delta = Math.max(...next.map((v, j) => Math.abs(v - beta[j]!)));
    beta = next;
    if (delta < 1e-10) break;
  }
  return beta;
}

const sigmoid = (z: number): number => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

interface LogitModel { beta: Vec; mu: Vec; sd: Vec; }

function fitLogit(X: Mat, y: Vec, l2 = 2): LogitModel {
  const d = X[0]!.length;
  const mu: Vec = [], sd: Vec = [];
  for (let j = 0; j < d; j++) {
    const col = X.map((r) => r[j]!);
    const m = mean(col);
    mu.push(m);
    sd.push(Math.sqrt(mean(col.map((v) => (v - m) ** 2))) + 1e-9);
  }
  const Xs: Mat = X.map((r) => [1, ...r.map((v, j) => (v - mu[j]!) / sd[j]!)]);
  let beta: Vec = new Array<number>(d + 1).fill(0);
  for (let it = 0; it < 200; it++) {
    const g: Vec = new Array<number>(d + 1).fill(0);
    const H: Mat = Array.from({ length: d + 1 }, () => new Array<number>(d + 1).fill(0));
    for (let i = 0; i < Xs.length; i++) {
      const p = sigmoid(Xs[i]!.reduce((s, x, j) => s + x * beta[j]!, 0));
      const w = Math.max(p * (1 - p), 1e-6);
      for (let j = 0; j <= d; j++) {
        g[j]! += Xs[i]![j]! * (y[i]! - p);
        for (let k = 0; k <= d; k++) H[j]![k]! += Xs[i]![j]! * Xs[i]![k]! * w;
      }
    }
    for (let j = 1; j <= d; j++) { g[j]! -= l2 * beta[j]!; H[j]![j]! += l2; }
    H[0]![0]! += 1e-9;
    const step = solve(H, g);
    beta = beta.map((v, j) => v + step[j]!);
    if (Math.max(...step.map(Math.abs)) < 1e-8) break;
  }
  return { beta, mu, sd };
}

function predLogit(m: LogitModel, X: Mat): Vec {
  return X.map((r) => sigmoid(m.beta[0]! + r.reduce((s, v, j) => s + ((v - m.mu[j]!) / m.sd[j]!) * m.beta[j + 1]!, 0)));
}

function auc(y: Vec, p: Vec): number {
  const pos = p.filter((_, i) => y[i] === 1);
  const neg = p.filter((_, i) => y[i] === 0);
  let s = 0;
  for (const a of pos) for (const b of neg) s += a > b ? 1 : a === b ? 0.5 : 0;
  return s / (pos.length * neg.length);
}
const brier = (y: Vec, p: Vec): number => mean(y.map((v, i) => (p[i]! - v) ** 2));

// ---------- accounting ----------
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const SET_ASIDE_CATS = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_STARTS = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

export const hasToken = (p: SnapshotProtocol): boolean => p.gecko_id !== null || p.symbol !== null;
export const isTraded = (p: SnapshotProtocol): boolean => p.mcap_usd !== null && p.mcap_usd > 0;

export type Bucket = 'ranked' | 'with-token' | 'set-aside';
export function bucketOf(p: SnapshotProtocol): { bucket: Bucket; reason: string } {
  if (hasToken(p)) return { bucket: 'with-token', reason: 'records a token (CoinGecko id or symbol)' };
  if (VERSIONED.test(p.name)) return { bucket: 'set-aside', reason: 'versioned pool of another protocol (name ends in a version marker)' };
  if (p.category !== null && SET_ASIDE_CATS.has(p.category)) return { bucket: 'set-aside', reason: `wrapped, staked, bridged or exchange product (category ${p.category})` };
  if (WRAPPED_WORD.test(p.name)) return { bucket: 'set-aside', reason: 'wrapped or staked product (name carries the word)' };
  if (EXCHANGE_STARTS.some((e) => p.name.startsWith(e))) return { bucket: 'set-aside', reason: 'exchange product (name begins with an exchange)' };
  return { bucket: 'ranked', reason: 'no token recorded, not a wrapped, staked, bridged, versioned or exchange product' };
}

// ---------- value model ----------
interface CompRow { p: SnapshotProtocol; y: number; lt: number; }

const VALUE_TERMS: Record<string, (p: SnapshotProtocol, asOf: string) => number> = {
  growth: (p) => Math.max(-50, Math.min(50, p.change_7d ?? 0)) / 10,
  lnage: (p, asOf) => Math.log1p(ageDays(asOf, p.listed_at) ?? 365),
  chains: (p) => Math.log1p(p.chains.length),
  ethereum: (p) => (p.chains.includes('Ethereum') ? 1 : 0),
  cat_lending: (p) => (p.category === 'Lending' ? 1 : 0),
  cat_derivatives: (p) => (p.category === 'Derivatives' ? 1 : 0),
  lntvl_sq: (p) => (Math.log(p.tvl_usd) - 18) ** 2 / 10,
};

function valueDesign(rows: CompRow[], terms: string[], asOf: string): Mat {
  return rows.map((r) => [1, r.lt, ...terms.map((t) => VALUE_TERMS[t]!(r.p, asOf))]);
}

interface ValueEval {
  looMean: number; looFlatMean: number; looMedFactor: number; looFlatMedFactor: number;
  wfMean: number; wfFlatMean: number; wfMedFactor: number; wfFlatMedFactor: number; wfMultiple: number;
  wfTrain: number; wfTest: number; wfCutoff: string;
  looPred: Vec;
}

function evalValue(rows: CompRow[], terms: string[], asOf: string, cutoff: string): ValueEval {
  const X = valueDesign(rows, terms, asOf);
  const y = rows.map((r) => r.y);
  const lr = rows.map((r) => Math.log(r.p.mcap_usd! / r.p.tvl_usd));
  const looPred: Vec = [], looErr: Vec = [], flatErr: Vec = [];
  for (let i = 0; i < rows.length; i++) {
    const tr = rows.map((_, j) => j).filter((j) => j !== i);
    const b = huber(tr.map((j) => X[j]!), tr.map((j) => y[j]!));
    const pred = X[i]!.reduce((s, x, j) => s + x * b[j]!, 0);
    looPred.push(pred);
    looErr.push(Math.abs(y[i]! - pred));
    flatErr.push(Math.abs(y[i]! - (rows[i]!.lt + median(tr.map((j) => lr[j]!)))));
  }
  const trI = rows.map((r, i) => (r.p.listed_at !== null && r.p.listed_at < cutoff ? i : -1)).filter((i) => i >= 0);
  const teI = rows.map((r, i) => (r.p.listed_at !== null && r.p.listed_at >= cutoff ? i : -1)).filter((i) => i >= 0);
  const bw = huber(trI.map((j) => X[j]!), trI.map((j) => y[j]!));
  const med = median(trI.map((j) => lr[j]!));
  const wfErr = teI.map((i) => Math.abs(y[i]! - X[i]!.reduce((s, x, j) => s + x * bw[j]!, 0)));
  const wfFlatErr = teI.map((i) => Math.abs(y[i]! - (rows[i]!.lt + med)));
  const wfMedFactor = Math.exp(median(wfErr));
  const wfFlatMedFactor = Math.exp(median(wfFlatErr));
  return {
    looMean: mean(looErr), looFlatMean: mean(flatErr),
    looMedFactor: Math.exp(median(looErr)), looFlatMedFactor: Math.exp(median(flatErr)),
    wfMean: mean(wfErr), wfFlatMean: mean(wfFlatErr),
    wfMedFactor, wfFlatMedFactor, wfMultiple: wfFlatMedFactor / wfMedFactor,
    wfTrain: trI.length, wfTest: teI.length, wfCutoff: cutoff,
    looPred,
  };
}

// ---------- odds model ----------
const ODDS_CATS = ['Dexs', 'Lending', 'Derivatives', 'Yield', 'Yield Aggregator', 'Risk Curators', 'RWA', 'CDP', 'Onchain Capital Allocator', 'Basis Trading', 'Liquidity Manager', 'Restaking', 'Chain', 'Farm', 'Launchpad', 'Prediction Market', 'Liquid Staking', 'Bridge', 'CEX', 'Canonical Bridge', 'Staking Pool', 'Indexes', 'Leveraged Farming', 'Synthetics', 'Options', 'Payments', 'Privacy', 'Restaked BTC', 'Liquid Restaking'];
const ODDS_FEATURES = [
  'lntvl', 'lntvl_sq', 'lnage', 'age_years', 'log_chains', 'n_chains', 'growth', 'growth_missing', 'age_missing',
  'category_peer_rate', 'first_chain_peer_rate',
  'age_0_90', 'age_90_180', 'age_180_365', 'age_365_730', 'age_730_1460', 'age_1460_plus',
  'ethereum', 'solana', 'base', 'arbitrum', 'tvl_50m_plus', 'tvl_500m_plus',
  'age_x_category_rate', 'lntvl_x_lnage',
  ...ODDS_CATS.map((c) => `cat_${c}`),
];

interface PeerRow { p: SnapshotProtocol; label: number; }

function smoothedRates(peers: PeerRow[], key: (p: SnapshotProtocol) => string, base: number, m = 8): Map<string, number> {
  const acc = new Map<string, [number, number]>();
  for (const r of peers) {
    const k = key(r.p);
    const e = acc.get(k) ?? [0, 0];
    e[0] += r.label; e[1] += 1;
    acc.set(k, e);
  }
  const out = new Map<string, number>();
  for (const [k, [s, n]] of acc) out.set(k, (s + m * base) / (n + m));
  return out;
}

function oddsFeatures(p: SnapshotProtocol, asOf: string, catRate: Map<string, number>, chainRate: Map<string, number>, base: number): Vec {
  const age = ageDays(asOf, p.listed_at);
  const a = age ?? 365;
  const g = p.change_7d;
  const lt = Math.log(p.tvl_usd);
  const la = Math.log1p(a);
  const cr = catRate.get(p.category ?? 'none') ?? base;
  const f: Record<string, number> = {
    lntvl: lt, lntvl_sq: (lt - 18) ** 2 / 10, lnage: la, age_years: a / 365,
    log_chains: Math.log1p(p.chains.length), n_chains: p.chains.length,
    growth: Math.max(-50, Math.min(50, g ?? 0)) / 10, growth_missing: g === null ? 1 : 0, age_missing: age === null ? 1 : 0,
    category_peer_rate: cr, first_chain_peer_rate: chainRate.get(p.chains[0] ?? 'none') ?? base,
    age_0_90: a < 90 ? 1 : 0, age_90_180: a >= 90 && a < 180 ? 1 : 0, age_180_365: a >= 180 && a < 365 ? 1 : 0,
    age_365_730: a >= 365 && a < 730 ? 1 : 0, age_730_1460: a >= 730 && a < 1460 ? 1 : 0, age_1460_plus: a >= 1460 ? 1 : 0,
    ethereum: p.chains.includes('Ethereum') ? 1 : 0, solana: p.chains.includes('Solana') ? 1 : 0,
    base: p.chains.includes('Base') ? 1 : 0, arbitrum: p.chains.includes('Arbitrum') ? 1 : 0,
    tvl_50m_plus: p.tvl_usd >= 50_000_000 ? 1 : 0, tvl_500m_plus: p.tvl_usd >= 500_000_000 ? 1 : 0,
    age_x_category_rate: la * cr, lntvl_x_lnage: (lt * la) / 10,
  };
  for (const c of ODDS_CATS) f[`cat_${c}`] = p.category === c ? 1 : 0;
  return ODDS_FEATURES.map((k) => f[k]!);
}

function oddsDesign(peers: PeerRow[], trainIdx: number[], asOf: string): Mat {
  const train = trainIdx.map((i) => peers[i]!);
  const base = mean(train.map((r) => r.label));
  const catRate = smoothedRates(train, (p) => p.category ?? 'none', base);
  const chainRate = smoothedRates(train, (p) => p.chains[0] ?? 'none', base);
  return peers.map((r) => oddsFeatures(r.p, asOf, catRate, chainRate, base));
}

// ---------- farm ----------
const GAS_PER_TX: Record<string, number> = {
  Ethereum: 4.5, Arbitrum: 0.08, Base: 0.05, Solana: 0.01, BSC: 0.15, Polygon: 0.02,
  Avalanche: 0.05, Optimism: 0.05, Hyperliquid: 0.05, Berachain: 0.05, Sui: 0.02,
  Aptos: 0.02, Linea: 0.05, Scroll: 0.05, Mantle: 0.03, Blast: 0.05, Sonic: 0.03,
  Tron: 0.5, Bitcoin: 2.5, TON: 0.05, Near: 0.02, Cardano: 0.1, Polkadot: 0.05,
};
const GAS_DEFAULT = 0.25;
const FARM_TXS = 6;
const BRIDGE_USD = 2;
const OPPORTUNITY_RATE = 0.05;
const AIRDROP_POOL_SHARE = 0.1;
const TIERS = [100, 250, 500, 1000];

export function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export interface FarmTier { deposit: number; gross: number; gas: number; bridge: number; opportunity: number; net: number; }
export interface FarmPlan {
  verdict: 'FARM' | 'THIN' | 'SKIP';
  chain: string; gas_per_tx: number; hold_days: number;
  tiers: FarmTier[]; best_deposit: number; best_net: number;
  breakeven_deposit: number | null; gross_per_1000: number;
}

export function farmPlan(p: SnapshotProtocol, ev: number, age: number | null): FarmPlan {
  const chains = p.chains.length ? p.chains : ['Ethereum'];
  let chain = chains[0]!, gas = GAS_PER_TX[chain] ?? GAS_DEFAULT;
  for (const c of chains) { const g = GAS_PER_TX[c] ?? GAS_DEFAULT; if (g < gas) { gas = g; chain = c; } }
  const hold = holdDaysFor(age);
  const tiers = TIERS.map((deposit) => {
    const gross = AIRDROP_POOL_SHARE * ev * (deposit / p.tvl_usd);
    const gasCost = FARM_TXS * gas;
    const opportunity = deposit * OPPORTUNITY_RATE * (hold / 365);
    const net = gross - gasCost - BRIDGE_USD - opportunity;
    return { deposit, gross: r2(gross), gas: r2(gasCost), bridge: BRIDGE_USD, opportunity: r2(opportunity), net: r2(net) };
  });
  let best = tiers[0]!;
  for (const t of tiers) if (t.net > best.net) best = t;
  const verdict = best.net >= 10 ? 'FARM' : best.net > 0 ? 'THIN' : 'SKIP';
  // net(deposit) = deposit * slope - fixed; slope <= 0 never breaks even.
  const slope = AIRDROP_POOL_SHARE * (ev / p.tvl_usd) - OPPORTUNITY_RATE * (hold / 365);
  const fixed = FARM_TXS * gas + BRIDGE_USD;
  const breakeven = slope > 0 ? Math.ceil(fixed / slope) : null;
  return { verdict, chain, gas_per_tx: gas, hold_days: hold, tiers, best_deposit: best.deposit, best_net: best.net, breakeven_deposit: breakeven, gross_per_1000: r2(AIRDROP_POOL_SHARE * ev * (1000 / p.tvl_usd)) };
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

function actionFor(p: SnapshotProtocol, deposit: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${deposit} of USDC to ${name} on ${chain} and keep the position open`;
  if (c.includes('dex') || c.includes('yield') || c.includes('farm') || c.includes('liquidity')) return `Provide $${deposit} of liquidity to ${name}'s main pool on ${chain} and keep the position open`;
  if (c.includes('derivative') || c.includes('basis')) return `Deposit $${deposit} of USDC as margin on ${name} and open one small hedge`;
  if (c.includes('prediction')) return `Fund $${deposit} and place one market position on ${name}`;
  if (c.includes('curator') || c.includes('allocator')) return `Deposit $${deposit} into a ${name} vault on ${chain} and keep the shares`;
  if (c.includes('stable')) return `Mint or deposit $${deposit} of the stable asset through ${name} on ${chain}`;
  if (c.includes('rwa')) return `Mint $${deposit} of the protocol's yield asset on ${chain} and hold it`;
  if (c.includes('insurance')) return `Buy $${deposit} of cover from ${name} on ${chain} and keep the policy`;
  if (c.includes('restak') || c.includes('staking')) return `Stake $${deposit} of the chain's staking asset through ${name} and keep the receipt`;
  if (c.includes('launchpad')) return `Deposit $${deposit} into ${name} on ${chain} and join one launch round`;
  return `Deposit $${deposit} of USDC into ${name} on ${chain} and keep the position open`;
}

export function farmSteps(p: SnapshotProtocol, plan: FarmPlan, ev: number): string[] {
  const best = plan.tiers.find((t) => t.deposit === plan.best_deposit)!;
  const steps = [
    `Use a fresh wallet holding only the funds you plan to farm, and keep its seed phrase offline. Cost: under $3 of gas for the first transaction. Time: 5 minutes.`,
    `${actionFor(p, plan.best_deposit, plan.chain)}. Expected airdrop share at this size: $${best.gross} (10% of the $${Math.round(ev).toLocaleString('en-US')} expected value, pro-rata by deposit over TVL). Cost: $${plan.best_deposit} of capital, $${best.gas} of gas for 6 transactions on ${plan.chain}, $${BRIDGE_USD} bridge, $${best.opportunity} opportunity cost. Net: $${best.net} (${plan.verdict}). Time: 15 minutes to set up.`,
    `Make one qualifying action each week on ${plan.chain}, such as a deposit, a borrow, a swap or a vote, so the position stays active. Cost: about $${r2(2 * plan.gas_per_tx)} of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${plan.hold_days} days so the activity is counted in more than one snapshot. Cost: the $${plan.best_deposit} stays in the position, $${best.opportunity} of opportunity cost at 5% a year. Time: ${plan.hold_days} days.`,
    `Before you withdraw, open ${p.name}'s own points or rewards page and claim only from the link it publishes; never pay to claim. Cost: no fee to check. Time: 10 minutes.`,
    `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it. Cost: nothing but the log. Time: 5 minutes.`,
  ];
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s.length < 20 ? `${s} Hold the position and check the protocol's own page.` : s));
}

// ---------- board ----------
export interface BoardRow {
  rank: number; slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null; token_status: 'pre-token'; age_days: number | null;
  implied_value_usd: number;
  value_if_launched_usd: number; token_odds: number; expected_value_usd: number;
  rank_p10: number; rank_p90: number; value_band_lo_usd: number; value_band_hi_usd: number;
  ev_p25_usd: number; ev_p75_usd: number;
  anchors: { name: string; slug: string; tvl_usd: number; mcap_usd: number; multiple: number }[];
  farm: FarmPlan;
  model: { value_terms: string[]; growth_pct: number; age_days: number | null };
  farm_steps: string[];
}

export interface RadarData {
  as_of: string; source: string; floor_usd: number; model_version: string;
  accounting: { total: number; ranked: number; with_token: number; set_aside: number; traded: number; token_no_mcap: number; watchlist: number; set_aside_reasons: Record<string, number>; ranked_on_watchlist: number; ranked_below_floor: number };
  value_model: {
    terms: string[]; coefficients: Record<string, number>; coefficient_se: Record<string, number>;
    comparables: number; traded_total: number; excluded_versioned: number; excluded_ratio: number; ratio_band: number;
    r2: number; band_lo: number; band_hi: number;
    loo_mean: number; loo_flat_mean: number; loo_med_factor: number; loo_flat_med_factor: number;
    wf_mean: number; wf_flat_mean: number; wf_med_factor: number; wf_flat_med_factor: number; wf_multiple: number;
    wf_cutoff: string; wf_train: number; wf_test: number;
    term_tests: { term: string; loo_mean: number; wf_med_factor: number; kept: boolean }[];
    base_loo_mean: number; base_wf_med_factor: number;
    band_sensitivity: { band: number; comparables: number; loo_mean: number; wf_multiple: number }[];
    comparables_table: { name: string; slug: string; category: string | null; tvl_usd: number; mcap_usd: number; listed_at: string | null; predicted_usd: number; loo_predicted_usd: number; ratio: number }[];
  };
  odds_model: {
    peers: number; traded_peers: number; ranked_peers: number; prevalence: number;
    loo_auc: number; loo_brier: number; cv_auc: number; cv_brier: number; base_brier: number;
    wf_auc: number; wf_brier: number; wf_base_brier: number; wf_cutoff: string; wf_train: number; wf_test: number;
    wf_sensitivity: { cutoff: string; auc: number; brier: number; train: number; test: number }[];
    calibration: { bin: string; n: number; predicted: number; observed: number }[];
    features: string[]; weights: Record<string, number>;
    peer_rows: { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; change_7d: number | null; listed_at: string | null; label: number; loo_odds: number }[];
  };
  verdict_counts: Record<string, number>;
  bootstraps: number;
  rows: BoardRow[];
  live: { slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number; mcap_usd: number; multiple: number; change_7d: number | null; listed_at: string | null }[];
  set_aside: { slug: string; name: string; category: string | null; tvl_usd: number; reason: string }[];
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const P = snapshot.protocols;
  const buckets = P.map((p) => ({ p, ...bucketOf(p) }));
  const rankedP = buckets.filter((b) => b.bucket === 'ranked').map((b) => b.p);
  const withToken = buckets.filter((b) => b.bucket === 'with-token');
  const setAside = buckets.filter((b) => b.bucket === 'set-aside');
  const reasonCounts: Record<string, number> = {};
  for (const b of setAside) reasonCounts[b.reason] = (reasonCounts[b.reason] ?? 0) + 1;
  const watchSet = new Set(snapshot.watchlist);

  // ---- comparables ----
  const traded = P.filter(isTraded);
  let excludedVersioned = 0, excludedRatio = 0;
  const comps: CompRow[] = [];
  for (const p of traded) {
    if (VERSIONED.test(p.name)) { excludedVersioned++; continue; }
    const ratio = p.mcap_usd! / p.tvl_usd;
    if (ratio > RATIO_BAND || ratio < 1 / RATIO_BAND) { excludedRatio++; continue; }
    comps.push({ p, y: Math.log(p.mcap_usd!), lt: Math.log(p.tvl_usd) });
  }
  comps.sort((a, b) => (a.p.slug < b.p.slug ? -1 : 1));
  const compDates = comps.map((c) => c.p.listed_at).filter((d): d is string => d !== null).sort();
  const valueCutoff = compDates[Math.floor(compDates.length / 2)]!;

  // ---- value term tests: keep only terms improving BOTH LOO mean and WF median factor ----
  const baseEval = evalValue(comps, [], asOf, valueCutoff);
  const termTests: RadarData['value_model']['term_tests'] = [];
  const keptTerms: string[] = [];
  for (const term of Object.keys(VALUE_TERMS)) {
    const e = evalValue(comps, [term], asOf, valueCutoff);
    const kept = e.looMean < baseEval.looMean && e.wfMedFactor < baseEval.wfMedFactor;
    if (kept) keptTerms.push(term);
    termTests.push({ term, loo_mean: r4(e.looMean), wf_med_factor: r4(e.wfMedFactor), kept });
  }
  const finalEval = keptTerms.length ? evalValue(comps, keptTerms, asOf, valueCutoff) : baseEval;
  // band sensitivity: the base size curve re-validated at other exclusion bands
  const bandSensitivity = [100, 50, 30, 20].map((band) => {
    const rows: CompRow[] = [];
    for (const p of traded) {
      if (VERSIONED.test(p.name)) continue;
      const ratio = p.mcap_usd! / p.tvl_usd;
      if (ratio > band || ratio < 1 / band) continue;
      rows.push({ p, y: Math.log(p.mcap_usd!), lt: Math.log(p.tvl_usd) });
    }
    rows.sort((a, b) => (a.p.slug < b.p.slug ? -1 : 1));
    const dates = rows.map((c) => c.p.listed_at).filter((d): d is string => d !== null).sort();
    const e = evalValue(rows, [], asOf, dates[Math.floor(dates.length / 2)]!);
    return { band, comparables: rows.length, loo_mean: r4(e.looMean), wf_multiple: r4(e.wfMultiple) };
  });
  const Xc = valueDesign(comps, keptTerms, asOf);
  const yc = comps.map((c) => c.y);
  const beta = huber(Xc, yc);
  const predC = Xc.map((row) => row.reduce((s, x, j) => s + x * beta[j]!, 0));
  const ssRes = yc.reduce((s, y, i) => s + (y - predC[i]!) ** 2, 0);
  const ssTot = yc.reduce((s, y) => s + (y - mean(yc)) ** 2, 0);
  const ratios = comps.map((c, i) => Math.exp(c.y - predC[i]!));
  const bandLo = quantile(ratios, 0.25), bandHi = quantile(ratios, 0.75);
  const coefNames = ['intercept', 'ln_tvl', ...keptTerms];
  const coefficients: Record<string, number> = {};
  coefNames.forEach((n, j) => { coefficients[n] = r6(beta[j]!); });

  // coefficient bootstrap SEs (also reused for rank ranges below)
  const rng = mulberry32(BOOT_SEED);
  const bootBetas: Vec[] = [];
  for (let b = 0; b < BOOTSTRAPS; b++) {
    const idx = comps.map(() => Math.floor(rng() * comps.length));
    bootBetas.push(huber(idx.map((i) => Xc[i]!), idx.map((i) => yc[i]!)));
  }
  const coefficientSe: Record<string, number> = {};
  coefNames.forEach((n, j) => {
    const col = bootBetas.map((b) => b[j]!);
    const m = mean(col);
    coefficientSe[n] = r6(Math.sqrt(mean(col.map((v) => (v - m) ** 2))));
  });

  const valueOf = (p: SnapshotProtocol, b: Vec): number => {
    const row = [1, Math.log(p.tvl_usd), ...keptTerms.map((t) => VALUE_TERMS[t]!(p, asOf))];
    return Math.exp(row.reduce((s, x, j) => s + x * b[j]!, 0));
  };

  // ---- odds ----
  const peers: PeerRow[] = [
    ...traded.map((p) => ({ p, label: 1 })),
    ...rankedP.map((p) => ({ p, label: 0 })),
  ].sort((a, b) => (a.p.slug < b.p.slug ? -1 : 1));
  const yPeers = peers.map((r) => r.label);
  const prevalence = mean(yPeers);
  const allIdx = peers.map((_, i) => i);
  // true leave-one-out
  const looOdds: Vec = new Array<number>(peers.length).fill(0);
  for (let i = 0; i < peers.length; i++) {
    const tr = allIdx.filter((j) => j !== i);
    const X = oddsDesign(peers, tr, asOf);
    const m = fitLogit(tr.map((j) => X[j]!), tr.map((j) => yPeers[j]!));
    looOdds[i] = predLogit(m, [X[i]!])[0]!;
  }
  // stratified 5-fold CV, seeded
  const rngCv = mulberry32(7);
  const fold = new Array<number>(peers.length).fill(0);
  for (const cls of [1, 0]) {
    const ii = peers.map((r, i) => (r.label === cls ? i : -1)).filter((i) => i >= 0);
    for (let i = ii.length - 1; i > 0; i--) { const j = Math.floor(rngCv() * (i + 1)); const t = ii[i]!; ii[i] = ii[j]!; ii[j] = t; }
    ii.forEach((v, i) => { fold[v] = i % 5; });
  }
  const cvOdds: Vec = new Array<number>(peers.length).fill(0);
  for (let k = 0; k < 5; k++) {
    const tr = allIdx.filter((i) => fold[i] !== k);
    const te = allIdx.filter((i) => fold[i] === k);
    const X = oddsDesign(peers, tr, asOf);
    const m = fitLogit(tr.map((j) => X[j]!), tr.map((j) => yPeers[j]!));
    const pr = predLogit(m, te.map((j) => X[j]!));
    te.forEach((v, i) => { cvOdds[v] = pr[i]!; });
  }
  // walk-forward at peers' median listing date
  const peerDates = peers.map((r) => r.p.listed_at).filter((d): d is string => d !== null).sort();
  const oddsCutoff = peerDates[Math.floor(peerDates.length / 2)]!;
  const wfTr = allIdx.filter((i) => peers[i]!.p.listed_at !== null && peers[i]!.p.listed_at! < oddsCutoff);
  const wfTe = allIdx.filter((i) => peers[i]!.p.listed_at !== null && peers[i]!.p.listed_at! >= oddsCutoff);
  const Xwf = oddsDesign(peers, wfTr, asOf);
  const mwf = fitLogit(wfTr.map((j) => Xwf[j]!), wfTr.map((j) => yPeers[j]!));
  const wfPred = predLogit(mwf, wfTe.map((j) => Xwf[j]!));
  const wfY = wfTe.map((j) => yPeers[j]!);
  const wfBase = mean(wfTr.map((j) => yPeers[j]!));
  const wfSensitivity = [...new Set(['2024-01-01', '2024-07-01', oddsCutoff])].map((cutoff) => {
    const tr = allIdx.filter((i) => peers[i]!.p.listed_at !== null && peers[i]!.p.listed_at! < cutoff);
    const te = allIdx.filter((i) => peers[i]!.p.listed_at !== null && peers[i]!.p.listed_at! >= cutoff);
    const X = oddsDesign(peers, tr, asOf);
    const m = fitLogit(tr.map((j) => X[j]!), tr.map((j) => yPeers[j]!));
    const pr = predLogit(m, te.map((j) => X[j]!));
    const yy = te.map((j) => yPeers[j]!);
    return { cutoff, auc: r4(auc(yy, pr)), brier: r4(brier(yy, pr)), train: tr.length, test: te.length };
  });
  // final odds fit on all peers
  const Xall = oddsDesign(peers, allIdx, asOf);
  const oddsModel = fitLogit(Xall, yPeers);
  const weights: Record<string, number> = {};
  ODDS_FEATURES.forEach((f, j) => { weights[f] = r4(oddsModel.beta[j + 1]!); });
  // calibration from LOO predictions, 10 bins by predicted decile
  const order = peers.map((_, i) => i).sort((a, b) => looOdds[a]! - looOdds[b]!);
  const calibration: RadarData['odds_model']['calibration'] = [];
  for (let b = 0; b < 10; b++) {
    const slice = order.slice(Math.floor((b * order.length) / 10), Math.floor(((b + 1) * order.length) / 10));
    calibration.push({
      bin: `${b * 10}-${(b + 1) * 10}%`,
      n: slice.length,
      predicted: r4(mean(slice.map((i) => looOdds[i]!))),
      observed: r4(mean(slice.map((i) => yPeers[i]!))),
    });
  }

  const oddsOf = (p: SnapshotProtocol, model: LogitModel, catRate: Map<string, number>, chainRate: Map<string, number>, base: number): number =>
    predLogit(model, [oddsFeatures(p, asOf, catRate, chainRate, base)])[0]!;
  const fullCatRate = smoothedRates(peers, (p) => p.category ?? 'none', prevalence);
  const fullChainRate = smoothedRates(peers, (p) => p.chains[0] ?? 'none', prevalence);

  // ---- rows ----
  const scored = rankedP.map((p) => {
    const value = valueOf(p, beta);
    const odds = oddsOf(p, oddsModel, fullCatRate, fullChainRate, prevalence);
    return { p, value, odds, ev: value * odds };
  });
  scored.sort((a, b) => b.ev - a.ev || (a.p.slug < b.p.slug ? -1 : 1));

  // bootstrap rank ranges: refit odds on resampled peers (value betas already bootstrapped)
  const bootRanks: Map<string, number[]> = new Map(scored.map((s) => [s.p.slug, []]));
  const bootEvs: Map<string, number[]> = new Map(scored.map((s) => [s.p.slug, []]));
  for (let b = 0; b < BOOTSTRAPS; b++) {
    const pIdx = peers.map(() => Math.floor(rng() * peers.length));
    const bootPeers = pIdx.map((i) => peers[i]!);
    const bBase = mean(bootPeers.map((r) => r.label));
    const bCat = smoothedRates(bootPeers, (p) => p.category ?? 'none', bBase);
    const bChain = smoothedRates(bootPeers, (p) => p.chains[0] ?? 'none', bBase);
    const bX = bootPeers.map((r) => oddsFeatures(r.p, asOf, bCat, bChain, bBase));
    const bModel = fitLogit(bX, bootPeers.map((r) => r.label));
    const bBeta = bootBetas[b]!;
    const evs = scored.map((s) => ({ slug: s.p.slug, ev: valueOf(s.p, bBeta) * oddsOf(s.p, bModel, bCat, bChain, bBase) }));
    evs.sort((x, y2) => y2.ev - x.ev || (x.slug < y2.slug ? -1 : 1));
    evs.forEach((e, i) => { bootRanks.get(e.slug)!.push(i + 1); bootEvs.get(e.slug)!.push(e.ev); });
  }

  const board: BoardRow[] = scored.map((s, i) => {
    const p = s.p;
    const age = ageDays(asOf, p.listed_at);
    const ev = Math.max(1, Math.round(s.ev));
    const plan = farmPlan(p, s.ev, age);
    const lt = Math.log(p.tvl_usd);
    const anchors = comps
      .map((c) => ({ c, d: Math.abs(c.lt - lt) }))
      .sort((x, y2) => x.d - y2.d || (x.c.p.slug < y2.c.p.slug ? -1 : 1))
      .slice(0, 5)
      .map(({ c }) => ({ name: c.p.name, slug: c.p.slug, tvl_usd: c.p.tvl_usd, mcap_usd: c.p.mcap_usd!, multiple: r4(c.p.mcap_usd! / c.p.tvl_usd) }));
    const ranks = bootRanks.get(p.slug)!;
    const evs = bootEvs.get(p.slug)!;
    return {
      rank: i + 1, slug: p.slug, name: p.name, category: p.category, chains: p.chains,
      tvl_usd: p.tvl_usd, change_7d: p.change_7d, mcap_usd: p.mcap_usd, listed_at: p.listed_at,
      gecko_id: p.gecko_id, symbol: p.symbol, token_status: 'pre-token', age_days: age,
      implied_value_usd: ev,
      value_if_launched_usd: Math.max(1, Math.round(s.value)),
      token_odds: r4(s.odds), expected_value_usd: ev,
      rank_p10: Math.round(quantile(ranks, 0.1)), rank_p90: Math.round(quantile(ranks, 0.9)),
      value_band_lo_usd: Math.max(1, Math.round(s.value * bandLo)), value_band_hi_usd: Math.max(1, Math.round(s.value * bandHi)),
      ev_p25_usd: Math.max(1, Math.round(quantile(evs, 0.25))), ev_p75_usd: Math.max(1, Math.round(quantile(evs, 0.75))),
      anchors,
      farm: plan,
      model: { value_terms: keptTerms, growth_pct: p.change_7d ?? 0, age_days: age },
      farm_steps: farmSteps(p, plan, s.ev),
    };
  });

  const verdictCounts: Record<string, number> = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.farm.verdict]!++;

  const radar: RadarData = {
    as_of: asOf, source: snapshot.source, floor_usd: snapshot.floor_usd, model_version: MODEL_VERSION,
    accounting: {
      total: P.length, ranked: rankedP.length, with_token: withToken.length, set_aside: setAside.length,
      traded: traded.length, token_no_mcap: withToken.length - traded.length,
      watchlist: snapshot.watchlist.length, set_aside_reasons: reasonCounts,
      ranked_on_watchlist: rankedP.filter((p) => watchSet.has(p.slug)).length,
      ranked_below_floor: rankedP.filter((p) => p.tvl_usd < snapshot.floor_usd).length,
    },
    value_model: {
      terms: keptTerms, coefficients, coefficient_se: coefficientSe,
      comparables: comps.length, traded_total: traded.length,
      excluded_versioned: excludedVersioned, excluded_ratio: excludedRatio, ratio_band: RATIO_BAND,
      r2: r4(1 - ssRes / ssTot), band_lo: r4(bandLo), band_hi: r4(bandHi),
      loo_mean: r4(finalEval.looMean), loo_flat_mean: r4(finalEval.looFlatMean),
      loo_med_factor: r4(finalEval.looMedFactor), loo_flat_med_factor: r4(finalEval.looFlatMedFactor),
      wf_mean: r4(finalEval.wfMean), wf_flat_mean: r4(finalEval.wfFlatMean),
      wf_med_factor: r4(finalEval.wfMedFactor), wf_flat_med_factor: r4(finalEval.wfFlatMedFactor),
      wf_multiple: r4(finalEval.wfMultiple), wf_cutoff: valueCutoff, wf_train: finalEval.wfTrain, wf_test: finalEval.wfTest,
      term_tests: termTests, base_loo_mean: r4(baseEval.looMean), base_wf_med_factor: r4(baseEval.wfMedFactor),
      band_sensitivity: bandSensitivity,
      comparables_table: comps.map((c, i) => ({
        name: c.p.name, slug: c.p.slug, category: c.p.category, tvl_usd: c.p.tvl_usd, mcap_usd: c.p.mcap_usd!,
        listed_at: c.p.listed_at, predicted_usd: Math.round(Math.exp(predC[i]!)),
        loo_predicted_usd: Math.round(Math.exp(finalEval.looPred[i]!)), ratio: r4(ratios[i]!),
      })),
    },
    odds_model: {
      peers: peers.length, traded_peers: traded.length, ranked_peers: rankedP.length, prevalence: r4(prevalence),
      loo_auc: r4(auc(yPeers, looOdds)), loo_brier: r4(brier(yPeers, looOdds)),
      cv_auc: r4(auc(yPeers, cvOdds)), cv_brier: r4(brier(yPeers, cvOdds)),
      base_brier: r4(prevalence * (1 - prevalence)),
      wf_auc: r4(auc(wfY, wfPred)), wf_brier: r4(brier(wfY, wfPred)),
      wf_base_brier: r4(mean(wfY.map((v) => (wfBase - v) ** 2))),
      wf_cutoff: oddsCutoff, wf_train: wfTr.length, wf_test: wfTe.length,
      wf_sensitivity: wfSensitivity,
      calibration, features: ODDS_FEATURES, weights,
      peer_rows: peers.map((r, i) => ({
        slug: r.p.slug, name: r.p.name, category: r.p.category, chains: r.p.chains, tvl_usd: r.p.tvl_usd,
        change_7d: r.p.change_7d, listed_at: r.p.listed_at, label: r.label, loo_odds: r4(looOdds[i]!),
      })),
    },
    verdict_counts: verdictCounts,
    bootstraps: BOOTSTRAPS,
    rows: board,
    live: traded
      .slice()
      .sort((a, b) => (b.mcap_usd! - a.mcap_usd!) || (a.slug < b.slug ? -1 : 1))
      .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd!, multiple: r4(p.mcap_usd! / p.tvl_usd), change_7d: p.change_7d, listed_at: p.listed_at })),
    set_aside: setAside
      .map((b) => ({ slug: b.p.slug, name: b.p.name, category: b.p.category, tvl_usd: b.p.tvl_usd, reason: b.reason }))
      .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1)),
  };
  return { board, radar };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `the board has ${board.length} rows, under 100`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'all rows share the same implied value';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new SnapshotError('snapshot.json is not JSON'); }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug, name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
