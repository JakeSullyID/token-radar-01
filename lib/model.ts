// Token Radar — model library ("radar-2").
// Everything here is fitted from the snapshot's own figures at runtime.
// No protocol names are hardcoded anywhere in this file.

import { createHash } from "node:crypto";

export interface Protocol {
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

export interface Terms {
  growth: boolean;
  category: boolean;
  odds: boolean;
  maturity: boolean;
}

export const ALL_TERMS: Terms = { growth: true, category: true, odds: true, maturity: true };

export function neutralTerms(): Terms {
  return { growth: false, category: false, odds: false, maturity: false };
}

// ---------------------------------------------------------------------------
// Snapshot coercion / validation helpers
// ---------------------------------------------------------------------------

export function isString(v: unknown): v is string {
  return typeof v === "string";
}

export function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Coerce one raw protocol object into a Protocol, or return null when the
 *  three identity fields (slug, name, tvl_usd) are missing or wrong-typed. */
export function coerceProtocol(raw: unknown): Protocol | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!isString(r.slug) || !isString(r.name) || !isFiniteNumber(r.tvl_usd)) return null;
  const category = isString(r.category) ? r.category : null;
  const chains = Array.isArray(r.chains)
    ? r.chains.filter((c): c is string => isString(c))
    : [];
  const change7d = isFiniteNumber(r.change_7d) ? r.change_7d : null;
  const mcap = isFiniteNumber(r.mcap_usd) ? r.mcap_usd : null;
  const listed = isString(r.listed_at) ? r.listed_at : null;
  const gecko = isString(r.gecko_id) ? r.gecko_id : null;
  const symbol = isString(r.symbol) ? r.symbol : null;
  return {
    slug: r.slug,
    name: r.name,
    category,
    chains,
    tvl_usd: r.tvl_usd,
    change_7d: change7d,
    mcap_usd: mcap,
    listed_at: listed,
    gecko_id: gecko,
    symbol,
  };
}

