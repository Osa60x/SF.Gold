const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const GM = require(path.join(__dirname, "..", "assets", "gold-math.js"));

const near = (actual, expected, tolerance = 1e-6) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} ≈ ${expected} (±${tolerance})`
  );
};

test("سعر الجرام للعيارات الثلاثة يُشتق من سعر الأونصة بالدولار", () => {
  const ounce = 3100; // USD
  const usdPerGram = ounce / GM.TROY_OUNCE_GRAMS;
  near(GM.gramSar(ounce, 24), usdPerGram * 3.75 * 0.9999);
  near(GM.gramSar(ounce, 21), usdPerGram * 3.75 * 0.875);
  near(GM.gramSar(ounce, 18), usdPerGram * 3.75 * 0.75);
  assert.equal(GM.gramSar(ounce, 22), null, "العيار غير المدعوم يعيد null");
  assert.equal(GM.gramSar(0, 24), null, "السعر غير الصالح يعيد null");
});

test("تحويل الأونصة إلى ريال يستخدم ربط 3.75", () => {
  near(GM.ounceSar(2000), 7500);
  assert.equal(GM.ounceSar(-5), null);
});

test("الترتيب بين العيارات ثابت: 24 > 21 > 18", () => {
  const ounce = 3300;
  const p24 = GM.gramSar(ounce, 24);
  const p21 = GM.gramSar(ounce, 21);
  const p18 = GM.gramSar(ounce, 18);
  assert.ok(p24 > p21 && p21 > p18);
});

test("validateQuote يرفض القيم الشاذة ويقبل السليمة", () => {
  const stamp = Date.now();
  const good = GM.validateQuote({ price: 3100, sourceUpdatedAt: stamp });
  assert.equal(good.ok, true);
  assert.equal(good.quote.price, 3100);

  assert.equal(GM.validateQuote({ price: 3100 }).ok, false, "بلا وقت مصدر");
  assert.equal(GM.validateQuote({ price: 50, sourceUpdatedAt: stamp }).ok, false, "أقل من الحد");
  assert.equal(GM.validateQuote({ price: 50000, sourceUpdatedAt: stamp }).ok, false, "أعلى من الحد");
  assert.equal(GM.validateQuote({ price: 3100, symbol: "XAG", sourceUpdatedAt: stamp }).ok, false, "رمز غير XAU");

  const previous = { price: 3000, sourceUpdatedAt: stamp - 1000 };
  assert.equal(
    GM.validateQuote({ price: 3100, sourceUpdatedAt: stamp - 2000 }, previous).ok,
    false,
    "قراءة أقدم من السابقة مرفوضة"
  );
  assert.equal(
    GM.validateQuote({ price: 5000, sourceUpdatedAt: stamp }, previous).ok,
    false,
    "قفزة أكبر من 20% مرفوضة"
  );
  assert.equal(
    GM.validateQuote({ price: 3060, sourceUpdatedAt: stamp }, previous).ok,
    true,
    "تغير طبيعي مقبول"
  );
});

test("changeFromSeries يحسب الاتجاه ويحترم حد التغطية", () => {
  const hour = 3600 * 1000;
  const points = [
    { ts: 100 * hour, price: 3000 },
    { ts: 124 * hour, price: 3120 }
  ];
  const full = GM.changeFromSeries(points, 20 * hour);
  assert.equal(full.direction, "up");
  near(full.delta, 120);
  near(full.percent, 4);

  const short = GM.changeFromSeries(
    [
      { ts: 100 * hour, price: 3000 },
      { ts: 102 * hour, price: 3060 }
    ],
    20 * hour
  );
  assert.equal(short, null, "تغطية أقل من الحد لا تُظهر تغيرًا");

  assert.equal(GM.changeFromSeries([{ ts: 1, price: 3000 }], 0), null);
});

test("normalizeHistory ينظّف النقاط ويحسب أعلى وأدنى", () => {
  const history = GM.normalizeHistory({
    range: "24h",
    gap_threshold_ms: 2100000,
    points: [
      { ts: 1000, price: 3000 },
      { ts: 2000, price: 3030 },
      { ts: 2000, price: 9999 }, // مكرر
      { ts: 3000, price: "abc" }, // تالف
      { ts: 4000, price: 2980 }
    ]
  });
  assert.equal(history.count, 3);
  assert.equal(history.high, 3030);
  assert.equal(history.low, 2980);
  assert.equal(history.gapThresholdMs, 2100000);
});

test("splitSegments يقسم عند الفجوات الكبيرة", () => {
  const minute = 60 * 1000;
  const points = [
    { ts: 0, price: 3000 },
    { ts: 10 * minute, price: 3010 },
    { ts: 100 * minute, price: 3020 },
    { ts: 110 * minute, price: 3030 }
  ];
  const segments = GM.splitSegments(points, 35 * minute);
  assert.equal(segments.length, 2);
  assert.equal(segments[0].length, 2);
  assert.equal(segments[1].length, 2);
});

test("pieceValue يجمع الذهب والمصنعية والضريبة", () => {
  const result = GM.pieceValue({ grams: 10, perGram: 300, makingPerGram: 20, withVat: true });
  assert.equal(result.gold, 3000);
  assert.equal(result.making, 200);
  assert.equal(result.vat, 480); // 15% من 3200
  assert.equal(result.total, 3680);

  const noVat = GM.pieceValue({ grams: 10, perGram: 300, makingPerGram: 0, withVat: false });
  assert.equal(noVat.total, 3000);
  assert.equal(GM.pieceValue({ grams: 10, perGram: 0 }), null);
});

test("zakatValue يحسب النصاب والزكاة 2.5%", () => {
  const z = GM.zakatValue(400);
  assert.equal(z.nisabValue, 34000); // 85 × 400
  assert.equal(z.zakat, 850); // 2.5%
  assert.equal(GM.zakatValue(0), null);
});

test("arabicGrams يصوغ الأعداد صياغة عربية سليمة", () => {
  assert.equal(GM.arabicGrams(1), "جرام واحد");
  assert.equal(GM.arabicGrams(2), "جرامان");
  assert.equal(GM.arabicGrams(5), "5 جرامات");
  assert.equal(GM.arabicGrams(85), "85 جرام");
  assert.equal(GM.arabicGrams(2.5), "2.5 جرام");
});
