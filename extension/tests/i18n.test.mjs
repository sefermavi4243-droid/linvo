// Every UI string the extension uses must exist in both Turkish and English.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { EXT, load } from "./load.mjs";

const { YTT_I18N: I } = load("i18n.js");
const files = readdirSync(EXT).filter((f) => /\.(html|js)$/.test(f));
const keys = new Set();
for (const f of files) {
  const src = readFileSync(EXT + f, "utf8");
  for (const m of src.matchAll(/data-i18n(?:-ph|-label)?="([A-Za-z0-9_]+)"/g)) keys.add(m[1]);
  for (const m of src.matchAll(/\bt\(\s*"([A-Za-z0-9_]+)"/g)) keys.add(m[1]);
}

// Key sets of each language block, read from the source.
const i18nSrc = readFileSync(EXT + "i18n.js", "utf8");
const enAt = i18nSrc.indexOf("\n    en: {");
const keysIn = (text) => new Set([...text.matchAll(/^ {6}([A-Za-z0-9_]+):/gm)].map((m) => m[1]));
const defined = { tr: keysIn(i18nSrc.slice(0, enAt)), en: keysIn(i18nSrc.slice(enAt)) };

for (const lang of ["tr", "en"]) {
  test(`all ${keys.size} used keys are defined (${lang})`, () => {
    assert.deepEqual([...keys].filter((k) => !defined[lang].has(k)), []);
  });
}

test("both languages define the same keys", () => {
  assert.deepEqual([...defined.tr].filter((k) => !defined.en.has(k)), []);
  assert.deepEqual([...defined.en].filter((k) => !defined.tr.has(k)), []);
});

test("Turkish strings do not silently fall back to English", () => {
  const en = {}, tr = {};
  I.setLang("en"); for (const k of keys) en[k] = I.t(k);
  I.setLang("tr"); for (const k of keys) tr[k] = I.t(k);
  // Brand names and short symbols may legitimately match.
  const same = [...keys].filter((k) => en[k] === tr[k] && en[k].length > 12);
  assert.deepEqual(same, []);
});

test("placeholders are filled", () => {
  I.setLang("en");
  assert.match(I.t("elevenCredits", "1,000", "10,000"), /1,000 \/ 10,000/);
});