export function isPreToken(p: Protocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function hasToken(p: Protocol): boolean {
  return !isPreToken(p);
}

/** A live-token protocol usable as a size-curve peer: it records a token
 *  with a market cap, has TVL, and is not an exchange. Exchanges are not
 *  comparable DeFi peers (their market cap sits on an order book, not on
 *  protocol TVL) and the brief's OLS check pins the peer set at n=119,
 *  which is exactly the CEX-excluded count. */
export function isSizePeer(p: Protocol): boolean {
  return (
    hasToken(p) &&
    p.mcap_usd !== null &&
    p.mcap_usd > 0 &&
    p.tvl_usd > 0 &&
    p.category !== "CEX"
  );
}

// ---------------------------------------------------------------------------
// Age
// ---------------------------------------------------------------------------

const DAY_MS = 86400000;

export function parseDay(s: string | null): number | null {
  if (s === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = Date.parse(s + "T00:00:00Z");
  return Number.isFinite(ms) ? ms : null;
}

export function ageDays(asOfMs: number, listedAt: string | null): number | null {
  const listedMs = parseDay(listedAt);
  if (listedMs === null) return null;
  return Math.max(0, Math.floor((asOfMs - listedMs) / DAY_MS));
}

// ---------------------------------------------------------------------------
// Watchlist exclusion rule (full rule — see the design brief)
// ---------------------------------------------------------------------------

const EXCLUDED_CATEGORIES = new Set([
  "CEX",
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
]);

const VERSION_MARKER = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\bwrapped|staked|staking\b/i;
const EXCHANGE_START = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

export type ExclusionCode = "category" | "version" | "wrapped" | "exchange";

/** null when the protocol passes the full exclusion rule; otherwise the
 *  first failing check, in category / version / wrapped / exchange order. */
export function exclusionCode(p: Protocol): ExclusionCode | null {
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return "category";
  if (VERSION_MARKER.test(p.name)) return "version";
  if (WRAPPED_WORD.test(p.name)) return "wrapped";
  if (EXCHANGE_START.test(p.name)) return "exchange";
  return null;
}

export function exclusionReasonText(code: ExclusionCode): string {
  switch (code) {
    case "category":
      return "wrapped/staked/bridged product";
    case "version":
      return "versioned pool";
    case "wrapped":
      return "wrapped/staked/bridged product";
    case "exchange":
      return "exchange (CEX)";
  }
}

// ---------------------------------------------------------------------------
// Folds (2-fold by slug hash)
// ---------------------------------------------------------------------------

export function foldOf(slug: string): 0 | 1 {
  const hex = createHash("sha256").update(slug, "utf8").digest("hex");
  return (parseInt(hex[0], 16) % 2) as 0 | 1;
}

// ---------------------------------------------------------------------------
// Small numeric helpers
// ---------------------------------------------------------------------------

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function std(values: number[], m?: number): number {
  if (values.length === 0) return 1;
  const mu = m === undefined ? mean(values) : m;
  const v = values.reduce((a, b) => a + (b - mu) * (b - mu), 0) / values.length;
  const s = Math.sqrt(v);
  return s > 0 ? s : 1;
}

// ---------------------------------------------------------------------------
// Size curve: log-log Huber fit of log(mcap) on log(TVL)
// ---------------------------------------------------------------------------

export interface XYPoint {
  x: number;
  y: number;
}

export function ols(points: XYPoint[]): { a: number; b: number } {
  const n = points.length;
  if (n === 0) return { a: 0, b: 0 };
  if (n === 1) return { a: points[0].y, b: 0 };
  const mx = mean(points.map((p) => p.x));
  const my = mean(points.map((p) => p.y));
  let sxx = 0;
  let sxy = 0;
  for (const p of points) {
    sxx += (p.x - mx) * (p.x - mx);
    sxy += (p.x - mx) * (p.y - my);
  }
  const b = sxx > 0 ? sxy / sxx : 0;
  return { a: my - b * mx, b };
}

/** Huber fit by IRLS: start from OLS, 10 reweighting rounds with
 *  w = min(1, 1.345 * MAD / |residual|), MAD = 1.4826 * median |residual|. */
export function huberFit(points: XYPoint[]): { a: number; b: number } {
  let { a, b } = ols(points);
  const n = points.length;
  if (n < 3) return { a, b };
  for (let iter = 0; iter < 10; iter++) {
    const residuals = points.map((p) => p.y - (a + b * p.x));
    const mad = 1.4826 * median(residuals.map((r) => Math.abs(r)));
    const k = 1.345 * mad;
    const weights = residuals.map((r) => {
      if (k <= 0) return 1;
      const ar = Math.abs(r);
      return ar <= k ? 1 : k / ar;
    });
    let sw = 0;
    let swx = 0;
    let swy = 0;
    for (let i = 0; i < n; i++) {
      sw += weights[i];
      swx += weights[i] * points[i].x;
      swy += weights[i] * points[i].y;
    }
    if (sw <= 0) break;
    const mx = swx / sw;
    const my = swy / sw;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
      sxx += weights[i] * (points[i].x - mx) * (points[i].x - mx);
      sxy += weights[i] * (points[i].x - mx) * (points[i].y - my);
    }
    const nb = sxx > 0 ? sxy / sxx : 0;
    const na = my - nb * mx;
    if (!Number.isFinite(na) || !Number.isFinite(nb)) break;
    a = na;
    b = nb;
  }
  return { a, b };
}

// ---------------------------------------------------------------------------
// Category calibration + category live share
// ---------------------------------------------------------------------------

/** Per-category median log-residual vs the size curve, shrunk by n/(n+5),
 *  clamped to [-1, +1]; categories with n < 3 use 0. */
export function categoryCalibration(
  live: Protocol[],
  a: number,
  b: number,
): Map<string, number> {
  const byCat = new Map<string, number[]>();
  for (const p of live) {
    if (p.category === null) continue;
    if (!(p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0)) continue;
    const resid = Math.log(p.mcap_usd) - (a + b * Math.log(p.tvl_usd));
    const arr = byCat.get(p.category) ?? [];
    arr.push(resid);
    byCat.set(p.category, arr);
  }
  const out = new Map<string, number>();
  for (const [cat, resids] of byCat) {
    if (resids.length < 3) {
      out.set(cat, 0);
      continue;
    }
    const med = median(resids);
    const shrunk = med * (resids.length / (resids.length + 5));
    out.set(cat, clamp(shrunk, -1, 1));
  }
  return out;
}

export function globalLiveShare(all: Protocol[]): number {
  if (all.length === 0) return 0;
  return all.filter(hasToken).length / all.length;
}

/** Per-category live share, shrunk toward the global share by n/(n+10). */
export function categoryLiveShare(all: Protocol[], global: number): Map<string, number> {
  const counts = new Map<string, { live: number; n: number }>();
  for (const p of all) {
    if (p.category === null) continue;
    const c = counts.get(p.category) ?? { live: 0, n: 0 };
    c.n += 1;
    if (hasToken(p)) c.live += 1;
    counts.set(p.category, c);
  }
  const out = new Map<string, number>();
  for (const [cat, c] of counts) {
    const raw = c.n > 0 ? c.live / c.n : global;
    out.set(cat, (c.n / (c.n + 10)) * raw + (10 / (c.n + 10)) * global);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Token odds: logistic regression on standardized features
// ---------------------------------------------------------------------------

export interface OddsModel {
  /** coef[0] is the intercept; coef[i+1] multiplies standardized feature i. */
  coef: number[];
  means: number[];
  stds: number[];
}

/** Raw features: [ln TVL, min(age ?? 365, 1825)/365, clamp(change_7d ?? 0, -50, 100)/100,
 *  chains >= 3 ? 1 : 0, category live share]. */
export function oddsFeatures(
  p: Protocol,
  age: number | null,
  catShare: Map<string, number>,
  globalShare: number,
): number[] {
  const ageYears = Math.min(age ?? 365, 1825) / 365;
  const growth = clamp(p.change_7d ?? 0, -50, 100) / 100;
  const multi = p.chains.length >= 3 ? 1 : 0;
  const share = p.category === null ? globalShare : (catShare.get(p.category) ?? globalShare);
  return [Math.log(Math.max(1, p.tvl_usd)), ageYears, growth, multi, share];
}

function sigmoid(z: number): number {
  if (z >= 0) {
    const e = Math.exp(-z);
    return 1 / (1 + e);
  }
  const e = Math.exp(z);
  return e / (1 + e);
}

/** Batch gradient descent, learning rate 0.1, 2,000 iterations, fixed order. */
export function fitLogistic(X: number[][], y: number[]): OddsModel {
  const n = X.length;
  const d = X.length > 0 ? X[0].length : 0;
  const means: number[] = [];
  const stds: number[] = [];
  for (let j = 0; j < d; j++) {
    const col = X.map((row) => row[j]);
    const m = mean(col);
    means.push(m);
    stds.push(std(col, m));
  }
  const coef = new Array<number>(d + 1).fill(0);
  if (n === 0 || d === 0) return { coef, means, stds };
  const lr = 0.1;
  for (let iter = 0; iter < 2000; iter++) {
    const grad = new Array<number>(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let z = coef[0];
      for (let j = 0; j < d; j++) {
        z += coef[j + 1] * ((X[i][j] - means[j]) / stds[j]);
      }
      const pred = sigmoid(z);
      const err = pred - y[i];
      grad[0] += err;
      for (let j = 0; j < d; j++) {
        grad[j + 1] += err * ((X[i][j] - means[j]) / stds[j]);
      }
    }
    for (let j = 0; j <= d; j++) {
      coef[j] -= (lr * grad[j]) / n;
    }
  }
  return { coef, means, stds };
}

export function predictOdds(model: OddsModel, xRaw: number[]): number {
  let z = model.coef[0];
  for (let j = 0; j < xRaw.length; j++) {
    const s = model.stds[j] === 0 ? 1 : model.stds[j];
    z += model.coef[j + 1] * ((xRaw[j] - model.means[j]) / s);
  }
  return sigmoid(z);
}

// ---------------------------------------------------------------------------
// Held-out metrics
// ---------------------------------------------------------------------------

/** AUC by the rank method, with average ranks for ties. */
export function auc(scores: number[], labels: number[]): number {
  const n = scores.length;
  const pos = labels.reduce((a, l) => a + l, 0);
  const neg = n - pos;
  if (pos === 0 || neg === 0 || n === 0) return 0.5;
  const order = scores.map((s, i) => ({ s, l: labels[i] })).sort((a, b) => a.s - b.s);
  let rankSumPos = 0;
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && order[j + 1].s === order[i].s) j++;
    const avgRank = (i + 1 + (j + 1)) / 2; // 1-based average rank
    for (let k = i; k <= j; k++) {
      if (order[k].l === 1) rankSumPos += avgRank;
    }
    i = j + 1;
  }
  return (rankSumPos - (pos * (pos + 1)) / 2) / (pos * neg);
}

export function logRmse(predLog: number[], actualLog: number[]): number {
  if (predLog.length === 0) return 0;
  let ss = 0;
  for (let i = 0; i < predLog.length; i++) {
    const d = predLog[i] - actualLog[i];
    ss += d * d;
  }
  return Math.sqrt(ss / predLog.length);
}

// ---------------------------------------------------------------------------
// Value parts + implied value
// ---------------------------------------------------------------------------

export const GROWTH_WEIGHT = 0.6;
export const MATURITY_FLOOR = 0.7;
export const MATURITY_RANGE = 0.3;
export const MATURITY_DAYS = 1095;
export const UNKNOWN_AGE_DAYS = 365;

export function growthMultiplier(change7d: number | null): number {
  return 1 + GROWTH_WEIGHT * (clamp(change7d ?? 0, -50, 100) / 100);
}

export function maturityMultiplier(age: number | null): number {
  return MATURITY_FLOOR + MATURITY_RANGE * (Math.min(age ?? UNKNOWN_AGE_DAYS, MATURITY_DAYS) / MATURITY_DAYS);
}

export interface ValueParts {
  sizeValue: number;
  catMult: number;
  growthMult: number;
  maturityMult: number;
  odds: number;
  implied: number;
}

export interface ModelContext {
  a: number;
  b: number;
  calib: Map<string, number>;
  catShare: Map<string, number>;
  globalShare: number;
  oddsModel: OddsModel;
  asOfMs: number;
  terms: Terms;
}

export function valueParts(p: Protocol, ctx: ModelContext): ValueParts {
  const age = ageDays(ctx.asOfMs, p.listed_at);
  const sizeValue = Math.exp(ctx.a + ctx.b * Math.log(Math.max(1, p.tvl_usd)));
  const rawCalib = p.category === null ? 0 : (ctx.calib.get(p.category) ?? 0);
  const catMult = ctx.terms.category ? Math.exp(rawCalib) : 1;
  const growthMult = ctx.terms.growth ? growthMultiplier(p.change_7d) : 1;
  const maturityMult = ctx.terms.maturity ? maturityMultiplier(age) : 1;
  const feats = oddsFeatures(p, age, ctx.catShare, ctx.globalShare);
  const odds = ctx.terms.odds ? predictOdds(ctx.oddsModel, feats) : 1;
  const implied = Math.max(
    1,
    Math.round(sizeValue * catMult * growthMult * maturityMult * Math.max(odds, 0.05)),
  );
  return { sizeValue, catMult, growthMult, maturityMult, odds, implied };
}

/** Value-model prediction of log(mcap) for a live protocol (no odds term:
 *  odds is a probability, not a value scale). Used for held-out RMSE. */
export function valueLogPrediction(p: Protocol, ctx: ModelContext): number {
  const age = ageDays(ctx.asOfMs, p.listed_at);
  const sizeValue = Math.exp(ctx.a + ctx.b * Math.log(Math.max(1, p.tvl_usd)));
  const rawCalib = p.category === null ? 0 : (ctx.calib.get(p.category) ?? 0);
  const catMult = ctx.terms.category ? Math.exp(rawCalib) : 1;
  const growthMult = ctx.terms.growth ? growthMultiplier(p.change_7d) : 1;
  const maturityMult = ctx.terms.maturity ? maturityMultiplier(age) : 1;
  return Math.log(Math.max(1, sizeValue * catMult * growthMult * maturityMult));
}

// ---------------------------------------------------------------------------
// Farm plans (8 steps per row, derived from the protocol's own record)
// ---------------------------------------------------------------------------

export interface FarmInputs {
  name: string;
  category: string | null;
  chain: string;
  tvl: number;
  age: number | null;
  implied: number;
}

export function farmCapital(tvl: number): number {
  if (tvl >= 1_000_000_000) return 250;
  if (tvl >= 100_000_000) return 150;
  if (tvl >= 25_000_000) return 100;
  return 50;
}

export function holdDays(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

export function farmTotalCost(capital: number, hold: number): number {
  return capital + 8 + 2 * (hold / 7) + 3;
}

export function formatMoney(n: number): string {
  const r = Math.round(n * 100) / 100;
  return Number.isInteger(r) ? String(r) : String(r);
}

export function breakevenPct(totalCost: number, implied: number): number {
  if (implied <= 0) return 100;
  return Math.round((100 * totalCost) / implied * 10000) / 10000;
}

function mainActionText(category: string | null, name: string, capital: number, chain: string): string {
  const c = category ?? "";
  const x = `$${capital}`;
  if (c.includes("Lending") || c.includes("CDP") || c.includes("Collateral")) {
    return `Supply ${x} of USDC to ${name} on ${chain} and keep the position open.`;
  }
  if (c.includes("Dex") || c.includes("Yield") || c.includes("Leveraged")) {
    return `Provide ${x} of liquidity to ${name}'s main pool on ${chain} and keep the position open.`;
  }
  if (c.includes("Bridge")) {
    return `Bridge ${x} of USDC to ${chain} through ${name} and use the bridged funds in its app.`;
  }
  if (c.includes("Stak") || c.includes("Restak")) {
    return `Stake ${x} of the chain's staking asset through ${name} and keep the receipt.`;
  }
  if (c.includes("Perpetual") || c.includes("Deriv") || c.includes("Option")) {
    return `Deposit ${x} of USDC as margin on ${name} and open one small hedge.`;
  }
  if (c.includes("Prediction")) {
    return `Fund ${x} and place one market position on ${name}.`;
  }
  if (c.includes("Curator") || c.includes("Allocator")) {
    return `Deposit ${x} into a ${name} vault on ${chain} and keep the shares.`;
  }
  if (c.includes("Stable")) {
    return `Mint or deposit ${x} of the stable asset through ${name} on ${chain}.`;
  }
  if (c.includes("RWA")) {
    return `Mint ${x} of the protocol's yield asset on ${chain} and hold it.`;
  }
  if (c.includes("Insurance")) {
    return `Buy ${x} of cover from ${name} on ${chain} and keep the policy.`;
  }
  return `Deposit ${x} of USDC into ${name} on ${chain} and keep the position open.`;
}

export function buildFarmSteps(inp: FarmInputs): string[] {
  const capital = farmCapital(inp.tvl);
  const hold = holdDays(inp.age);
  const totalCost = farmTotalCost(capital, hold);
  const be = breakevenPct(totalCost, inp.implied);
  const gas2 = capital < 150 ? "$4" : "$8";
  const steps: Array<[string, string, string]> = [
    [
      "Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.",
      "under $3 of gas for the first transaction",
      "5 minutes",
    ],
    [
      mainActionText(inp.category, inp.name, capital, inp.chain),
      `$${capital} of capital and about ${gas2} of gas`,
      "15 minutes to set up",
    ],
    [
      "Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.",
      "about $2 of gas a week",
      "10 minutes a week",
    ],
    [
      `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      `the $${capital} stays in the position`,
      `${hold} days`,
    ],
    [
      "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
      "no fee to check, and never pay to claim",
      "10 minutes",
    ],
    [
      `This farm costs about $${formatMoney(totalCost)} all-in; it pays if farmers receive at least ${be}% of the implied value.`,
      `about $${formatMoney(totalCost)} all-in (capital plus gas)`,
      `${hold} days of holding`,
    ],
    [
      "No token is guaranteed: this protocol records no token, and a farm can lose money to smart-contract risk, price moves or a snapshot that never pays. Never pay anyone to claim.",
      "the position's own risk, not a fee",
      "read before you deposit",
    ],
    [
      "Write the wallet, the dates and every transaction in a farm log; unwind by withdrawing in the reverse order and revoking the approvals.",
      "nothing but the log",
      "5 minutes",
    ],
  ];
  return steps.map(([text, cost, time]) => {
    let s = `${text} Cost: ${cost}. Time: ${time}.`;
    if (s.length > 600) s = s.slice(0, 596) + "...";
    if (s.length < 20) s = s.padEnd(20, ".");
    return s;
  });
}

// ---------------------------------------------------------------------------
// Board validation (internal gate before writing)
// ---------------------------------------------------------------------------

export interface BoardRowLike {
  rank: number;
  slug: string;
  implied_value_usd: number;
  farm_steps: string[];
}

export function boardIssues(rows: BoardRowLike[], watchlist: string[]): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.rank !== i + 1) issues.push(`rank ${r.slug} is ${r.rank}, expected ${i + 1}`);
    if (seen.has(r.slug)) issues.push(`duplicate slug ${r.slug}`);
    seen.add(r.slug);
    if (!(Number.isInteger(r.implied_value_usd) && r.implied_value_usd > 0)) {
      issues.push(`implied not a positive whole for ${r.slug}`);
    }
    if (i > 0 && rows[i - 1].implied_value_usd < r.implied_value_usd) {
      issues.push(`implied increases at rank ${r.rank}`);
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      issues.push(`farm_steps count ${r.farm_steps.length} for ${r.slug}`);
    }
    for (const s of r.farm_steps) {
      if (s.length < 20 || s.length > 600) {
        issues.push(`farm step length ${s.length} for ${r.slug}`);
      }
    }
  }
  if (rows.length > 0 && rows.every((r) => r.implied_value_usd === rows[0].implied_value_usd)) {
    issues.push("all implied values equal");
  }
  for (const w of watchlist) {
    if (!seen.has(w)) issues.push(`watchlist slug missing: ${w}`);
  }
  return issues;
}
