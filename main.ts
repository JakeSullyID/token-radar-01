// Token Radar — entry program ("radar-2").
// Reads a sealed DefiLlama protocol snapshot, fits the model at runtime,
// writes a ranked board, the dashboard's data, and a dossier.
//
// Usage: node main.ts [--input <snapshot.json|dir>] [--output <dir>]
//   Input defaults to /input/snapshot.json; output defaults to
//   $MAKEFUN_OUTPUT_DIR or /output. Node 22+, standard library only.

import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { buildDossier } from "./vendor/makefun-board.ts";
import {
  ALL_TERMS,
  ageDays,
  auc,
  boardIssues,
  breakevenPct,
  buildFarmSteps,
  categoryCalibration,
  categoryLiveShare,
  coerceProtocol,
  exclusionCode,
  exclusionReasonText,
  farmCapital,
  farmTotalCost,
  fitLogistic,
  foldOf,
  globalLiveShare,
  hasToken,
  holdDays,
  huberFit,
  isPreToken,
  isSizePeer,
  logRmse,
  median,
  oddsFeatures,
  parseDay,
  predictOdds,
  valueLogPrediction,
  valueParts,
} from "./lib/model.ts";
import type {
  ModelContext,
  OddsModel,
  Protocol,
  Terms,
} from "./lib/model.ts";

const MODEL_VERSION = "radar-2";
const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const AS_OF_RE = /^\d{4}-\d{2}-\d{2}$/;

const HERE = dirname(fileURLToPath(import.meta.url));

function fail(code: number, message: string): never {
  console.error(message);
  process.exit(code);
}

function parseArgs(argv: string[]): { input: string | null; output: string | null } {
  let input: string | null = null;
  let output: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--input" && i + 1 < argv.length) input = argv[++i];
    else if (argv[i] === "--output" && i + 1 < argv.length) output = argv[++i];
    else if (argv[i] === "--help" || argv[i] === "-h") {
      console.log("Usage: node main.ts [--input <snapshot.json|dir>] [--output <dir>]");
      process.exit(0);
    } else {
      fail(2, `main.ts: unknown argument: ${argv[i]}`);
    }
  }
  return { input, output };
}

function resolveInput(inputArg: string | null): string {
  if (inputArg !== null) {
    const st = existsSync(inputArg) ? statSync(inputArg) : null;
    if (st === null) fail(2, `main.ts: snapshot not found: ${inputArg}`);
    return st.isDirectory() ? join(inputArg, "snapshot.json") : inputArg;
  }
  return "/input/snapshot.json";
}

interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

