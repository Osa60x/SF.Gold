/* سبائك الفخامة — لوحة أسعار الذهب
   منطق الواجهة: سعر حي + سجل مخطط + حاسبة ذهب وزكاة */
(function () {
  "use strict";

  var GM = window.GoldMath;
  if (!GM) return;

  /* ------------------------------------------------------------------ الإعداد */
  var CONFIG = {
    // Worker المخصص لسجل الأسعار والقراءة الموثوقة (يدعم CORS للنطاق)
    WORKER_API: "https://sabaaek-gold-api.osa60x.workers.dev",
    // مصادر احتياط مباشرة (CORS مفتوح)
    FALLBACKS: ["https://api.gold-api.com/price/XAU/USD"],
    REFRESH_MS: 30 * 1000,
    TIMEOUT_MS: 9000,
    CACHE_KEY: "sabaaek-dashboard-quote-v1",
    CACHE_MAX_AGE_MS: 30 * 60 * 1000,
    THEME_KEY: "sabaaek-dashboard-theme",
    MIN_CHANGE_COVERAGE: 20 * 60 * 60 * 1000,
    RANGE_LABELS: { "24h": "آخر 24 ساعة", "30d": "آخر 30 يومًا", "1y": "آخر سنة" }
  };

  var MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

  var state = {
    quote: null,
    quoteMode: "cached",
    inFlight: false,
    timer: null,
    activeRange: "24h",
    historyId: 0,
    history: null,
    segments: [],
    calcKarat: "21",
    coords: [],
    chartBox: null
  };

  /* ------------------------------------------------------------------ أدوات */
  function $(selector, root) { return (root || document).querySelector(selector); }
  function $$(selector, root) { return Array.prototype.slice.call((root || document).querySelectorAll(selector)); }
  function setText(el, value) { if (el) el.textContent = value; }

  var nfMoney = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var nfInt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

  function money(n) {
    if (!isFinite(n)) return "—";
    return nfMoney.format(n);
  }
  function money0(n) {
    if (!isFinite(n)) return "—";
    return nfInt.format(n);
  }

  function clockTime(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "—";
    var h = d.getHours();
    var m = d.getMinutes();
    var suffix = h < 12 ? "ص" : "م";
    var h12 = h % 12 || 12;
    return h12 + ":" + (m < 10 ? "0" + m : m) + " " + suffix;
  }

  function dayStamp(ts, range) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "—";
    if (range === "24h") return clockTime(ts);
    if (range === "30d") return d.getDate() + " " + MONTHS[d.getMonth()].slice(0, 4);
    return MONTHS[d.getMonth()] + " " + String(d.getFullYear()).slice(2);
  }

  function fullStamp(ts, range) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return "—";
    var date = d.getDate() + " " + MONTHS[d.getMonth()] + " " + d.getFullYear();
    return range === "24h" ? date + " · " + clockTime(ts) : date;
  }

  function clampNumber(value, lo, hi, fallback) {
    var n = Number(value);
    if (!isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function toast(message) {
    var el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("is-visible");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { el.classList.remove("is-visible"); }, 2200);
  }

  /* -------------------------------------------------------------- الثيم */
  function applyTheme(theme, persist) {
    var next = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    var meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", next === "light" ? "#f6f0e1" : "#070c0a");
    var btn = $("#theme-toggle");
    if (btn) btn.setAttribute("aria-label", next === "light" ? "التبديل إلى الوضع الليلي" : "التبديل إلى الوضع النهاري");
    if (persist) {
      try { localStorage.setItem(CONFIG.THEME_KEY, next); } catch (e) {}
    }
  }

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(CONFIG.THEME_KEY); } catch (e) {}
    if (saved !== "light" && saved !== "dark") {
      saved = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    }
    applyTheme(saved, false);
  }

  /* -------------------------------------------------------------- الشبكة */
  function fetchJSON(url) {
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, CONFIG.TIMEOUT_MS) : null;
    var options = { cache: "no-store", headers: { Accept: "application/json" } };
    if (controller) options.signal = controller.signal;
    return fetch(url, options).then(function (res) {
      if (!res.ok) throw new Error("http_" + res.status);
      return res.json();
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function readCache() {
    try {
      var raw = JSON.parse(localStorage.getItem(CONFIG.CACHE_KEY) || "null");
      if (!raw || !raw.quote || !raw.savedAt) return null;
      if (Date.now() - raw.savedAt > CONFIG.CACHE_MAX_AGE_MS) return null;
      return raw;
    } catch (e) { return null; }
  }

  function writeCache(quote) {
    try { localStorage.setItem(CONFIG.CACHE_KEY, JSON.stringify({ quote: quote, savedAt: Date.now() })); } catch (e) {}
  }

  function loadQuote() {
    var sources = [];
    if (CONFIG.WORKER_API) sources.push(CONFIG.WORKER_API.replace(/\/$/, "") + "/quote");
    sources = sources.concat(CONFIG.FALLBACKS);
    var index = 0;
    function tryNext() {
      if (index >= sources.length) return Promise.reject(new Error("all_sources_failed"));
      var url = sources[index++];
      return fetchJSON(url).catch(tryNext);
    }
    return tryNext();
  }

  function setLive(mode, label) {
    var el = $("#live");
    if (!el) return;
    el.dataset.state = mode;
    setText($("#live-text"), label);
  }

  /* -------------------------------------------------------------- العرض */
  function renderQuote(quote, mode) {
    state.quote = quote;
    state.quoteMode = mode;

    var ounceUsd = quote.price;
    var ounceSarValue = GM.ounceSar(ounceUsd);
    var usdEl = $("#ounce-usd");
    if (usdEl) {
      usdEl.innerHTML = '<small>USD</small><span class="num">' + money(ounceUsd) + "</span>";
    }
    setText($("#ounce-sar"), money0(ounceSarValue));

    var karatPrices = {};
    ["24", "21", "18"].forEach(function (k) {
      var price = GM.gramSar(ounceUsd, k);
      karatPrices[k] = price;
      $$('[data-karat-price="' + k + '"]').forEach(function (el) { setText(el, money(price)); });
      $$('[data-seg-price="' + k + '"]').forEach(function (el) { setText(el, money(price)); });
    });
    state.karatPrices = karatPrices;

    setText($("#source-time"), clockTime(quote.sourceUpdatedAt));
    setText($("#fetched-time"), clockTime(quote.fetchedAt || Date.now()));

    if (mode === "live") setLive("live", "سعر حي");
    else if (mode === "cache") setLive("cached", "آخر قراءة محفوظة");
    else setLive("error", "تعذر التحديث");

    renderOunceChange();
    renderCalculator();
    renderZakat();
  }

  function renderOunceChange() {
    var el = $("#ounce-change");
    var rangeEl = $("#ounce-range");
    if (!el) return;
    var series = state.history && state.history.range === "24h" ? state.history : null;
    var change = series ? GM.changeFromSeries(series.points, CONFIG.MIN_CHANGE_COVERAGE) : null;

    if (!change) {
      el.dataset.dir = "flat";
      el.innerHTML = '— <span class="change__ctx">خلال 24 ساعة</span>';
    } else {
      var arrow = change.direction === "up" ? "▲" : change.direction === "down" ? "▼" : "—";
      var sign = change.delta > 0 ? "+" : "";
      el.dataset.dir = change.direction;
      el.innerHTML = arrow + ' <span class="num">' + sign + money(change.delta) + ' $</span> ' +
        '<span class="num">(' + sign + change.percent.toFixed(2) + '%)</span> ' +
        '<span class="change__ctx">خلال 24 ساعة</span>';
    }

    var range = state.history;
    if (range && range.high != null && range.low != null) {
      rangeEl.innerHTML = 'أعلى <span class="num">' + money(range.high) + '</span> · أدنى <span class="num">' + money(range.low) + '</span>';
    } else {
      rangeEl.textContent = "أعلى — · أدنى —";
    }
  }

  /* -------------------------------------------------------------- المخطط */
  function historyUrl(range) {
    if (!CONFIG.WORKER_API) return "";
    return CONFIG.WORKER_API.replace(/\/$/, "") + "/history?range=" + encodeURIComponent(range);
  }

  function setRanges() {
    $$("#chart .ranges button").forEach(function (btn) {
      btn.setAttribute("aria-pressed", String(btn.dataset.range === state.activeRange));
    });
  }

  function loadHistory(range) {
    state.activeRange = range;
    setRanges();
    var url = historyUrl(range);
    var empty = $("#chart-empty");
    if (!url) {
      if (empty) { empty.hidden = false; empty.textContent = "السجل غير متاح من هذا المصدر."; }
      return Promise.resolve();
    }
    var id = ++state.historyId;
    if (empty) { empty.hidden = false; empty.textContent = "جارٍ تحميل نقاط السجل…"; }
    setText($("#chart-source"), "جارٍ تحميل " + (CONFIG.RANGE_LABELS[range] || ""));

    return fetchJSON(url).then(function (payload) {
      if (id !== state.historyId) return;
      var history = GM.normalizeHistory(payload);
      history.range = range;
      state.history = history;
      state.historyLoadedAt = Date.now();
      drawChart(history);
      renderOunceChange();
    }).catch(function () {
      if (id !== state.historyId) return;
      state.history = null;
      drawChart({ range: range, points: [], high: null, low: null, gapThresholdMs: 35 * 60 * 1000 });
      renderOunceChange();
    });
  }

  // إذا كانت البيانات متباعدة أكثر من عتبة الخادم فلا نقطّعها كلها؛
  // نرفع العتبة إلى ضعف المسافة الوسيطة حتى يبقى المسار مقروءًا.
  function effectiveGap(points, serverGap) {
    var threshold = Number(serverGap) > 0 ? Number(serverGap) : 35 * 60 * 1000;
    if (!points || points.length < 4) return threshold;
    var gaps = [];
    for (var i = 1; i < points.length; i++) gaps.push(points[i].ts - points[i - 1].ts);
    gaps.sort(function (a, b) { return a - b; });
    var median = gaps[Math.floor(gaps.length / 2)];
    if (!isFinite(median) || median <= 0) return threshold;
    return Math.max(threshold, median * 2.5);
  }

  function drawChart(history) {
    var svgLines = $("#chart-lines");
    var svgAreas = $("#chart-areas");
    var empty = $("#chart-empty");
    var wrap = $("#chart-wrap");
    var tip = $("#chart-tip");
    if (!svgLines || !svgAreas) return;
    svgLines.innerHTML = "";
    svgAreas.innerHTML = "";
    state.coords = [];
    if (tip) tip.hidden = true;
    var cross = $("#chart-cross");
    var hoverDot = $("#chart-hover-dot");
    if (cross) cross.setAttribute("opacity", "0");
    if (hoverDot) hoverDot.setAttribute("opacity", "0");

    var points = history.points || [];
    var gap = effectiveGap(points, history.gapThresholdMs);
    var segments = GM.splitSegments(points, gap);
    state.segments = segments;

    var count = points.length;
    var changeEl = $("#chart-change");
    var change = GM.changeFromSeries(points, 0);

    if (count < 2) {
      if (empty) {
        empty.hidden = false;
        empty.textContent = history.range === "1y"
          ? "تُبنى ملخصات السنة تلقائيًا مع مرور الأشهر. لن تُعرض بيانات تقديرية."
          : "لا توجد نقاط كافية في هذا النطاق بعد. ستظهر فور تسجيل قراءتين صحيحتين على الأقل.";
      }
      setText($("#chart-high"), "—");
      setText($("#chart-low"), "—");
      setText(changeEl, "—");
      setText($("#axis-start"), "—");
      setText($("#axis-mid"), "—");
      setText($("#axis-end"), "—");
      setText($("#chart-source"), "بانتظار قراءات كافية في " + (CONFIG.RANGE_LABELS[history.range] || "النطاق"));
      setText($("#chart-note"), "السعر بالأونصة دولار أمريكي · بتوقيت الرياض");
      return;
    }

    if (empty) empty.hidden = true;

    // حدود الرسم مع هامش
    var min = history.low;
    var max = history.high;
    if (!(isFinite(min) && isFinite(max))) {
      min = max = points[0].price;
    }
    if (min === max) { min -= 1; max += 1; }
    var pad = (max - min) * 0.14;
    var lo = min - pad;
    var hi = max + pad;
    var t0 = points[0].ts;
    var t1 = points[count - 1].ts;
    if (t1 <= t0) t1 = t0 + 1;

    function x(ts) { return ((ts - t0) / (t1 - t0)) * 100; }
    function y(price) { return ((hi - price) / (hi - lo)) * 100; }

    var W = 100, H = 100;

    // مقطع لكل مجموعة نقاط متصلة
    segments.forEach(function (segment) {
      if (!segment.length) return;
      var path = "";
      for (var i = 0; i < segment.length; i++) {
        var px = x(segment[i].ts);
        var py = y(segment[i].price);
        path += (i === 0 ? "M" : "L") + px.toFixed(3) + " " + py.toFixed(3) + " ";
        state.coords.push({ x: px, y: py, ts: segment[i].ts, price: segment[i].price });
      }
      var line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute("d", path.trim());
      line.setAttribute("class", "chart-line");
      line.setAttribute("vector-effect", "non-scaling-stroke");
      svgLines.appendChild(line);

      // التعبئة فقط لمقطع واحد أو للمقطع الأخير، لتبقى القراءة واضحة
      if (segments.length === 1) {
        var areaPath = path.trim() + " L" + x(segment[segment.length - 1].ts).toFixed(3) + " " + H +
          " L" + x(segment[0].ts).toFixed(3) + " " + H + " Z";
        var area = document.createElementNS("http://www.w3.org/2000/svg", "path");
        area.setAttribute("d", areaPath);
        area.setAttribute("class", "chart-area");
        svgAreas.appendChild(area);
      }
    });

    // جسر الفجوات
    for (var s = 1; s < segments.length; s++) {
      var prev = segments[s - 1][segments[s - 1].length - 1];
      var next = segments[s][0];
      var bridge = document.createElementNS("http://www.w3.org/2000/svg", "path");
      bridge.setAttribute("d", "M" + x(prev.ts).toFixed(3) + " " + y(prev.price).toFixed(3) +
        " L" + x(next.ts).toFixed(3) + " " + y(next.price).toFixed(3));
      bridge.setAttribute("class", "chart-bridge");
      bridge.setAttribute("vector-effect", "non-scaling-stroke");
      svgAreas.appendChild(bridge);
    }

    // نقطة آخر سعر
    var last = points[count - 1];
    var lastDot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    lastDot.setAttribute("cx", x(last.ts).toFixed(3));
    lastDot.setAttribute("cy", y(last.price).toFixed(3));
    lastDot.setAttribute("r", "1.7");
    lastDot.setAttribute("class", "chart-dot");
    svgLines.appendChild(lastDot);

    setText($("#chart-high"), money(max));
    setText($("#chart-low"), money(min));

    if (change) {
      var sign = change.delta > 0 ? "+" : "";
      setText(changeEl, sign + money(change.delta) + " (" + sign + change.percent.toFixed(2) + "%)");
      changeEl.style.color = change.direction === "up" ? "var(--pos)" : change.direction === "down" ? "var(--neg)" : "var(--ink)";
    } else {
      setText(changeEl, "—");
      changeEl.style.color = "";
    }

    var label = CONFIG.RANGE_LABELS[history.range] || "";
    var segmentNote = segments.length > 1 ? " · " + segments.length + " مقاطع بسبب فجوات السجل" : "";
    setText($("#chart-source"), label + " · " + count + " نقطة محفوظة" + segmentNote);
    setText($("#axis-start"), dayStamp(t0, history.range));
    setText($("#axis-end"), dayStamp(t1, history.range));
    setText($("#axis-mid"), dayStamp(t0 + (t1 - t0) / 2, history.range));
    setText($("#chart-note"), "السعر بالأونصة دولار أمريكي · بتوقيت الرياض");
    state.chartBox = { W: W, H: H };
  }

  function pointerToPoint(event) {
    var wrap = $("#chart-wrap");
    if (!wrap || !state.coords.length) return null;
    var rect = wrap.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var px = ((event.clientX - rect.left) / rect.width) * 100;
    var best = null;
    var bestDist = Infinity;
    for (var i = 0; i < state.coords.length; i++) {
      var d = Math.abs(state.coords[i].x - px);
      if (d < bestDist) { bestDist = d; best = state.coords[i]; }
    }
    return best;
  }

  function showTooltip(event) {
    var point = pointerToPoint(event);
    if (!point) return;
    var wrap = $("#chart-wrap");
    var tip = $("#chart-tip");
    var cross = $("#chart-cross");
    var hoverDot = $("#chart-hover-dot");
    var range = (state.history && state.history.range) || state.activeRange;
    var rect = wrap.getBoundingClientRect();
    var left = (point.x / 100) * rect.width;
    var top = (point.y / 100) * rect.height;

    if (tip) {
      tip.hidden = false;
      tip.innerHTML = "<b>$" + money(point.price) + "</b><span>" + fullStamp(point.ts, range) + "</span>";
      tip.style.left = left + "px";
      tip.style.top = Math.max(46, top) + "px";
      var tipRect = tip.getBoundingClientRect ? tip.getBoundingClientRect() : null;
      if (tipRect && tipRect.width) {
        var half = tipRect.width / 2;
        if (left < half + 6) tip.style.transform = "translate(0, calc(-100% - 12px))";
        else if (left > rect.width - half - 6) tip.style.transform = "translate(-100%, calc(-100% - 12px))";
        else tip.style.transform = "translate(-50%, calc(-100% - 12px))";
      }
    }
    if (cross) {
      cross.setAttribute("x1", point.x.toFixed(3));
      cross.setAttribute("x2", point.x.toFixed(3));
      cross.setAttribute("opacity", "0.55");
    }
    if (hoverDot) {
      hoverDot.setAttribute("cx", point.x.toFixed(3));
      hoverDot.setAttribute("cy", point.y.toFixed(3));
      hoverDot.setAttribute("opacity", "1");
    }
  }

  function hideTooltip() {
    var tip = $("#chart-tip");
    var cross = $("#chart-cross");
    var hoverDot = $("#chart-hover-dot");
    if (tip) tip.hidden = true;
    if (cross) cross.setAttribute("opacity", "0");
    if (hoverDot) hoverDot.setAttribute("opacity", "0");
  }

  /* -------------------------------------------------------------- الحاسبة */
  function setCalcKarat(karat) {
    state.calcKarat = String(karat);
    $$("#calc-karat button").forEach(function (btn) {
      btn.setAttribute("aria-pressed", String(btn.dataset.karat === state.calcKarat));
    });
    renderCalculator();
  }

  function renderCalculator() {
    var perGram = state.karatPrices ? state.karatPrices[state.calcKarat] : null;
    var pill = $("#calc-price-pill");
    if (pill) {
      pill.textContent = "عيار " + state.calcKarat + " · " + (perGram ? money(perGram) + " ﷼" : "—");
    }
    var gramsInput = $("#calc-grams");
    var makingInput = $("#calc-making");
    var vatInput = $("#calc-vat");
    var totalEl = $("#calc-total");
    if (!gramsInput || !totalEl) return;

    var grams = clampNumber(gramsInput.value, 0, 100000, 0);
    if (!perGram) {
      totalEl.className = "result__value is-empty";
      totalEl.textContent = "بانتظار السعر";
      setText($("#calc-gold"), "—");
      setText($("#calc-making-total"), "—");
      setText($("#calc-vat-total"), "—");
      return;
    }
    if (!grams) {
      totalEl.className = "result__value is-empty";
      totalEl.textContent = "أدخل الوزن";
      setText($("#calc-gold"), "—");
      setText($("#calc-making-total"), "—");
      setText($("#calc-vat-total"), "—");
      return;
    }

    var result = GM.pieceValue({
      grams: grams,
      perGram: perGram,
      makingPerGram: makingInput ? Number(makingInput.value) || 0 : 0,
      withVat: vatInput ? vatInput.checked : false
    });
    if (!result) return;

    totalEl.className = "result__value";
    totalEl.innerHTML = '<span class="num">' + money(result.total) + '</span>' +
      '<svg class="riyal" viewBox="0 0 1124.14 1256.39" role="img" aria-label="ريال سعودي"><use href="#riyal" /></svg>';
    setText($("#calc-gold"), money(result.gold) + " ﷼");
    setText($("#calc-making-total"), money(result.making) + " ﷼");
    setText($("#calc-vat-total"), money(result.vat) + " ﷼");
    setText($("#calc-context"), GM.arabicGrams(grams) + " · عيار " + state.calcKarat);
    state.lastCalc = result;
  }

  /* -------------------------------------------------------------- الزكاة */
  function renderZakat() {
    var input = $("#zakat-grams");
    var dueEl = $("#zakat-due");
    if (!input || !dueEl) return;
    var gram24 = state.karatPrices ? state.karatPrices["24"] : null;
    if (!gram24) {
      dueEl.className = "result__value is-empty";
      dueEl.textContent = "بانتظار السعر";
      setText($("#zakat-gram24"), "—");
      setText($("#zakat-nisab"), "—");
      setText($("#zakat-value"), "—");
      var verdictWait = $("#zakat-verdict");
      if (verdictWait) { verdictWait.dataset.state = "wait"; verdictWait.textContent = "بانتظار السعر"; }
      return;
    }
    setText($("#zakat-gram24"), money(gram24) + " ﷼");
    var zakat = GM.zakatValue(gram24);
    setText($("#zakat-nisab"), money(zakat.nisabValue) + " ﷼");

    var grams = clampNumber(input.value, 0, 100000, 0);
    var verdict = $("#zakat-verdict");
    if (!grams) {
      dueEl.className = "result__value is-empty";
      dueEl.textContent = "—";
      setText($("#zakat-value"), "—");
      if (verdict) { verdict.dataset.state = "wait"; verdict.textContent = "أدخل الوزن"; }
      return;
    }

    var value = GM.round2(grams * gram24);
    setText($("#zakat-value"), money(value) + " ﷼");

    if (grams < GM.ZAKAT_NISAB_GRAMS) {
      dueEl.className = "result__value is-empty";
      dueEl.textContent = "لا تجب الزكاة";
      if (verdict) {
        verdict.dataset.state = "below";
        verdict.textContent = "دون النصاب بـ " + GM.arabicGrams(Math.round((GM.ZAKAT_NISAB_GRAMS - grams) * 100) / 100);
      }
    } else {
      var due = GM.round2(value * GM.ZAKAT_RATE);
      dueEl.className = "result__value";
      dueEl.innerHTML = '<span class="num">' + money(due) + '</span>' +
        '<svg class="riyal" viewBox="0 0 1124.14 1256.39" role="img" aria-label="ريال سعودي"><use href="#riyal" /></svg>';
      if (verdict) {
        verdict.dataset.state = "due";
        verdict.textContent = "بلغ النصاب · زكاة " + GM.arabicGrams(grams);
      }
    }
  }

  /* -------------------------------------------------------------- التحديث */
  function updateCommon(changed) {
    var btn = $("#refresh");
    if (btn) {
      btn.disabled = true;
      btn.classList.add("is-spinning");
    }
    state.inFlight = true;
    var previous = state.quote;

    return loadQuote().then(function (raw) {
      var result = GM.validateQuote(raw, previous);
      if (!result.ok) throw new Error("invalid_" + result.reason);
      var quote = result.quote;
      writeCache(quote);
      renderQuote(quote, quote.status === "live" ? "live" : "cache");
      if (changed) toast("تم تحديث السعر");
      var staleHistory = !state.historyLoadedAt || Date.now() - state.historyLoadedAt > 5 * 60 * 1000;
      if (changed || staleHistory) {
        return loadHistory(state.activeRange).catch(function () {});
      }
    }).catch(function () {
      var cached = readCache();
      if (cached && !state.quote) {
        renderQuote(cached.quote, "cache");
        setLive("cached", "آخر قراءة محفوظة");
      } else if (state.quote) {
        setLive("error", "تعذر التحديث — آخر سعر معروض");
      } else {
        setLive("error", "تعذر الاتصال");
      }
    }).finally(function () {
      state.inFlight = false;
      var btn = $("#refresh");
      if (btn) {
        btn.disabled = false;
        btn.classList.remove("is-spinning");
      }
    });
  }

  function refresh(manual) {
    if (state.inFlight) return Promise.resolve();
    if (manual) setLive("cached", "جارٍ التحديث");
    return updateCommon(Boolean(manual));
  }

  /* -------------------------------------------------------------- الربط */
  function bind() {
    var themeBtn = $("#theme-toggle");
    if (themeBtn) {
      themeBtn.addEventListener("click", function () {
        applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light", true);
      });
    }

    var refreshBtn = $("#refresh");
    if (refreshBtn) refreshBtn.addEventListener("click", function () { void refresh(true); });

    $$("#chart .ranges button").forEach(function (btn) {
      btn.addEventListener("click", function () {
        if (btn.dataset.range === state.activeRange && state.history) return;
        hideTooltip();
        void loadHistory(btn.dataset.range);
      });
    });

    var wrap = $("#chart-wrap");
    if (wrap) {
      wrap.addEventListener("pointermove", showTooltip);
      wrap.addEventListener("pointerdown", showTooltip);
      wrap.addEventListener("pointerleave", hideTooltip);
      window.addEventListener("scroll", hideTooltip, { passive: true });
      window.addEventListener("resize", function () { if (state.history) drawChart(state.history); });
    }

    $$("#calc-karat button").forEach(function (btn) {
      btn.addEventListener("click", function () { setCalcKarat(btn.dataset.karat); });
    });

    $$("[data-grams]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var target = btn.closest(".field") ? $("input[type=number]", btn.closest(".field")) : null;
        if (!target) return;
        target.value = btn.dataset.grams;
        target.dispatchEvent(new Event("input", { bubbles: true }));
        target.focus({ preventScroll: true });
      });
    });

    ["#calc-grams", "#calc-making", "#calc-vat", "#calc-karat"].forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      el.addEventListener("input", renderCalculator);
      el.addEventListener("change", renderCalculator);
    });

    var zakatInput = $("#zakat-grams");
    if (zakatInput) {
      zakatInput.addEventListener("input", renderZakat);
      zakatInput.addEventListener("change", renderZakat);
    }

    var copyBtn = $("#calc-copy");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        if (!state.lastCalc) { toast("أدخل الوزن أولًا"); return; }
        var text = "قيمة الذهب التقديرية: " + money(state.lastCalc.total) + " ريال" +
          " (عيار " + state.calcKarat + "، " + GM.arabicGrams(state.lastCalc.grams) + ")";
        var done = function () { toast("تم نسخ النتيجة"); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(function () { toast(text); });
        } else {
          toast(text);
        }
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) void refresh(false);
    });
    window.addEventListener("online", function () { void refresh(false); });
  }

  function startTimer() {
    clearInterval(state.timer);
    state.timer = setInterval(function () {
      if (!document.hidden) void refresh(false);
    }, CONFIG.REFRESH_MS);
  }

  function init() {
    initTheme();
    var vat = $("#calc-vat");
    if (vat && vat.hasAttribute("checked")) vat.checked = true;
    bind();
    var cached = readCache();
    if (cached) {
      renderQuote(cached.quote, "cache");
      setLive("cached", "آخر قراءة محفوظة");
    }
    void refresh(false);
    startTimer();
    void loadHistory("24h");
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
