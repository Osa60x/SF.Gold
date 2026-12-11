const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const app = fs.readFileSync(path.join(ROOT, "assets", "app.js"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "assets", "styles.css"), "utf8");
const htmlIds = new Set(
  [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1])
);

test("كل معرّف يستدعيه app.js موجود فعلًا في index.html", () => {
  const calls = [...app.matchAll(/\$\("#([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
  const missing = [...new Set(calls)].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, [], `معرّفات مفقودة: ${missing.join(", ")}`);
});

test("كل مسار يفتحه app.js موجود ضمن الصفحة بصيغة CSS صحيحة", () => {
  const sels = [...app.matchAll(/\$\$\("#([A-Za-z0-9_-]+) /g)].map((m) => m[1]);
  const missing = [...new Set(sels)].filter((id) => !htmlIds.has(id));
  assert.deepEqual(missing, []);
});

test("الوحدات المحلية (الأصول) موجودة", () => {
  const files = [...html.matchAll(/(?:src|href)="(assets\/[^"#?]+)"/g)].map((m) => m[1]);
  for (const file of new Set(files)) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `الملف مفقود: ${file}`);
  }
});

test("الصفحة عربية RTL وتحتوي على مناطق الأسعار والحاسبة والزكاة", () => {
  assert.match(html, /<html lang="ar" dir="rtl"/);
  for (const id of ["prices", "chart", "calculator", "zakat", "refresh", "theme-toggle"]) {
    assert.ok(htmlIds.has(id), `قسم مفقود: ${id}`);
  }
  assert.match(html, /حاسبة قيمة الذهب/);
  assert.match(html, /حاسبة الزكاة/);
});

test("أرقام الأسعار معزولة اتجاهيًا ولا تختلط بالنص العربي", () => {
  assert.match(css, /\.num\s*\{[^}]*direction:\s*ltr/);
  assert.match(css, /\.num\s*\{[^}]*unicode-bidi:\s*isolate/);
  assert.match(html, /class="quote__value num"/);
});

test("رمز الريال يُحمّل محليًا عبر symbol مضمّن", () => {
  assert.match(html, /<symbol id="riyal"/);
  assert.match(html, /href="#riyal"/);
  assert.doesNotMatch(html, /saudi-riyal\.svg/);
});

test("الثيم يُطبّق قبل الرسم لمنع الوميض", () => {
  const head = html.slice(0, html.indexOf("</head>"));
  assert.match(head, /localStorage\.getItem\("sabaaek-dashboard-theme"\)/);
  assert.ok(head.indexOf("sabaaek-dashboard-theme") > 0, "سكربت الثيم داخل الرأس قبل الرسم");
  assert.match(css, /html\[data-theme="light"\]/);
});

test("يوجد احترام لتقليل الحركة وحدود لمس مريحة", () => {
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /min-height:\s*4[0-9]px|min-height:\s*3[0-9]px/);
});

test("PWA: manifest وservice worker موجودان ولا يخزنان طلبات الأسعار", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "manifest.webmanifest")));
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(html, /rel="manifest" href="manifest.webmanifest"/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.webmanifest"), "utf8"));
  assert.equal(manifest.dir, "rtl");
  assert.equal(manifest.lang, "ar");
});

test("المصادر تتضمن Worker السجل وتتحقق من القراءة الشاذة قبل العرض", () => {
  assert.match(app, /sabaaek-gold-api\.osa60x\.workers\.dev/);
  assert.match(app, /api\.gold-api\.com\/price\/XAU\/USD/);
  assert.match(app, /validateQuote/);
  assert.match(html, /src="assets\/gold-math\.js"/);
});
