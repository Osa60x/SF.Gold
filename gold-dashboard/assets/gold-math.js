/* سبائك الفخامة — حسابات الذهب (نقيّة، بلا DOM)
   تُستخدم في المتصفح عبر window.GoldMath وفي Node عبر module.exports */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.GoldMath = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var TROY_OUNCE_GRAMS = 31.1034768;
  var USD_TO_SAR = 3.75; // ربط ثابت للريال بالدولار
  var PURITY = { "24": 0.9999, "21": 0.875, "18": 0.75 };
  var ZAKAT_NISAB_GRAMS = 85;
  var ZAKAT_RATE = 0.025;
  var VAT_RATE = 0.15;

  function clamp(n, lo, hi) {
    n = Number(n);
    if (!isFinite(n)) return lo;
    return Math.min(hi, Math.max(lo, n));
  }

  function round2(value) {
    var n = Number(value);
    if (!isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
  }

  /** سعر جرام الذهب بالريال من سعر أونصة بالدولار */
  function gramSar(usdPerOunce, karat) {
    var usd = Number(usdPerOunce);
    var purity = PURITY[String(karat)];
    if (!isFinite(usd) || usd <= 0 || !purity) return null;
    return (usd / TROY_OUNCE_GRAMS) * USD_TO_SAR * purity;
  }

  function ounceSar(usdPerOunce) {
    var usd = Number(usdPerOunce);
    if (!isFinite(usd) || usd <= 0) return null;
    return usd * USD_TO_SAR;
  }

  /** تحقق من صحة قراءة سعر قادمة من المصدر (شكل + حدود + قفزات) */
  function validateQuote(raw, previous) {
    if (!raw || typeof raw !== "object") return { ok: false, reason: "empty" };
    var price = Number(raw.price);
    if (!isFinite(price) || price <= 0) return { ok: false, reason: "price" };
    var symbol = String(raw.symbol || "XAU").toUpperCase();
    if (symbol !== "XAU") return { ok: false, reason: "symbol" };
    if (price < 1000 || price > 10000) return { ok: false, reason: "range" };
    var rawTime = raw.sourceUpdatedAt != null ? raw.sourceUpdatedAt : raw.updatedAt;
    var stamp = Number(rawTime);
    if (!(isFinite(stamp) && stamp > 100000000000)) stamp = Date.parse(String(rawTime || ""));
    if (!isFinite(stamp) || stamp <= 0) return { ok: false, reason: "time" };
    if (previous) {
      if (stamp < previous.sourceUpdatedAt) return { ok: false, reason: "older" };
      if (Math.abs(price - previous.price) / previous.price > 0.2) {
        return { ok: false, reason: "outlier" };
      }
    }
    return {
      ok: true,
      quote: {
        price: price,
        symbol: "XAU",
        currency: "USD",
        source: String(raw.source || "gold-api.com"),
        status: raw.status === "live" ? "live" : "cached",
        sourceUpdatedAt: stamp,
        fetchedAt: Number(raw.fetchedAt) || Date.now()
      }
    };
  }

  /** نسبة التغير بين أول وآخر نقطة مع حد أدنى للتغطية الزمنية */
  function changeFromSeries(points, minCoverageMs) {
    if (!Array.isArray(points) || points.length < 2) return null;
    var first = points[0];
    var last = points[points.length - 1];
    var coverage = last.ts - first.ts;
    if (minCoverageMs && coverage < minCoverageMs) return null;
    if (!first.price || !isFinite(first.price) || !isFinite(last.price)) return null;
    var delta = last.price - first.price;
    return {
      delta: delta,
      percent: (delta / first.price) * 100,
      direction: Math.abs(delta) < 0.005 ? "flat" : delta > 0 ? "up" : "down",
      coverageMs: coverage
    };
  }

  /** ينظّف نقاط السجل ويحولها لشكل موحّد */
  function normalizeHistory(payload) {
    var rows = payload && Array.isArray(payload.points) ? payload.points : [];
    var points = [];
    for (var i = 0; i < rows.length; i++) {
      var ts = Number(rows[i] && rows[i].ts);
      var price = Number(rows[i] && rows[i].price);
      if (!isFinite(ts) || ts <= 0 || !isFinite(price) || price <= 0) continue;
      if (points.length && ts <= points[points.length - 1].ts) continue;
      points.push({ ts: ts, price: price });
    }
    var high = null;
    var low = null;
    for (var j = 0; j < points.length; j++) {
      if (high === null || points[j].price > high) high = points[j].price;
      if (low === null || points[j].price < low) low = points[j].price;
    }
    return {
      range: payload && payload.range ? String(payload.range) : "",
      points: points,
      high: high,
      low: low,
      count: points.length,
      gapThresholdMs: Number(payload && payload.gap_threshold_ms) || 35 * 60 * 1000
    };
  }

  /** يقسّم النقاط إلى مقاطع منفصلة عند الفجوات الكبيرة */
  function splitSegments(points, gapThresholdMs) {
    var segments = [];
    var current = [];
    var threshold = Number(gapThresholdMs) > 0 ? Number(gapThresholdMs) : 35 * 60 * 1000;
    for (var i = 0; i < (points || []).length; i++) {
      var p = points[i];
      if (current.length && p.ts - current[current.length - 1].ts > threshold) {
        segments.push(current);
        current = [];
      }
      current.push(p);
    }
    if (current.length) segments.push(current);
    return segments;
  }

  /** حاسبة القيمة: وزن × سعر الجرام + مصنعية + ضريبة اختيارية */
  function pieceValue(options) {
    var grams = clamp(options.grams, 0, 100000);
    var perGram = Number(options.perGram);
    var makingPerGram = clamp(options.makingPerGram || 0, 0, 100000);
    var withVat = Boolean(options.withVat);
    if (!isFinite(perGram) || perGram <= 0) return null;
    var gold = grams * perGram;
    var making = grams * makingPerGram;
    var subtotal = gold + making;
    var vat = withVat ? subtotal * VAT_RATE : 0;
    return {
      grams: grams,
      gold: round2(gold),
      making: round2(making),
      vat: round2(vat),
      total: round2(subtotal + vat)
    };
  }

  function zakatValue(gramPrice24, grams) {
    var price = Number(gramPrice24);
    if (!isFinite(price) || price <= 0) return null;
    var g = isFinite(Number(grams)) && Number(grams) > 0 ? Number(grams) : ZAKAT_NISAB_GRAMS;
    return {
      nisabValue: round2(g * price),
      zakat: round2(g * price * ZAKAT_RATE)
    };
  }

  /** صياغة عربية سليمة لعدد الجرامات */
  function arabicGrams(n) {
    var value = Math.abs(Number(n));
    if (!isFinite(value)) return "";
    if (value === 0) return "0 جرام";
    if (value === 1) return "جرام واحد";
    if (value === 2) return "جرامان";
    var rounded = Math.round(value);
    if (Math.abs(value - rounded) < 1e-9 && rounded <= 10) return rounded + " جرامات";
    return value.toLocaleString("ar-SA-u-nu-latn", { maximumFractionDigits: 2 }) + " جرام";
  }

  return {
    TROY_OUNCE_GRAMS: TROY_OUNCE_GRAMS,
    USD_TO_SAR: USD_TO_SAR,
    PURITY: PURITY,
    ZAKAT_NISAB_GRAMS: ZAKAT_NISAB_GRAMS,
    ZAKAT_RATE: ZAKAT_RATE,
    VAT_RATE: VAT_RATE,
    round2: round2,
    clamp: clamp,
    gramSar: gramSar,
    ounceSar: ounceSar,
    validateQuote: validateQuote,
    changeFromSeries: changeFromSeries,
    normalizeHistory: normalizeHistory,
    splitSegments: splitSegments,
    pieceValue: pieceValue,
    zakatValue: zakatValue,
    arabicGrams: arabicGrams
  };
});