function loadSnapshot(path: string): Snapshot {
  if (!existsSync(path)) fail(2, `main.ts: snapshot not found: ${path}`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    fail(2, `main.ts: snapshot is not valid JSON: ${path} (${String(e)})`);
  }
  if (typeof raw !== "object" || raw === null) {
    fail(2, "main.ts: snapshot must be a JSON object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.as_of !== "string" || !AS_OF_RE.test(r.as_of)) {
    fail(2, "main.ts: snapshot as_of must be a YYYY-MM-DD string");
  }
  if (typeof r.source !== "string") fail(2, "main.ts: snapshot source must be a string");
  if (
    typeof r.floor_usd !== "number" ||
    !Number.isInteger(r.floor_usd) ||
    r.floor_usd <= 0
  ) {
    fail(2, "main.ts: snapshot floor_usd must be a positive integer");
  }
  if (!Array.isArray(r.protocols)) fail(2, "main.ts: snapshot protocols must be an array");
  if (
    !Array.isArray(r.watchlist) ||
    !r.watchlist.every((w) => typeof w === "string")
  ) {
    fail(2, "main.ts: snapshot watchlist must be a string array");
  }
  const protocols: Protocol[] = [];
  for (let i = 0; i < r.protocols.length; i++) {
    const p = coerceProtocol(r.protocols[i]);
    if (p === null) fail(2, `main.ts: protocol at index ${i} lacks slug/name/tvl_usd`);
    protocols.push(p);
  }
  const bySlug = new Map(protocols.map((p) => [p.slug, p]));
  for (const w of r.watchlist as string[]) {
    if (!bySlug.has(w)) fail(2, `main.ts: watchlist slug not in protocols: ${w}`);
  }
  return {
    as_of: r.as_of as string,
    source: r.source as string,
    floor_usd: r.floor_usd as number,
    protocols,
    watchlist: [...(r.watchlist as string[])].sort(),
  };
}

// ---------------------------------------------------------------------------
// Model fitting
// ---------------------------------------------------------------------------

function fitContext(protocols: Protocol[], asOfMs: number, terms: Terms): ModelContext {
  const liveFit = protocols.filter(isSizePeer);
  const points = liveFit.map((p) => ({
    x: Math.log(p.tvl_usd),
    y: Math.log(p.mcap_usd as number),
  }));
  const { a, b } = huberFit(points);
  const calib = categoryCalibration(liveFit, a, b);
  const global = globalLiveShare(protocols);
  const catShare = categoryLiveShare(protocols, global);
  const X: number[][] = [];
  const y: number[] = [];
  for (const p of protocols) {
    X.push(oddsFeatures(p, ageDays(asOfMs, p.listed_at), catShare, global));
    y.push(hasToken(p) ? 1 : 0);
  }
  const oddsModel: OddsModel = fitLogistic(X, y);
  return { a, b, calib, catShare, globalShare: global, oddsModel, asOfMs, terms };
}

interface FoldResult {
  fold: 0 | 1;
  oddsAuc: number;
  sizeRmseRatio: number;
  sizeRmseOurs: number;
  sizeRmseFlat: number;
  ablations: Record<string, { aucDelta: number; rmseDelta: number }>;
}

function validateFold(
  protocols: Protocol[],
  fold: 0 | 1,
  asOfMs: number,
): FoldResult {
  const train = protocols.filter((p) => foldOf(p.slug) !== fold);
  const test = protocols.filter((p) => foldOf(p.slug) === fold);
  const full = fitContext(train, asOfMs, ALL_TERMS);

  // (a) held-out odds AUC
  const oddsScores = test.map((p) =>
    predictOdds(
      full.oddsModel,
      oddsFeatures(p, ageDays(asOfMs, p.listed_at), full.catShare, full.globalShare),
    ),
  );
  const labels = test.map((p) => (hasToken(p) ? 1 : 0));
  const oddsAuc = auc(oddsScores, labels);

  // (b) size-curve held-out log-RMSE vs the flat multiple
  const testLive = test.filter(isSizePeer);
  const trainLive = train.filter(isSizePeer);
  const flatMult = median(
    trainLive.map((p) => (p.mcap_usd as number) / p.tvl_usd),
  );
  const predLog = testLive.map((p) => valueLogPrediction(p, full));
  const flatLog = testLive.map((p) => Math.log(Math.max(1, flatMult * p.tvl_usd)));
  const actualLog = testLive.map((p) => Math.log(p.mcap_usd as number));
  const sizeRmseOurs = logRmse(predLog, actualLog);
  const sizeRmseFlat = logRmse(flatLog, actualLog);
  const sizeRmseRatio = sizeRmseFlat > 0 ? sizeRmseOurs / sizeRmseFlat : 1;

  // (c) ablations: full model vs each term neutralized.
  // AUC uses the implied value as the ranking score for "has token";
  // RMSE uses the value-model log prediction on held-out live protocols.
  const fullImplied = test.map((p) => valueParts(p, full).implied);
  const aucFull = auc(fullImplied, labels);
  const ablations: FoldResult["ablations"] = {};
  for (const term of ["growth", "category", "odds", "maturity"] as const) {
    const ablated: ModelContext = {
      ...full,
      terms: { ...ALL_TERMS, [term]: false },
    };
    const ablatedImplied = test.map((p) => valueParts(p, ablated).implied);
    const aucAblated = auc(ablatedImplied, labels);
    const predAblated = testLive.map((p) => valueLogPrediction(p, ablated));
    const rmseAblated = logRmse(predAblated, actualLog);
    ablations[term] = {
      aucDelta: aucFull - aucAblated,
      rmseDelta: sizeRmseOurs - rmseAblated,
    };
  }

  return {
    fold,
    oddsAuc,
    sizeRmseRatio,
    sizeRmseOurs,
    sizeRmseFlat,
    ablations,
  };
}

// ---------------------------------------------------------------------------
// Board + ledger
// ---------------------------------------------------------------------------

interface BoardRow {
  rank: number;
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
  token_status: "pre-token";
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    odds: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function buildBoard(
  snap: Snapshot,
  ctx: ModelContext,
): { rows: BoardRow[]; earlyCount: number } {
  const bySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
  const boardSlugs = new Set<string>();
  for (const w of snap.watchlist) boardSlugs.add(w);
  let earlyCount = 0;
  for (const p of snap.protocols) {
    if (!isPreToken(p)) continue;
    if (p.tvl_usd >= snap.floor_usd) continue;
    if (exclusionCode(p) !== null) continue;
    if (!boardSlugs.has(p.slug)) earlyCount++;
    boardSlugs.add(p.slug);
  }
  const scored: Array<{ p: Protocol; parts: ReturnType<typeof valueParts> }> = [];
  for (const slug of boardSlugs) {
    const p = bySlug.get(slug);
    if (!p) continue;
    scored.push({ p, parts: valueParts(p, ctx) });
  }
  scored.sort((x, y) => {
    if (y.parts.implied !== x.parts.implied) return y.parts.implied - x.parts.implied;
    return x.p.slug < y.p.slug ? -1 : x.p.slug > y.p.slug ? 1 : 0;
  });
  const rows: BoardRow[] = scored.map(({ p, parts }, i) => {
    const age = ageDays(ctx.asOfMs, p.listed_at);
    const chain = p.chains.length > 0 ? p.chains[0] : "its main chain";
    const capital = farmCapital(p.tvl_usd);
    const hold = holdDays(age);
    const totalCost = farmTotalCost(capital, hold);
    const farmSteps = buildFarmSteps({
      name: p.name,
      category: p.category,
      chain,
      tvl: p.tvl_usd,
      age,
      implied: parts.implied,
    });
    return {
      rank: i + 1,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      gecko_id: p.gecko_id,
      symbol: p.symbol,
      token_status: "pre-token",
      age_days: age,
      implied_value_usd: parts.implied,
      model: {
        base_multiple: round4(parts.sizeValue / p.tvl_usd),
        growth_pct: round4(p.change_7d ?? 0),
        growth_multiplier: round4(parts.growthMult),
        maturity_multiplier: round4(parts.maturityMult),
        odds: round4(parts.odds),
        age_days: age,
      },
      farm_steps: farmSteps,
    };
  });
  return { rows, earlyCount };
}

function ledgerReason(p: Protocol, onBoard: Set<string>): string {
  if (onBoard.has(p.slug)) return "";
  if (hasToken(p)) return "";
  if (p.category === "CEX") return "exchange (CEX)";
  const code = exclusionCode(p);
  if (code === null) return "below floor, not pre-token";
  return exclusionReasonText(code);
}

// ---------------------------------------------------------------------------
// Output helpers
// ---------------------------------------------------------------------------

function emptyDirContents(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

function copyTreeFiles(srcDir: string, dstDir: string): string[] {
  mkdirSync(dstDir, { recursive: true });
  const copied: string[] = [];
  if (!existsSync(srcDir)) return copied;
  for (const name of readdirSync(srcDir)) {
    if (name.startsWith(".")) continue;
    const src = join(srcDir, name);
    const st = statSync(src);
    if (!st.isFile()) continue;
    if (!PLAIN_NAME.test(name)) {
      fail(1, `main.ts: file name not allowed in output copy: ${name}`);
    }
    cpSync(src, join(dstDir, name));
    copied.push(name);
  }
  return copied;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  const inputPath = resolveInput(args.input);
  const outDir =
    args.output ?? process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
  const snap = loadSnapshot(inputPath);
  const asOfMs = parseDay(snap.as_of) as number;

  // Fit + validate (2-fold, held-out).
  const fold0 = validateFold(snap.protocols, 0, asOfMs);
  const fold1 = validateFold(snap.protocols, 1, asOfMs);

  // Ablation keep/drop: a term stays only if it improves held-out AUC or
  // reduces held-out RMSE in BOTH folds.
  const terms: Terms = { ...ALL_TERMS };
  const droppedTerms: string[] = [];
  const ablationReport: Record<
    string,
    { kept: boolean; auc_delta_fold0: number; auc_delta_fold1: number; rmse_delta_fold0: number; rmse_delta_fold1: number }
  > = {};
  for (const term of ["growth", "category", "odds", "maturity"] as const) {
    const d0 = fold0.ablations[term];
    const d1 = fold1.ablations[term];
    const improvesAuc = d0.aucDelta > 0 && d1.aucDelta > 0;
    const improvesRmse = d0.rmseDelta < 0 && d1.rmseDelta < 0;
    const kept = improvesAuc || improvesRmse;
    terms[term] = kept;
    if (!kept) droppedTerms.push(term);
    ablationReport[term] = {
      kept,
      auc_delta_fold0: round4(d0.aucDelta),
      auc_delta_fold1: round4(d1.aucDelta),
      rmse_delta_fold0: round4(d0.rmseDelta),
      rmse_delta_fold1: round4(d1.rmseDelta),
    };
  }

  // Final fit on the whole snapshot, with dropped terms neutralized.
  const ctx = fitContext(snap.protocols, asOfMs, terms);
  const { rows, earlyCount } = buildBoard(snap, ctx);
  const issues = boardIssues(rows, snap.watchlist);
  if (issues.length > 0) {
    fail(1, `main.ts: board failed validation:\n${issues.join("\n")}`);
  }

  // Live set for the dashboard: top 24 live-token protocols by mcap.
  const live = snap.protocols
    .filter((p) => hasToken(p) && p.category !== "CEX" && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number))
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));

  // Ledger: every protocol, with status + exclusion reason.
  const onBoard = new Set(rows.map((r) => r.slug));
  const ledger = [...snap.protocols]
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      status: onBoard.has(p.slug)
        ? "ranked"
        : hasToken(p)
          ? "live-token"
          : "excluded",
      reason: ledgerReason(p, onBoard),
    }));

  // Compact rows for the dashboard (full precision so the page recomputes
  // the exact implied value from the row's own fields; farm_steps included
  // so the detail panel needs no fetch).
  const protocolBySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
  const compactRows = rows.map((r) => {
    const p = protocolBySlug.get(r.slug) as Protocol;
    const parts = valueParts(p, ctx);
    const capital = farmCapital(p.tvl_usd);
    const hold = holdDays(r.age_days);
    const totalCost = farmTotalCost(capital, hold);
    return {
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      odds: parts.odds,
      implied_value_usd: r.implied_value_usd,
      growth_multiplier: parts.growthMult,
      maturity_multiplier: parts.maturityMult,
      size_value: parts.sizeValue,
      cat_mult: parts.catMult,
      farm_cost_usd: Math.round(totalCost * 100) / 100,
      breakeven_pct: breakevenPct(totalCost, r.implied_value_usd),
      hold_days: hold,
      farm_econ: { capital, hold_days: hold },
      farm_steps: r.farm_steps,
    };
  });

  // Scatter data for the Model tab: size-curve peers, log TVL vs log mcap.
  const scatter = snap.protocols
    .filter(isSizePeer)
    .map((p) => [
      Math.round(Math.log(p.tvl_usd) * 10000) / 10000,
      Math.round(Math.log(p.mcap_usd as number) * 10000) / 10000,
    ])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const calibObj: Record<string, number> = {};
  for (const k of [...ctx.calib.keys()].sort()) {
    calibObj[k] = round4(ctx.calib.get(k) as number);
  }

  // Per-category table for the Model tab: every category with n protocols,
  // live-token count, raw + shrunk live share, and the size-curve
  // calibration log-residual (null when no live peer calibrates it).
  const catCounts = new Map<string, { n: number; live: number }>();
  for (const p of snap.protocols) {
    if (p.category === null) continue;
    const c = catCounts.get(p.category) ?? { n: 0, live: 0 };
    c.n += 1;
    if (hasToken(p)) c.live += 1;
    catCounts.set(p.category, c);
  }
  const categories = [...catCounts.entries()]
    .map(([category, c]) => ({
      category,
      n: c.n,
      live: c.live,
      raw_live_share: Math.round((c.n > 0 ? c.live / c.n : ctx.globalShare) * 10000) / 10000,
      shrunk_live_share: round4(ctx.catShare.get(category) ?? ctx.globalShare),
      size_calibration: ctx.calib.has(category)
        ? round4(ctx.calib.get(category) as number)
        : null,
    }))
    .sort((x, y) => y.n - x.n || (x.category < y.category ? -1 : x.category > y.category ? 1 : 0));

  const radar = {
    as_of: snap.as_of,
    source: snap.source,
    floor_usd: snap.floor_usd,
    model_version: MODEL_VERSION,
    model: {
      size_a: round4(ctx.a),
      size_b: round4(ctx.b),
      size_a_full: ctx.a,
      size_b_full: ctx.b,
      growth_weight: 0.6,
      maturity_floor: 0.7,
      maturity_range: 0.3,
      maturity_days: 1095,
      unknown_age_days: 365,
      category_calibration: calibObj,
      global_live_share: round4(ctx.globalShare),
      odds_coef: ctx.oddsModel.coef.map((c) => round4(c)),
      odds_means: ctx.oddsModel.means.map((m) => round4(m)),
      odds_stds: ctx.oddsModel.stds.map((s) => round4(s)),
      odds_features: [
        "ln TVL",
        "age in years (min 1y, capped 5y)",
        "7d growth, clamped -50..100, /100",
        "multichain (>=3 chains)",
        "category live share (shrunk)",
      ],
      categories,
    },
    validation: {
      odds_auc_fold0: round4(fold0.oddsAuc),
      odds_auc_fold1: round4(fold1.oddsAuc),
      size_rmse_ratio_fold0: round4(fold0.sizeRmseRatio),
      size_rmse_ratio_fold1: round4(fold1.sizeRmseRatio),
      size_rmse_ours_fold0: round4(fold0.sizeRmseOurs),
      size_rmse_flat_fold0: round4(fold0.sizeRmseFlat),
      size_rmse_ours_fold1: round4(fold1.sizeRmseOurs),
      size_rmse_flat_fold1: round4(fold1.sizeRmseFlat),
      ablations: ablationReport,
      dropped_terms: droppedTerms,
    },
    watchlist_size: snap.watchlist.length,
    board_size: rows.length,
    early_size: earlyCount,
    live_size: live.length,
    ledger_size: ledger.length,
    rows: compactRows,
    live,
    ledger,
    scatter,
  };

  // ---- Write outputs ------------------------------------------------------
  emptyDirContents(outDir);

  const boardJson = JSON.stringify({ rows }, null, 0) + "\n";
  writeFileSync(join(outDir, "board.json"), boardJson, "utf8");
  const dataJs = `window.RADAR=${JSON.stringify(radar)};\n`;
  writeFileSync(join(outDir, "data.js"), dataJs, "utf8");

  const dashCopied = copyTreeFiles(join(HERE, "dashboard"), join(outDir, "dashboard"));
  const shotsCopied = copyTreeFiles(join(HERE, "screenshots"), join(outDir, "screenshots"));
  if (shotsCopied.length < 3) {
    fail(1, `main.ts: need at least 3 screenshots, found ${shotsCopied.length}`);
  }
  if (!dashCopied.includes("index.html")) {
    fail(1, "main.ts: dashboard/index.html missing");
  }

  const dossier = buildDossier(outDir, {
    text_max_bytes: 65536,
    screenshots: { max: 4, max_bytes: 524288 },
    dashboard: { max_files: 400, max_bytes: 4194304 },
  });
  writeFileSync(join(outDir, "dossier.json"), dossier);

  // ---- Report -------------------------------------------------------------
  console.log(`size curve: log(mcap) = ${ctx.a.toFixed(4)} + ${ctx.b.toFixed(4)} * log(TVL)`);
  console.log(
    `category calibration (shrunk, clamped): ${Object.entries(calibObj)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ")}`,
  );
  console.log(
    `odds model: intercept=${ctx.oddsModel.coef[0].toFixed(4)} coef=[${ctx.oddsModel.coef
      .slice(1)
      .map((c) => c.toFixed(4))
      .join(", ")}] features=[lnTVL, ageYrs, growth, multichain, catShare]`,
  );
  console.log(
    `held-out odds AUC: fold0=${fold0.oddsAuc.toFixed(4)} fold1=${fold1.oddsAuc.toFixed(4)}`,
  );
  console.log(
    `size-curve blind miss vs starter (ratio, <1 is better): fold0=${fold0.sizeRmseRatio.toFixed(4)} (ours ${fold0.sizeRmseOurs.toFixed(4)} vs flat ${fold0.sizeRmseFlat.toFixed(4)}) fold1=${fold1.sizeRmseRatio.toFixed(4)} (ours ${fold1.sizeRmseOurs.toFixed(4)} vs flat ${fold1.sizeRmseFlat.toFixed(4)})`,
  );
  for (const term of ["growth", "category", "odds", "maturity"] as const) {
    const rep = ablationReport[term];
    console.log(
      `ablation ${term}: ${rep.kept ? "KEPT" : "DROPPED"} (dAUC fold0=${rep.auc_delta_fold0} fold1=${rep.auc_delta_fold1}; dRMSE fold0=${rep.rmse_delta_fold0} fold1=${rep.rmse_delta_fold1})`,
    );
  }
  console.log(
    `board: ${rows.length} rows (${snap.watchlist.length} watchlist + ${earlyCount} early below floor); rank 1 ${rows[0].slug} implied $${rows[0].implied_value_usd.toLocaleString("en-US")}`,
  );
  console.log(`protocols ${snap.protocols.length}, watchlist ${snap.watchlist.length}, rows scored ${rows.length}, files written ${2 + dashCopied.length + shotsCopied.length + 1}`);
  console.log(
    `wrote ${join(outDir, "board.json")}, ${join(outDir, "data.js")}, ${join(outDir, "dashboard")} (${dashCopied.length} files), ${join(outDir, "screenshots")} (${shotsCopied.length} files), ${join(outDir, "dossier.json")}`,
  );
}

main();
