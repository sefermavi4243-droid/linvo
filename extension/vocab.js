// Vocabulary notebook with spaced repetition (a light SM-2). Shared by the content script, the popup
// and the review page. Entries live in chrome.storage.local (no sync quota limits).
(() => {
  const KEY = "vocab";
  const DAY = 86400000;
  const MIN = 60000;

  const load = () => new Promise((res) => chrome.storage.local.get({ [KEY]: [] }, (r) => res(r[KEY] || [])));
  const save = (list) => new Promise((res) => chrome.storage.local.set({ [KEY]: list }, res));
  const norm = (s) => (s || "").trim().toLowerCase();

  // "**term** — meaning\nmore text" (the /explain format) -> { meaning, note }
  function parseExplanation(md) {
    const lines = (md || "").split("\n").map((l) => l.trim()).filter(Boolean);
    const first = (lines.shift() || "").replace(/\*\*/g, "");
    const dash = first.search(/\s[—–-]\s/);
    return {
      meaning: dash >= 0 ? first.slice(dash + 3).trim() : first,
      note: lines.join(" ").replace(/\*\*/g, "").replace(/`/g, ""),
    };
  }

  async function add(entry) {
    const list = await load();
    const same = list.find((x) => norm(x.term) === norm(entry.term) && x.target === entry.target);
    if (same) return same;
    const now = Date.now();
    const item = { id: now.toString(36) + Math.random().toString(36).slice(2, 6), added: now, due: now,
      ivl: 0, ease: 2.5, reps: 0, lapses: 0, ...entry };
    list.unshift(item);
    await save(list);
    return item;
  }

  async function has(term, target) {
    return (await load()).some((x) => norm(x.term) === norm(term) && x.target === target);
  }

  async function remove(id) {
    await save((await load()).filter((x) => x.id !== id));
  }

  // Grade 1 again · 2 hard · 3 good · 4 easy. Returns the next interval in days (fractions = minutes).
  function schedule(item, grade) {
    let { ivl, ease, reps, lapses } = item;
    if (grade === 1) {
      return { ivl: 0, ease: Math.max(1.3, ease - 0.2), reps: 0, lapses: lapses + 1, wait: 10 * MIN };
    }
    const good = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(ivl + 1, ivl * ease);
    if (grade === 2) ivl = reps === 0 ? 0.5 : Math.max(1, Math.min(good - 1, ivl * 1.2)), ease = Math.max(1.3, ease - 0.15);
    if (grade === 3) ivl = good;
    if (grade === 4) ivl = reps === 0 ? 4 : Math.max(good + 1, good * 1.3), ease += 0.15;
    ivl = ivl < 1 ? ivl : Math.round(ivl); // whole days, except the half-day step for new "hard" cards
    return { ivl, ease, reps: reps + 1, lapses, wait: ivl * DAY };
  }

  async function grade(id, g) {
    const list = await load();
    const item = list.find((x) => x.id === id);
    if (!item) return null;
    const next = schedule(item, g);
    Object.assign(item, { ivl: next.ivl, ease: next.ease, reps: next.reps, lapses: next.lapses,
      due: Date.now() + next.wait, seen: Date.now() });
    await save(list);
    return item;
  }

  const dueList = (list, now = Date.now()) => list.filter((x) => x.due <= now).sort((a, b) => a.due - b.due);

  // Anki-friendly CSV: Front, Back, Context, Translation, Source.
  function toCsv(list) {
    const q = (s) => `"${String(s || "").replace(/"/g, '""')}"`;
    const rows = [["Front", "Back", "Context", "Translation", "Source"]];
    for (const x of list) rows.push([x.term, [x.meaning, x.note].filter(Boolean).join(" — "), x.src, x.tr, x.url]);
    return "﻿" + rows.map((r) => r.map(q).join(",")).join("\r\n");
  }

  // Link back to the moment the word was heard (YouTube supports &t=).
  function linkAt(url, t) {
    try {
      const u = new URL(url);
      if (/(^|\.)youtube\.com$/.test(u.hostname) && u.searchParams.get("v")) {
        return `https://www.youtube.com/watch?v=${u.searchParams.get("v")}&t=${Math.max(0, Math.floor(t || 0))}s`;
      }
    } catch (_) {}
    return url;
  }

  globalThis.YTT_VOCAB = { load, save, add, has, remove, grade, schedule, dueList, toCsv, linkAt, parseExplanation };
})();
