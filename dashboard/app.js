/* Token Radar — dashboard logic. Reads window.RADAR (written by main.ts),
 * renders the board / live / ledger / model tabs, filters + sorting + hash
 * state, and the right-side detail panel. No network: no fetch, no imports. */
(function () {
  "use strict";
  var R = window.RADAR;
  if (!R || !R.rows) {
    document.getElementById("board-body").innerHTML =
      '<tr><td colspan="7">Dashboard data failed to load.</td></tr>';
    return;
  }

  // ---------- formatting ----------
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtUsd(n) {
    if (n == null || !isFinite(n)) return "—";
    if (n >= 1e9) return "$" + (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return "$" + (n / 1e3).toFixed(1) + "k";
    return "$" + Math.round(n).toLocaleString("en-US");
  }
  function fmtMoney2(n) {
    return "$" + Math.round(n).toLocaleString("en-US");
  }
  function fmtPct(v) {
    if (v == null) return "—";
    return (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
  }
  function fmtAge(d) {
    if (d == null) return "unknown";
    if (d >= 365) return (d / 365).toFixed(1) + "y";
    return d + "d";
  }
  function fmtMult(m) { return "×" + m.toFixed(3); }
  function farmCapital(tvl) {
    if (tvl >= 1e9) return 250;
    if (tvl >= 1e8) return 150;
    if (tvl >= 25e6) return 100;
    return 50;
  }

  // ---------- state ----------
  var state = { q: "", category: "", chain: "", band: "", watchlist: false, tab: "board", slug: "", sort: "implied", dir: -1 };
  var SORT_LABELS = { rank: "Rank", name: "Protocol", tvl: "TVL", growth: "7d", age: "Age", odds: "Odds", implied: "Implied value" };

  function readHash() {
    var h = location.hash.replace(/^#/, "");
    var p = new URLSearchParams(h);
    state.q = p.get("q") || "";
    state.category = p.get("category") || "";
    state.chain = p.get("chain") || "";
    state.band = p.get("band") || "";
    state.watchlist = p.get("watchlist") === "1";
    state.tab = p.get("tab") || "board";
    state.slug = p.get("p") || "";
    if (["board", "live", "ledger", "model"].indexOf(state.tab) < 0) state.tab = "board";
  }
  function writeHash() {
    var p = new URLSearchParams();
    if (state.q) p.set("q", state.q);
    if (state.category) p.set("category", state.category);
    if (state.chain) p.set("chain", state.chain);
    if (state.band) p.set("band", state.band);
    if (state.watchlist) p.set("watchlist", "1");
    if (state.tab !== "board") p.set("tab", state.tab);
    if (state.slug) p.set("p", state.slug);
    var s = p.toString();
    history.replaceState(null, "", s ? "#" + s : "#");
  }

  // ---------- elements ----------
  var $ = function (id) { return document.getElementById(id); };
  var qEl = $("q"), catEl = $("category"), chainEl = $("chain"), bandEl = $("band"),
      wlEl = $("watchlist-only"), countEl = $("row-count");

  function fillSelect(el, values) {
    var cur = el.value;
    var html = '<option value="">' + (el === catEl ? "All categories" : "All chains") + "</option>";
    values.forEach(function (v) {
      html += '<option value="' + esc(v) + '"' + (v === cur ? " selected" : "") + ">" + esc(v) + "</option>";
    });
    el.innerHTML = html;
  }
  var categories = [], chains = [];
  R.rows.forEach(function (r) {
    if (r.category && categories.indexOf(r.category) < 0) categories.push(r.category);
    (r.chains || []).forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); });
  });
  categories.sort(); chains.sort();
  fillSelect(catEl, categories);
  fillSelect(chainEl, chains);

  // ---------- KPI strip ----------
  $("meta-snapshot").textContent = "Snapshot " + R.as_of;
  $("kpi-watch").textContent = R.watchlist_size + " / " + R.watchlist_size;
  $("kpi-ranked").textContent = String(R.board_size);
  $("kpi-ledger").textContent = String(R.ledger_size);
  var v = R.validation;
  $("kpi-auc").textContent = v.odds_auc_fold0.toFixed(2) + " / " + v.odds_auc_fold1.toFixed(2);
  var missAvg = (v.size_rmse_ratio_fold0 + v.size_rmse_ratio_fold1) / 2;
  $("kpi-miss").textContent = missAvg.toFixed(2) + " avg";

  // ---------- filtering + sorting ----------
  function inBand(r) {
    if (!state.band) return true;
    var t = r.tvl_usd;
    if (state.band === "50") return t >= 50e6;
    if (state.band === "25") return t >= 25e6 && t < 50e6;
    if (state.band === "10") return t >= 10e6 && t < 25e6;
    return t >= 5e6 && t < 10e6;
  }
  function matches(r) {
    if (state.q) {
      var q = state.q.toLowerCase();
      var hay = (r.name + " " + (r.category || "") + " " + (r.chains || []).join(" ")).toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    if (state.category && r.category !== state.category) return false;
    if (state.chain && (r.chains || []).indexOf(state.chain) < 0) return false;
    if (!inBand(r)) return false;
    if (state.watchlist && r.tvl_usd < R.floor_usd) return false;
    return true;
  }
  function sortRows(rows) {
    var k = state.sort, d = state.dir;
    var val = {
      rank: function (r) { return r.rank; },
      name: function (r) { return r.name.toLowerCase(); },
      tvl: function (r) { return r.tvl_usd; },
      growth: function (r) { return r.change_7d == null ? -Infinity : r.change_7d; },
      age: function (r) { return r.age_days == null ? -1 : r.age_days; },
      odds: function (r) { return r.odds; },
      implied: function (r) { return r.implied_value_usd; }
    }[k];
    return rows.slice().sort(function (a, b) {
      var va = val(a), vb = val(b);
      if (va < vb) return -1 * d;
      if (va > vb) return 1 * d;
      return a.slug < b.slug ? -1 : 1;
    });
  }

  var maxImplied = R.rows.length ? R.rows[0].implied_value_usd : 1;

  function renderBoard() {
    var rows = sortRows(R.rows.filter(matches));
    var html = "";
    rows.forEach(function (r) {
      var pct = Math.max(2, Math.round((r.implied_value_usd / maxImplied) * 100));
      var g = r.change_7d;
      var gCls = g == null ? "" : g >= 0 ? "up" : "down";
      var sub = esc(r.category || "Uncategorized") + " on " + esc((r.chains || []).slice(0, 2).join(", ") || "—");
      html += '<tr data-slug="' + esc(r.slug) + '"' + (r.slug === state.slug ? ' class="selected"' : "") + ">"
        + '<td class="rank">' + r.rank + "</td>"
        + '<td><span class="pname">' + esc(r.name) + '<span class="pill">no token</span></span><span class="psub">' + sub + "</span></td>"
        + '<td class="num">' + fmtUsd(r.tvl_usd) + "</td>"
        + '<td class="num ' + gCls + '">' + fmtPct(g) + "</td>"
        + '<td class="num">' + fmtAge(r.age_days) + "</td>"
        + '<td class="num">' + r.odds.toFixed(2) + "</td>"
        + '<td><span class="bar-wrap"><span class="bar"><i style="width:' + pct + '%"></i></span><span class="imp">' + fmtUsd(r.implied_value_usd) + "</span></span></td>"
        + "</tr>";
    });
    $("board-body").innerHTML = html || '<tr><td colspan="7">No rows match these filters.</td></tr>';
    countEl.textContent = rows.length + " rows shown";
    document.querySelectorAll("#board-table thead th").forEach(function (th) {
      var k = th.getAttribute("data-sort");
      th.textContent = SORT_LABELS[k] + (k === state.sort ? (state.dir === -1 ? " ▼" : " ▲") : "");
      th.setAttribute("aria-sort", k === state.sort ? (state.dir === -1 ? "descending" : "ascending") : "none");
    });
  }

  function renderLive() {
    var html = "";
    R.live.forEach(function (r, i) {
      var g = r.change_7d;
      var gCls = g == null ? "" : g >= 0 ? "up" : "down";
      html += "<tr>"
        + '<td class="num">' + (i + 1) + "</td>"
        + '<td><span class="pname">' + esc(r.name) + '<span class="pill live">live</span></span><span class="psub">' + esc(r.category || "Uncategorized") + " on " + esc((r.chains || []).slice(0, 2).join(", ") || "—") + "</span></td>"
        + '<td class="num">' + fmtUsd(r.tvl_usd) + "</td>"
        + '<td class="num ' + gCls + '">' + fmtPct(g) + "</td>"
        + '<td class="num">' + fmtUsd(r.mcap_usd) + "</td>"
        + "<td>already trades</td></tr>";
    });
    $("live-body").innerHTML = html;
  }

  function renderLedger() {
    var rows = R.ledger.filter(function (r) {
      if (state.q) {
        var q = state.q.toLowerCase();
        var hay = (r.name + " " + (r.category || "") + " " + (r.chains || []).join(" ")).toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      if (state.category && r.category !== state.category) return false;
      if (state.chain && (r.chains || []).indexOf(state.chain) < 0) return false;
      if (!inBand(r)) return false;
      return true;
    });
    var html = "";
    rows.forEach(function (r) {
      var pill = r.status === "ranked" ? "" : r.status === "live-token" ? " live" : " excl";
      html += "<tr>"
        + '<td><span class="pname">' + esc(r.name) + "</span><span class=\"psub\">" + esc(r.category || "Uncategorized") + " on " + esc((r.chains || []).slice(0, 2).join(", ") || "—") + "</span></td>"
        + '<td class="num">' + fmtUsd(r.tvl_usd) + "</td>"
        + '<td><span class="pill' + pill + '">' + esc(r.status) + "</span></td>"
        + "<td>" + esc(r.reason || "—") + "</td></tr>";
    });
    $("ledger-body").innerHTML = html || '<tr><td colspan="4">No ledger rows match these filters.</td></tr>';
  }

  // ---------- model tab ----------
  function renderModel() {
    var m = R.model;
    var chips = [
      ["size-curve a (intercept)", m.size_a.toFixed(4)],
      ["size-curve b (slope)", m.size_b.toFixed(4)],
      ["growth weight", String(m.growth_weight)],
      ["maturity floor", String(m.maturity_floor)],
      ["maturity range / days", m.maturity_range + " / " + m.maturity_days],
      ["unknown age", m.unknown_age_days + " days"],
      ["odds features", "ln TVL · age · growth · multichain · category share"],
      ["odds intercept", m.odds_coef[0].toFixed(4)],
      ["odds coef (std.)", m.odds_coef.slice(1).map(function (c) { return c.toFixed(3); }).join(" · ")]
    ];
    $("model-constants").innerHTML = chips.map(function (c) {
      return '<div class="chip"><span>' + esc(c[0]) + "</span><b>" + esc(c[1]) + "</b></div>";
    }).join("");
    var val = R.validation;
    var abl = val.ablations;
    var ablRows = ["growth", "category", "odds", "maturity"].map(function (t) {
      var a = abl[t];
      return "<tr><td>" + t + "</td><td>" + (a.kept ? "kept" : "dropped") + "</td>"
        + "<td>" + a.auc_delta_fold0.toFixed(4) + " / " + a.auc_delta_fold1.toFixed(4) + "</td>"
        + "<td>" + a.rmse_delta_fold0.toFixed(4) + " / " + a.rmse_delta_fold1.toFixed(4) + "</td></tr>";
    }).join("");
    $("model-validation").innerHTML =
      '<table class="kv"><tbody>'
      + "<tr><th>Odds AUC, fold 0 / fold 1</th><td>" + val.odds_auc_fold0.toFixed(4) + " / " + val.odds_auc_fold1.toFixed(4) + "</td></tr>"
      + "<tr><th>Size-curve blind miss vs starter, fold 0 / fold 1</th><td>" + val.size_rmse_ratio_fold0.toFixed(4) + " / " + val.size_rmse_ratio_fold1.toFixed(4) + " (log-RMSE ours " + val.size_rmse_ours_fold0.toFixed(3) + " / " + val.size_rmse_ours_fold1.toFixed(3) + " vs flat " + val.size_rmse_flat_fold0.toFixed(3) + " / " + val.size_rmse_flat_fold1.toFixed(3) + ")</td></tr>"
      + "<tr><th>Dropped terms</th><td>" + (val.dropped_terms.length ? esc(val.dropped_terms.join(", ")) : "none — every term improved held-out AUC or RMSE in both folds") + "</td></tr>"
      + "</tbody></table>"
      + '<h2 style="margin-top:18px">Ablations (full model minus one term; ΔAUC &gt; 0 or ΔRMSE &lt; 0 means the term helps)</h2>'
      + '<table class="kv"><thead><tr><th>Term</th><th>Kept?</th><th>ΔAUC fold 0 / 1</th><th>ΔRMSE fold 0 / 1</th></tr></thead><tbody>' + ablRows + "</tbody></table>"
      + '<p class="note">A term stays only if it improves held-out AUC or reduces held-out RMSE in both folds. AUC here ranks protocols by implied value against “has token”; RMSE is the value model’s held-out log error on live peers.</p>';
    // (a) Token-odds logistic coefficients: intercept + 5 standardized features.
    var oddsHtml = "";
    if (m.odds_means && m.odds_stds && m.odds_features) {
      var featNames = m.odds_features;
      var best = 0, bestAbs = -1;
      for (var fi = 1; fi < m.odds_coef.length; fi++) {
        var ab = Math.abs(m.odds_coef[fi]);
        if (ab > bestAbs) { bestAbs = ab; best = fi; }
      }
      var oddsRows = '<tr><td>(intercept)</td><td>' + m.odds_coef[0].toFixed(4) + "</td><td>—</td><td>—</td></tr>"
        + featNames.map(function (f, i) {
          return "<tr><td>" + esc(f) + "</td><td>" + m.odds_coef[i + 1].toFixed(4) + "</td><td>" + m.odds_means[i].toFixed(4) + "</td><td>" + m.odds_stds[i].toFixed(4) + "</td></tr>";
        }).join("");
      oddsHtml = '<h2 style="margin-top:18px">Token-odds logistic regression (features standardized)</h2>'
        + '<table class="kv"><thead><tr><th>Feature</th><th>Coef (std.)</th><th>Mean</th><th>Std</th></tr></thead><tbody>' + oddsRows + "</tbody></table>"
        + '<p class="note">odds = logistic(intercept + Σ coef × (feature − mean) / std). The largest coefficient is ' + esc(featNames[best - 1]) + " (" + m.odds_coef[best].toFixed(3) + "): a protocol whose category rarely has a token gets low odds even at huge TVL.</p>";
    }
    // (b) Per-category table: n, live count, raw + shrunk live share, size-curve calibration.
    var catHtml = "";
    var cats = R.model.categories || [];
    if (cats.length) {
      var catRows = cats.map(function (c) {
        return "<tr><td>" + esc(c.category) + "</td><td>" + c.n + "</td><td>" + c.live + "</td>"
          + "<td>" + (c.raw_live_share * 100).toFixed(1) + "%</td>"
          + "<td>" + (c.shrunk_live_share * 100).toFixed(1) + "%</td>"
          + "<td>" + (c.size_calibration == null ? "—" : c.size_calibration.toFixed(4)) + "</td></tr>";
      }).join("");
      var big = cats.filter(function (c) { return c.n >= 20; });
      var low = null;
      big.forEach(function (c) { if (!low || c.shrunk_live_share < low.shrunk_live_share) low = c; });
      var lowNote = "";
      if (low) {
        var inLow = R.rows.filter(function (r) { return r.category === low.category; }).slice(0, 3).map(function (r) { return r.name; });
        lowNote = '<p class="note">Lowest live share among categories with n ≥ 20: <b>' + esc(low.category) + "</b> — " + low.live + " of " + low.n + " live (" + (low.raw_live_share * 100).toFixed(1) + "% raw, " + (low.shrunk_live_share * 100).toFixed(1) + "% shrunk). That shrunk share is the category-live-share feature in the odds model above, so its pre-token protocols" + (inLow.length ? " (" + esc(inLow.join(", ")) + ")" : "") + " get low token odds and rank below smaller protocols in higher-share categories. The ranking follows the data, not TVL.</p>";
      }
      catHtml = '<h2 style="margin-top:18px">Per-category live share and size-curve calibration</h2>'
        + '<div class="cat-wrap"><table class="kv"><thead><tr><th>Category</th><th>n</th><th>Live</th><th>Raw live share</th><th>Shrunk live share</th><th>Size calibration (log-residual)</th></tr></thead><tbody>' + catRows + "</tbody></table></div>"
        + '<p class="note">Shrunk share pulls the raw share toward the global live share (' + (R.model.global_live_share * 100).toFixed(1) + '%) by n/(n+10); small categories are mostly prior. Size calibration is the shrunk median log-residual of the category’s live peers against the size curve (clamped ±1; 0 when fewer than 3 live peers, — when no live peer calibrates it); exp(calibration) is the category multiplier on implied value.</p>'
        + lowNote;
    }
    $("model-validation").innerHTML += oddsHtml + catHtml;
    renderScatter();
  }

  function renderScatter() {
    var pts = R.scatter || [];
    var a = R.model.size_a_full, b = R.model.size_b_full;
    var W = 640, H = 420, padL = 52, padR = 16, padT = 14, padB = 38;
    var xs = pts.map(function (p) { return p[0]; });
    var ys = pts.map(function (p) { return p[1]; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    x0 -= 0.3; x1 += 0.3; y0 -= 0.3; y1 += 0.3;
    function X(x) { return padL + ((x - x0) / (x1 - x0)) * (W - padL - padR); }
    function Y(y) { return H - padB - ((y - y0) / (y1 - y0)) * (H - padT - padB); }
    var dots = pts.map(function (p) {
      return '<circle cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="3" fill="#60a5fa" opacity="0.65"/>';
    }).join("");
    var line = "";
    for (var i = 0; i <= 40; i++) {
      var x = x0 + ((x1 - x0) * i) / 40;
      line += (i === 0 ? "M" : "L") + X(x).toFixed(1) + " " + Y(a + b * x).toFixed(1);
    }
    var ticks = "";
    for (var gx = Math.ceil(x0); gx <= x1; gx++) {
      ticks += '<line x1="' + X(gx) + '" y1="' + (H - padB) + '" x2="' + X(gx) + '" y2="' + (H - padB + 5) + '" stroke="#8b96a5"/><text x="' + X(gx) + '" y="' + (H - padB + 18) + '" fill="#8b96a5" font-size="10" text-anchor="middle">' + gx + "</text>";
    }
    for (var gy = Math.ceil(y0); gy <= y1; gy++) {
      ticks += '<line x1="' + (padL - 5) + '" y1="' + Y(gy) + '" x2="' + padL + '" y2="' + Y(gy) + '" stroke="#8b96a5"/><text x="' + (padL - 9) + '" y="' + (Y(gy) + 3) + '" fill="#8b96a5" font-size="10" text-anchor="end">' + gy + "</text>";
    }
    $("scatter-wrap").innerHTML =
      '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Scatter of live peers: log TVL vs log market cap with the fitted size curve">'
      + '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" stroke="#232a35"/>'
      + '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (H - padB) + '" stroke="#232a35"/>'
      + ticks + dots
      + '<path d="' + line + '" fill="none" stroke="#f5a623" stroke-width="2"/>'
      + '<text x="' + (W / 2) + '" y="' + (H - 6) + '" fill="#8b96a5" font-size="11" text-anchor="middle">log TVL</text>'
      + '<text x="12" y="' + (H / 2) + '" fill="#8b96a5" font-size="11" text-anchor="middle" transform="rotate(-90 12 ' + (H / 2) + ')">log market cap</text>'
      + "</svg>";
  }

  // ---------- detail panel ----------
  var detailEl = $("detail");
  function recompute(r) {
    var v = Math.max(1, Math.round(r.size_value * r.cat_mult * r.growth_multiplier * r.maturity_multiplier * Math.max(r.odds, 0.05)));
    return v;
  }

  // Gas-tier sensitivity (display only — board.json is untouched).
  // Gas base = the non-capital part of the farm cost: 8 + 2*(hold/7) + 3.
  // Tiers multiply that base by 0.5 / 1 / 2. At Mid the row's own stored
  // farm_cost_usd / breakeven_pct are used, so the display matches
  // board.json exactly; Low/High recompute from capital + scaled gas base.
  var gasTier = "mid";
  var GAS_MULT = { low: 0.5, mid: 1, high: 2 };
  var currentDetail = null;
  function fmtMoney(n) {
    var r = Math.round(n * 100) / 100;
    return Number.isInteger(r) ? String(r) : String(r);
  }
  // Gas figures are small money amounts: always show cents when not whole
  // ("$1.50", not "$1.5"). The all-in figure in step 6 keeps fmtMoney so it
  // matches board.json's formatMoney text exactly at Mid.
  function fmtGas(n) {
    var r = Math.round(n * 100) / 100;
    return "$" + (Number.isInteger(r) ? String(r) : r.toFixed(2));
  }
  function gasEcon(r) {
    var cap = r.farm_econ ? r.farm_econ.capital : farmCapital(r.tvl_usd);
    var hold = r.farm_econ ? r.farm_econ.hold_days : r.hold_days;
    var base = 8 + 2 * (hold / 7) + 3;
    if (gasTier === "mid") {
      return { capital: cap, gasBase: base, allIn: r.farm_cost_usd, breakeven: r.breakeven_pct };
    }
    var allIn = cap + base * GAS_MULT[gasTier];
    var be = Math.round((100 * allIn) / r.implied_value_usd * 10000) / 10000;
    return { capital: cap, gasBase: base, allIn: allIn, breakeven: be };
  }
  function rescaleStep(s, econ) {
    var mult = GAS_MULT[gasTier];
    var out = s;
    out = out.replace("under $3 of gas", "under " + fmtGas(3 * mult) + " of gas");
    out = out.replace(/about \$([48]) of gas/, function (m, g) { return "about " + fmtGas(Number(g) * mult) + " of gas"; });
    out = out.replace("$2 of gas a week", fmtGas(2 * mult) + " of gas a week");
    if (out.indexOf("all-in; it pays if farmers receive at least") >= 0) {
      out = out.replace(/costs about \$[\d.]+ all-in; it pays if farmers receive at least [\d.]+% of the implied value/,
        "costs about $" + fmtMoney(econ.allIn) + " all-in; it pays if farmers receive at least " + econ.breakeven + "% of the implied value");
      out = out.replace(/about \$[\d.]+ all-in \(capital plus gas\)/,
        "about $" + fmtMoney(econ.allIn) + " all-in (capital plus gas)");
    }
    return out;
  }
  function farmSectionHtml(r) {
    var econ = gasEcon(r);
    var farmHtml = (r.farm_steps || []).map(function (s) {
      var t = rescaleStep(s, econ);
      var idx = t.indexOf(" Cost: ");
      var action = idx >= 0 ? t.slice(0, idx) : t;
      var ct = idx >= 0 ? t.slice(idx + 1) : "";
      return "<li><strong>" + esc(action) + "</strong><span class=\"ct\">" + esc(ct) + "</span></li>";
    }).join("");
    var ev2 = Math.round(0.02 * r.implied_value_usd);
    var net2 = ev2 - econ.allIn;
    var hours = r.hold_days * 24 + 1;
    var netHr = net2 / hours;
    var verdict = net2 >= 0
      ? "At the 2% farmer-share assumption this farm nets " + fmtMoney2(net2) + " — it pays."
      : "At the 2% farmer-share assumption this farm nets " + fmtMoney2(net2) + " — it does not pay at 2%.";
    var tierBtns = ["low", "mid", "high"].map(function (t) {
      var label = t === "low" ? "Low ×0.5" : t === "mid" ? "Mid ×1" : "High ×2";
      return '<button type="button" class="toggle" data-gas="' + t + '" aria-pressed="' + (gasTier === t ? "true" : "false") + '">' + label + "</button>";
    }).join("");
    return "<h3>Farm plan</h3>"
      + '<div class="gas-toggle" role="group" aria-label="Gas price sensitivity"><span>Gas sensitivity:</span>' + tierBtns + "</div>"
      + '<p class="note">Gas prices move — this rescales only the gas part of the farm cost (capital unchanged). Mid (×1) matches board.json exactly; Low and High show the same plan at half / double gas.</p>'
      + '<ol class="farm">' + farmHtml + "</ol>"
      + "<h3>Farm economics</h3><div class=\"econ\">"
      + "<div><span>Capital in the position</span><span>" + fmtMoney2(econ.capital) + "</span></div>"
      + "<div><span>Total all-in cost</span><span>" + fmtMoney2(econ.allIn) + "</span></div>"
      + "<div><span>Breakeven airdrop share</span><span>" + econ.breakeven + "% of implied value</span></div>"
      + "<div><span>Expected value at 2% farmer share*</span><span>" + fmtMoney2(ev2) + "</span></div>"
      + "<div><span>Net at 2% farmer share*</span><span>" + fmtMoney2(net2) + "</span></div>"
      + "<div><span>Net per hour at 2%*</span><span>" + (netHr >= 0 ? "+" : "−") + "$" + Math.abs(netHr).toFixed(2) + "/h</span></div>"
      + '<div><span class="verdict">' + esc(verdict) + "</span><span></span></div>"
      + "</div>"
      + '<p class="risk">* 2% farmer share is an assumption, not a promise. No token is guaranteed: this protocol records no token, and a farm can lose money to smart-contract risk, price moves or a snapshot that never pays. Never pay anyone to claim.</p>';
  }
  function renderFarmSection(r) {
    var el = $("farm-section");
    if (el) el.innerHTML = farmSectionHtml(r);
  }
  function openDetail(slug) {
    var r = null;
    R.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) { closeDetail(); return; }
    state.slug = slug;
    $("detail-rank").textContent = "Rank " + r.rank + " of " + R.board_size;
    $("detail-name").textContent = r.name;
    $("detail-sub").textContent = (r.category || "Uncategorized") + " · " + (r.chains || []).join(", ")
      + " · TVL " + fmtUsd(r.tvl_usd) + " · 7d " + fmtPct(r.change_7d) + " · age " + fmtAge(r.age_days);
    var oddsShown = Math.max(r.odds, 0.05);
    var oddsNote = r.odds < 0.05 ? " (odds " + r.odds.toFixed(3) + " floored at 0.05)" : "";
    var again = recompute(r);
    var ok = again === r.implied_value_usd;
    currentDetail = r;
    $("detail-body").innerHTML =
      "<h3>Implied-value decomposition</h3>"
      + '<table class="decomp"><tbody>'
      + "<tr><td>TVL</td><td>" + fmtUsd(r.tvl_usd) + "</td></tr>"
      + "<tr><td>Size-curve value · exp(" + R.model.size_a.toFixed(2) + " + " + R.model.size_b.toFixed(2) + " · ln TVL)</td><td>" + fmtUsd(r.size_value) + "</td></tr>"
      + "<tr><td>Category adjustment · " + esc(r.category || "—") + "</td><td>" + fmtMult(r.cat_mult) + "</td></tr>"
      + "<tr><td>Growth tilt · 7d " + fmtPct(r.change_7d) + "</td><td>" + fmtMult(r.growth_multiplier) + "</td></tr>"
      + "<tr><td>Maturity · age " + fmtAge(r.age_days) + "</td><td>" + fmtMult(r.maturity_multiplier) + "</td></tr>"
      + "<tr><td>Token odds" + oddsNote + "</td><td>" + fmtMult(oddsShown) + "</td></tr>"
      + '<tr class="total"><td>Implied value</td><td>' + fmtUsd(r.implied_value_usd) + "</td></tr>"
      + "</tbody></table>"
      + '<p class="check ' + (ok ? "ok" : "bad") + '">Model check: the page recomputes this row as ' + fmtUsd(again)
      + (ok ? " — the same number board.json carries." : " — which does NOT match board.json (" + fmtUsd(r.implied_value_usd) + ").") + "</p>"
      + '<div id="farm-section">' + farmSectionHtml(r) + "</div>";
    detailEl.hidden = false;
    renderBoard();
  }
  function closeDetail() {
    if (!state.slug && detailEl.hidden) return;
    state.slug = "";
    currentDetail = null;
    detailEl.hidden = true;
    renderBoard();
  }

  // ---------- tabs ----------
  function showTab(tab) {
    state.tab = tab;
    ["board", "live", "ledger", "model"].forEach(function (t) {
      $("tab-" + t).hidden = t !== tab;
    });
    document.querySelectorAll(".tab").forEach(function (b) {
      var on = b.getAttribute("data-tab") === tab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (tab === "live") renderLive();
    if (tab === "ledger") renderLedger();
    if (tab === "model") renderModel();
  }

  // ---------- events ----------
  var deb = null;
  qEl.addEventListener("input", function () {
    clearTimeout(deb);
    deb = setTimeout(function () { state.q = qEl.value; renderBoard(); renderLedger(); writeHash(); }, 120);
  });
  catEl.addEventListener("change", function () { state.category = catEl.value; renderBoard(); renderLedger(); writeHash(); });
  chainEl.addEventListener("change", function () { state.chain = chainEl.value; renderBoard(); renderLedger(); writeHash(); });
  bandEl.addEventListener("change", function () { state.band = bandEl.value; renderBoard(); renderLedger(); writeHash(); });
  wlEl.addEventListener("click", function () {
    state.watchlist = !state.watchlist;
    wlEl.setAttribute("aria-pressed", state.watchlist ? "true" : "false");
    renderBoard(); writeHash();
  });
  document.querySelectorAll("#board-table thead th").forEach(function (th) {
    th.addEventListener("click", function () {
      var k = th.getAttribute("data-sort");
      if (state.sort === k) state.dir = -state.dir;
      else { state.sort = k; state.dir = (k === "name" || k === "rank") ? 1 : -1; }
      renderBoard();
    });
  });
  document.querySelectorAll(".tab").forEach(function (b) {
    b.addEventListener("click", function () { showTab(b.getAttribute("data-tab")); writeHash(); });
  });
  $("board-body").addEventListener("click", function (e) {
    var tr = e.target.closest ? e.target.closest("tr[data-slug]") : null;
    if (!tr) return;
    openDetail(tr.getAttribute("data-slug"));
    writeHash();
  });
  $("detail-close").addEventListener("click", function () { closeDetail(); writeHash(); });
  detailEl.addEventListener("click", function (e) {
    var b = e.target.closest ? e.target.closest("[data-gas]") : null;
    if (!b || !currentDetail) return;
    gasTier = b.getAttribute("data-gas");
    renderFarmSection(currentDetail);
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !detailEl.hidden) { closeDetail(); writeHash(); }
  });
  window.addEventListener("hashchange", function () {
    var prevSlug = state.slug;
    readHash();
    syncControls();
    showTab(state.tab);
    renderBoard(); renderLedger();
    if (state.slug && state.slug !== prevSlug) openDetail(state.slug);
    else if (!state.slug) closeDetail();
  });

  function syncControls() {
    qEl.value = state.q;
    catEl.value = state.category;
    chainEl.value = state.chain;
    bandEl.value = state.band;
    wlEl.setAttribute("aria-pressed", state.watchlist ? "true" : "false");
  }

  // ---------- init ----------
  readHash();
  syncControls();
  showTab(state.tab);
  renderBoard();
  renderLedger();
  if (state.slug) openDetail(state.slug);
})();
