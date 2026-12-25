// Vocabulary review page: spaced-repetition flashcards and the word list.
// Every value shown here comes from web pages the user watched, so it is only ever set as text.
const I = globalThis.YTT_I18N;
const V = globalThis.YTT_VOCAB;
const t = I.t;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

let all = [];
let queue = [];
let cur = null;
let flipped = false;

function dueLabel(ms) {
  const d = ms - Date.now();
  if (d <= 0) return t("dueNow");
  if (d < 3600e3) return t("inMin", Math.max(1, Math.round(d / 60e3)));
  if (d < 86400e3) return t("inHours", Math.round(d / 3600e3));
  const days = Math.round(d / 86400e3);
  return days === 1 ? t("inDay") : t("inDays", days);
}

// The sentence with the saved word underlined (built from text nodes, never HTML).
function highlight(node, sentence, term) {
  node.textContent = "";
  const s = sentence || "";
  const i = term ? s.toLowerCase().indexOf(term.toLowerCase()) : -1;
  if (i < 0) { node.textContent = s; return; }
  node.append(s.slice(0, i), el("mark", null, s.slice(i, i + term.length)), s.slice(i + term.length));
}

function waitLabel(item, g) {
  const next = V.schedule(item, g);
  return dueLabel(Date.now() + next.wait);
}

function renderCard() {
  const card = $("card"), actions = $("actions"), done = $("done");
  $("stats").textContent = t("vocabStats", all.length, V.dueList(all).length);
  if (!cur) {
    card.hidden = actions.hidden = true;
    document.querySelector(".hint").hidden = true;
    $("left").textContent = "";
    done.hidden = false;
    done.textContent = "";
    if (!all.length) {
      done.append(el("b", null, t("vocabTitle")), t("nothingYet"));
    } else {
      const next = Math.min(...all.map((x) => x.due));
      done.append(el("b", null, "✓"), t("allDone", dueLabel(next)));
    }
    return;
  }
  card.hidden = actions.hidden = false;
  document.querySelector(".hint").hidden = false;
  done.hidden = true;
  $("left").textContent = t("left", queue.length + 1);
  card.classList.toggle("flipped", flipped);
  $("term").textContent = cur.term;
  highlight($("ctx"), cur.src, cur.term);
  $("meaning").textContent = cur.meaning || "";
  $("note").textContent = cur.note || "";
  $("tr").textContent = cur.tr || "";
  $("title").textContent = cur.title || "";
  const link = $("open");
  link.hidden = !cur.url;
  if (cur.url) link.href = V.linkAt(cur.url, cur.t);

  actions.textContent = "";
  actions.classList.toggle("single", !flipped);
  if (!flipped) {
    const b = el("button", "show", t("showAnswer"));
    b.addEventListener("click", flip);
    actions.append(b);
    return;
  }
  [[1, "again"], [2, "hard"], [3, "good"], [4, "easy"]].forEach(([g, key]) => {
    const b = el("button", "g" + g);
    b.append(el("span", null, t(key)), el("small", null, waitLabel(cur, g)));
    b.addEventListener("click", () => rate(g));
    actions.append(b);
  });
}

function flip() {
  if (!cur || flipped) return;
  flipped = true;
  renderCard();
}

async function rate(g) {
  if (!cur || !flipped) return;
  const updated = await V.grade(cur.id, g);
  const i = all.findIndex((x) => x.id === cur.id);
  if (updated && i >= 0) all[i] = updated;
  if (g === 1 && updated) queue.push(updated); // missed cards come back in this session
  nextCard();
}

function nextCard() {
  cur = queue.shift() || null;
  flipped = false;
  renderCard();
}

function renderList() {
  const box = $("list");
  const q = $("q").value.trim().toLowerCase();
  const rows = all.filter((x) => !q || [x.term, x.meaning, x.src, x.tr].some((v) => (v || "").toLowerCase().includes(q)));
  box.textContent = "";
  if (!rows.length) {
    const e = el("div", "item");
    e.append(el("div", "c", all.length ? "—" : t("nothingYet")));
    box.append(e);
    return;
  }
  for (const x of rows) {
    const row = el("div", "item");
    const w = el("div", "w", x.term);
    if (x.meaning) w.append(el("span", null, x.meaning));
    const r = el("div", "r");
    r.append(el("span", null, dueLabel(x.due)));
    if (x.url) {
      const a = el("a", null, t("openVideo"));
      a.href = V.linkAt(x.url, x.t);
      a.target = "_blank";
      a.rel = "noopener";
      r.append(a);
    }
    const del = el("button", null, t("remove"));
    del.addEventListener("click", async () => {
      await V.remove(x.id);
      all = all.filter((y) => y.id !== x.id);
      queue = queue.filter((y) => y.id !== x.id);
      if (cur && cur.id === x.id) nextCard();
      renderList();
    });
    r.append(del);
    row.append(w, el("div", "c", x.src || ""), r);
    box.append(row);
  }
}

function show(tab) {
  $("tabReview").classList.toggle("sel", tab === "review");
  $("tabList").classList.toggle("sel", tab === "list");
  $("reviewView").hidden = tab !== "review";
  $("listView").hidden = tab !== "list";
  if (tab === "list") renderList();
}

$("tabReview").addEventListener("click", () => show("review"));
$("tabList").addEventListener("click", () => show("list"));
$("q").addEventListener("input", renderList);
$("export").addEventListener("click", () => {
  const blob = new Blob([V.toCsv(all)], { type: "text/csv;charset=utf-8" });
  const a = el("a");
  a.href = URL.createObjectURL(blob);
  a.download = "voxlate-vocabulary.csv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
document.addEventListener("keydown", (e) => {
  if ($("reviewView").hidden || e.target.tagName === "INPUT") return;
  if (e.code === "Space" || e.key === "Enter") { e.preventDefault(); flip(); }
  else if (flipped && /^[1-4]$/.test(e.key)) rate(Number(e.key));
});

chrome.storage.sync.get({ uiLang: "auto" }, async (s) => {
  I.setLang(s.uiLang);
  I.apply();
  document.title = "Voxlate · " + t("vocabTitle");
  all = await V.load();
  queue = V.dueList(all);
  nextCard();
});
