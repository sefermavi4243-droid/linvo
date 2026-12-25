// Spaced repetition schedule (light SM-2) and vocabulary storage.
import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const fresh = () => ({ ivl: 0, ease: 2.5, reps: 0, lapses: 0 });

test("new card: hard < good < easy", () => {
  const { YTT_VOCAB: V } = load("vocab.js");
  const hard = V.schedule(fresh(), 2), good = V.schedule(fresh(), 3), easy = V.schedule(fresh(), 4);
  assert.equal(hard.ivl, 0.5);
  assert.equal(good.ivl, 1);
  assert.ok(easy.ivl > good.ivl);
});

test("again resets the card and comes back in 10 minutes", () => {
  const { YTT_VOCAB: V } = load("vocab.js");
  const r = V.schedule({ ivl: 12, ease: 2.5, reps: 4, lapses: 0 }, 1);
  assert.deepEqual([r.ivl, r.reps, r.lapses, r.wait], [0, 0, 1, 10 * 60000]);
  assert.ok(r.ease < 2.5 && r.ease >= 1.3);
});

test("intervals grow with repeated good answers", () => {
  const { YTT_VOCAB: V } = load("vocab.js");
  let card = fresh();
  const seen = [];
  for (let k = 0; k < 5; k++) { card = { ...card, ...V.schedule(card, 3) }; seen.push(card.ivl); }
  assert.deepEqual(seen.slice(0, 2), [1, 3]);
  for (let k = 1; k < seen.length; k++) assert.ok(seen[k] > seen[k - 1], `grows: ${seen}`);
});

test("add de-duplicates by term and target, remove deletes", async () => {
  const { YTT_VOCAB: V } = load("vocab.js");
  const a = await V.add({ term: "Gradient", target: "tr" });
  const b = await V.add({ term: " gradient ", target: "tr" });
  assert.equal(a.id, b.id);
  await V.add({ term: "gradient", target: "de" });
  assert.equal((await V.load()).length, 2);
  await V.remove(a.id);
  assert.equal(await V.has("Gradient", "tr"), false);
});

test("parseExplanation splits term and meaning", () => {
  const { YTT_VOCAB: V } = load("vocab.js");
  // JSON round-trip: objects from the sandbox carry another realm's prototype.
  const r = JSON.parse(JSON.stringify(V.parseExplanation("**Backprop** — geri yayılım\nZincir kuralı ile `türev`.")));
  assert.deepEqual(r, { meaning: "geri yayılım", note: "Zincir kuralı ile türev." });
});
