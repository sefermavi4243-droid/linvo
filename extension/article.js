// Article mode: translate the readable text of any web page (papers, docs, Wikipedia, blogs) in place.
// Started from the popup or Alt+A. Text is split into units: runs of inline content inside a block
// element (a paragraph, heading, list item, table cell, caption). Math, code, citations and images
// become markers ⟦n⟧ and links / emphasis become <gn>…</gn>, so the model only translates prose and
// the translated copy reuses the page's own formula, link and image elements.
(() => {
  "use strict";
  if (window.top !== window || globalThis.__linvoArticle) return;
  globalThis.__linvoArticle = true;

  const { t } = globalThis.YTT_I18N;

  const SKIP = [
    "script", "style", "noscript", "template", "nav", "footer", "aside", "form", "button", "select", "textarea",
    "input", "pre", "code", "math", "svg", "canvas", "video", "audio", "iframe", "[contenteditable=true]",
    "[translate=no]", ".notranslate", "[aria-hidden=true]", "[role=navigation]", "[role=banner]",
    "[role=contentinfo]", "mjx-container", ".MathJax", ".MathJax_Display", ".katex", ".katex-display",
    ".ltx_bibliography", ".ltx_listing", ".references", "#references", ".ref-list", ".bibliography",
    ".reflist", ".mw-references-wrap", ".navbox", ".mw-editsection", ".linvo-unit", ".ytt-root",
  ].join(",");
  // Elements that stay as they are inside a translated sentence.
  const ATOM = new Set(["MATH", "CODE", "KBD", "VAR", "SAMP", "IMG", "SVG", "SUB", "SUP", "BR", "WBR", "MJX-CONTAINER", "PICTURE", "CANVAS", "INPUT", "BUTTON"]);
  // Inline formatting kept around the translated words.
  const WRAP = new Set(["A", "EM", "STRONG", "I", "B", "U", "MARK", "Q", "CITE", "ABBR", "DFN", "S", "DEL", "INS", "SMALL"]);
  // Inline elements flattened into their text.
  const FLAT = new Set(["SPAN", "FONT", "TIME", "BDI", "BDO", "LABEL", "DATA", "NOBR", "TT"]);
  // Spans whose class carries the formatting (arXiv's ltx_font_bold, emphasis spans).
  const STYLED = /\b(?:ltx_font_(?:bold|italic)|ltx_emph|bold|italic|emph)\b/;
  const BLOCK_SEL = "address,article,aside,blockquote,dd,details,dialog,div,dl,dt,fieldset,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,summary,table,tbody,thead,tfoot,tr,td,th,caption,ul";
  const LETTERS = /\p{L}{2}/u;

  // keepTags: links and emphasis survive translation. Only for Claude: small local models renumber
  // and misplace the tags and translate worse with them, so for them those words become plain text.
  const A = { keepTags: false, on: false, units: [], view: "tr", bar: null, done: 0, error: "", settings: null, gen: 0 };
  const PENDING = new Set(["new", "draft", "busy"]);

  const isAtomEl = (n) => ATOM.has(n.tagName) ||
    n.matches("mjx-container, .MathJax, .katex, .ltx_Math, .ltx_equation, .ltx_cite, .reference, .citation, .mwe-math-element, sup, [data-math]") ||
    (n.tagName === "A" && /^\s*[[(]?\s*[\d,;\s–-]+[\])]?\s*$/.test(n.textContent)); // citation link like [12]
  const isInline = (n) => n.nodeType === 3 ||
    (n.nodeType === 1 && (ATOM.has(n.tagName) || WRAP.has(n.tagName) || FLAT.has(n.tagName) || isAtomEl(n)) && !n.querySelector(BLOCK_SEL));

  // ------------------------------------------------------------ collect
  function pickRoot() {
    const textOf = (el) => [...el.querySelectorAll("p")].reduce((n, p) => n + p.textContent.length, 0);
    const total = textOf(document.body) || 1;
    const cands = document.querySelectorAll(
      ".ltx_page_main, article.ltx_document, #mw-content-text, [itemprop=articleBody], .article-body, .c-article-body, #main-content, article, main, [role=main], #content, .content");
    for (const c of cands) if (textOf(c) >= total * 0.5) return c;
    return document.body;
  }

  // Runs of inline nodes directly inside block elements become units.
  function collect(root) {
    const units = [];
    const blocks = [root, ...root.querySelectorAll(BLOCK_SEL)];
    const h1 = document.querySelector("h1"); // the title often sits outside the article body
    if (h1 && !root.contains(h1) && !h1.closest(SKIP)) blocks.unshift(h1);
    for (const b of blocks) {
      if (b !== root && b.closest(SKIP)) continue;
      if (b.closest(".linvo-unit")) continue;
      if (b !== root && !b.getClientRects().length) continue; // hidden (collapsed menus, tabs)
      let run = [];
      const flush = () => {
        if (run.length && LETTERS.test(run.map((n) => n.textContent).join(""))) units.push(wrapRun(run));
        run = [];
      };
      for (const n of [...b.childNodes]) {
        if (n.nodeType === 8) continue;
        if (isInline(n) && !(n.nodeType === 1 && n.matches(SKIP) && !isAtomEl(n))) run.push(n);
        else flush();
      }
      flush();
    }
    return units.filter(Boolean);
  }

  function wrapRun(nodes) {
    const unit = document.createElement("span");
    unit.className = "linvo-unit";
    const orig = document.createElement("span");
    orig.className = "linvo-orig";
    nodes[0].before(unit);
    for (const n of nodes) orig.append(n);
    unit.append(orig);
    const { text, map } = serialize(orig);
    if (!LETTERS.test(text.replace(/⟦\d+⟧|<\/?g\d+>/g, ""))) { unit.replaceWith(...orig.childNodes); return null; }
    return { el: unit, orig, tr: null, text, map, state: "new" };
  }

  // Inline content -> "text ⟦1⟧ <g2>link</g2>" plus the elements each marker stands for.
  function serialize(root) {
    const map = {};
    const loose = []; // links and emphasis sent as plain text (local models): re-attached by their words
    let n = 0;
    const walk = (node) => {
      let s = "";
      for (const c of node.childNodes) {
        if (c.nodeType === 3) s += c.nodeValue;
        else if (c.nodeType !== 1) continue;
        else if (isAtomEl(c) || c.matches(SKIP)) { n++; map[n] = { el: c, atom: true }; s += `⟦${n}⟧`; }
        else if (A.keepTags && (WRAP.has(c.tagName) || STYLED.test(c.className || ""))) {
          const inner = walk(c);
          if (!inner.trim()) continue;
          n++; map[n] = { el: c, atom: false }; s += `<g${n}>${inner}</g${n}>`;
        } else {
          if (WRAP.has(c.tagName) || STYLED.test(c.className || "")) {
            const words = c.textContent.replace(/\s+/g, " ").trim();
            if (words.length >= 2 && !c.querySelector(BLOCK_SEL)) loose.push({ el: c, words });
          }
          s += walk(c);
        }
      }
      return s;
    };
    const text = walk(root).replace(/\s+/g, " ").trim();
    map.loose = loose;
    return { text, map };
  }

  // Wrap the first occurrence of each untagged link / emphasis text in the translation with a copy of
  // the original element. Terms stay in English, so most links (BERT, transformer, ...) are found.
  function relink(frag, loose) {
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const { el, words } of [...loose].sort((a, b) => b.words.length - a.words.length)) {
      const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${esc(words)})(?=$|[^\\p{L}\\p{N}])`, "iu");
      const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement && node.parentElement.closest("a, b, strong, em, i, .linvo-relinked, math, mjx-container, .katex")) continue;
        const m = re.exec(node.nodeValue);
        if (!m) continue;
        const start = m.index + m[1].length;
        const hit = node.splitText(start);
        hit.splitText(m[2].length);
        const w = el.cloneNode(false);
        w.removeAttribute("id");
        w.classList.add("linvo-relinked");
        hit.replaceWith(w);
        w.append(hit);
        break;
      }
    }
    return frag;
  }

  // Model output -> DOM nodes, reusing the page's elements. Falls back to plain text plus the
  // markers when the tags came back broken.
  function build(tr, map) {
    const frag = document.createDocumentFragment();
    const stack = [frag];
    const used = new Set();
    const re = /⟦(\d+)⟧|<g(\d+)>|<\/g(\d+)>/g;
    let last = 0, m, ok = true;
    const text = (s) => { if (s) stack[stack.length - 1].append(s); };
    while ((m = re.exec(tr))) {
      text(tr.slice(last, m.index));
      last = re.lastIndex;
      if (m[1]) {
        const e = map[m[1]];
        if (e && e.atom && !used.has(m[1])) { used.add(m[1]); stack[stack.length - 1].append(e.el.cloneNode(true)); }
      } else if (m[2]) {
        const e = map[m[2]];
        if (!e || e.atom) { ok = false; continue; }
        const w = e.el.cloneNode(false);
        w.removeAttribute("id");
        stack[stack.length - 1].append(w);
        stack.push(w);
      } else if (stack.length > 1) stack.pop();
      else ok = false;
    }
    text(tr.slice(last));
    if (stack.length > 1) ok = false;
    // Markers the model dropped: formulas and citations must not disappear.
    for (const [k, e] of Object.entries(map)) {
      if (k !== "loose" && e.atom && !used.has(k)) { frag.append(" "); frag.append(e.el.cloneNode(true)); }
    }
    if (!ok) {
      const atoms = Object.fromEntries(Object.entries(map).filter(([k, e]) => k !== "loose" && e.atom));
      atoms.loose = [...(map.loose || []), ...Object.entries(map).filter(([k, e]) => k !== "loose" && !e.atom)
        .map(([, e]) => ({ el: e.el, words: e.el.textContent.replace(/\s+/g, " ").trim() }))];
      return build(tr.replace(/<\/?g\d+>/g, ""), atoms);
    }
    return map.loose && map.loose.length ? relink(frag, map.loose) : frag;
  }

  function show(u, tr, draft) {
    if (!tr) return;
    if (!u.tr) {
      u.tr = document.createElement("span");
      u.tr.className = "linvo-tr";
      u.tr.lang = A.settings.target;
      u.el.append(u.tr);
    }
    u.tr.replaceChildren(build(tr, u.map));
    u.tr.classList.toggle("linvo-draft", !!draft);
    u.el.classList.add("linvo-has");
  }

  // ------------------------------------------------------------ backend
  function api(path, body) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ type: "api", path, method: "POST", body }, (r) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : t("noResponse")));
        });
      } catch (_) { reject(new Error(t("reloadPage"))); }
    });
  }

  const parseGlossary = (text) => {
    const g = {};
    for (const line of (text || "").split("\n")) {
      const m = line.match(/^\s*(.+?)\s*(?:=>|=|:)\s*(.+?)\s*$/);
      if (m) g[m[1]] = m[2];
    }
    return g;
  };
  const plain = (s) => s.replace(/<\/?g\d+>/g, "");

  // Units on screen first, then the ones below, then the ones above.
  function nextBatch(maxChars, maxUnits) {
    const vh = innerHeight;
    let start = -1, best = Infinity;
    A.units.forEach((u, i) => {
      if (u.state === "new" || u.state === "draft") {
        const r = u.el.getBoundingClientRect();
        const d = r.bottom < 0 ? 1e6 - r.bottom : r.top > vh ? r.top : 0;
        if (d < best) { best = d; start = i; }
      }
    });
    if (start < 0) return null;
    const batch = [];
    let size = 0;
    for (let i = start; i < A.units.length && batch.length < maxUnits; i++) {
      const u = A.units[i];
      if (u.state !== "new" && u.state !== "draft") continue;
      if (batch.length && size + u.text.length > maxChars) break;
      batch.push(u);
      size += u.text.length;
    }
    return { batch, context: start > 0 ? plain(A.units[start - 1].text).slice(-400) : "" };
  }

  async function draftAll(gen) {
    const order = [...A.units].sort((a, b) => Math.abs(a.el.getBoundingClientRect().top) - Math.abs(b.el.getBoundingClientRect().top));
    // Only the units near the screen: Google rate-limits big drafts (HTTP 429) and the LLM is close behind.
    order.length = Math.min(order.length, 120);
    for (let i = 0; i < order.length && gen === A.gen; i += 60) {
      const part = order.slice(i, i + 60).filter((u) => u.state === "new");
      if (!part.length) continue;
      try {
        const r = await api("/article/draft", { target: A.settings.target, blocks: part.map((u) => plain(u.text)) });
        part.forEach((u, k) => { if (u.state === "new" && r.tr[k]) { show(u, r.tr[k], true); u.state = "draft"; } });
      } catch (_) { return; } // no draft (offline): the LLM translation still comes
    }
  }

  async function worker(gen) {
    const S = A.settings;
    const local = S.articleModel.startsWith("ollama:");
    let fails = 0;
    while (gen === A.gen) {
      const next = nextBatch(local ? 1800 : 6000, local ? 8 : 30);
      if (!next) break;
      const { batch, context } = next;
      batch.forEach((u) => { u.prev = u.state; u.state = "busy"; });
      try {
        const r = await api("/article/translate", {
          url: location.href.split("#")[0], title: document.title, target: S.target, model: S.articleModel,
          term_mode: S.termMode, glossary: parseGlossary(S.glossary), blocks: batch.map((u) => u.text), context,
        });
        batch.forEach((u, k) => {
          if (r.tr[k]) { show(u, r.tr[k], false); u.state = "done"; A.done++; } else u.state = "failed";
        });
        A.error = "";
        fails = 0;
      } catch (e) {
        batch.forEach((u) => { u.state = u.prev; });
        A.error = e.message;
        render();
        if (++fails >= 5 || /anahtar|key|bulunamadı|not found|Desteklenmeyen/i.test(e.message)) break;
        await new Promise((res) => setTimeout(res, 4000));
      }
      render();
    }
  }

  async function run() {
    const gen = ++A.gen;
    render();
    const local = A.settings.articleModel.startsWith("ollama:");
    draftAll(gen);
    await Promise.all(Array.from({ length: local ? 1 : 3 }, () => worker(gen)));
    if (gen === A.gen) A.units.forEach((u) => { if (u.state === "busy") u.state = u.prev; });
    render();
  }

  // ------------------------------------------------------------ toolbar (shadow DOM: page CSS cannot reach it)
  function bar() {
    if (A.bar) return A.bar;
    const host = document.createElement("div");
    host.className = "linvo-bar-host";
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>
      :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; }
      .bar { display: flex; align-items: center; gap: 8px; padding: 8px 8px 8px 12px; border-radius: 12px;
        background: #141416; color: #f4f4f5; font: 13px/1.3 "Segoe UI", Roboto, Arial, sans-serif;
        box-shadow: 0 6px 24px rgba(0,0,0,.35); border: 1px solid #27272a; max-width: min(92vw, 560px); }
      .brand { font-weight: 600; color: #ff3355; }
      .status { color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
      .status.err { color: #ff8a8a; white-space: normal; }
      .seg { display: flex; background: #1c1c1f; border-radius: 8px; padding: 2px; flex: none; }
      button { all: unset; cursor: pointer; padding: 6px 10px; border-radius: 6px; color: #d4d4d8; font-size: 12.5px; }
      button:hover { background: #27272a; }
      button[aria-pressed=true] { background: #f4f4f5; color: #0b0b0c; }
      button:focus-visible { outline: 2px solid #ff3355; outline-offset: 1px; }
      .x { padding: 6px 8px; flex: none; }
      .link { color: #ff8095; text-decoration: underline; padding: 6px 4px; }
    </style>
    <div class="bar" role="toolbar">
      <span class="brand">Linvo</span>
      <span class="status" aria-live="polite"></span>
      <button class="link" hidden></button>
      <div class="seg">
        <button data-v="tr"></button><button data-v="bi"></button><button data-v="orig"></button>
      </div>
      <button class="x"></button>
    </div>`;
    root.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.v)));
    root.querySelector(".x").addEventListener("click", stop);
    document.documentElement.append(host);
    A.bar = { host, root };
    return A.bar;
  }

  function render() {
    if (!A.on) return;
    const { root } = bar();
    const total = A.units.length;
    const pending = A.units.filter((u) => PENDING.has(u.state)).length;
    const st = root.querySelector(".status");
    st.classList.toggle("err", !!A.error);
    st.textContent = A.error ? A.error
      : !total ? t("articleNothing")
      : !pending ? t("articleDone", A.done)
      : t("articleProgress", A.done, total);
    root.querySelector('[data-v="tr"]').textContent = t("articleViewTr");
    root.querySelector('[data-v="bi"]').textContent = t("articleViewBi");
    root.querySelector('[data-v="orig"]').textContent = t("articleViewOrig");
    root.querySelector(".x").textContent = "✕";
    root.querySelector(".x").title = t("articleClose");
    root.querySelector(".x").setAttribute("aria-label", t("articleClose"));
    root.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === A.view)));
    const full = arxivFull();
    const link = root.querySelector(".link");
    link.hidden = !full;
    if (full) { link.textContent = t("articleFullText"); link.onclick = () => { sessionStorage.setItem("linvo-article", "1"); location.href = full; }; }
  }

  function setView(v) {
    A.view = v;
    document.documentElement.dataset.linvoView = v;
    render();
  }

  // arXiv abstract page: the full paper has an HTML version that can be translated.
  function arxivFull() {
    if (!/(^|\.)arxiv\.org$/.test(location.hostname) || !/^\/abs\//.test(location.pathname)) return "";
    const a = document.querySelector('a[href*="arxiv.org/html/"], a[href^="/html/"], a#latexml-download-link');
    return a ? a.href : "";
  }

  // ------------------------------------------------------------ start / stop
  async function start() {
    if (A.on) { setView(A.view === "orig" ? "tr" : "orig"); return; }
    A.settings = await chrome.storage.sync.get({ target: "tr", termMode: "hybrid", glossary: "", articleModel: "ollama:gemma3:4b", uiLang: "auto" });
    globalThis.YTT_I18N.setLang(A.settings.uiLang);
    A.on = true;
    A.error = "";
    A.keepTags = !A.settings.articleModel.startsWith("ollama:");
    if (!A.units.length) A.units = collect(pickRoot());
    A.done = A.units.filter((u) => u.state === "done").length;
    setView("tr");
    if (A.units.length) run();
  }

  function stop() {
    A.gen++; // running workers and drafts finish their current request and stop
    A.units.forEach((u) => { if (u.state === "busy") u.state = u.prev; });
    A.on = false;
    document.documentElement.dataset.linvoView = "orig";
    if (A.bar) { A.bar.host.remove(); A.bar = null; }
  }

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg.type === "article-toggle") { start(); reply({ ok: true }); }
    return false;
  });

  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.code !== "KeyA") return;
    const el = e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    e.preventDefault();
    start();
  }, true);

  // Opened from the toolbar's full-text link or the popup (PDF / arXiv): start right away.
  (async () => {
    let auto = sessionStorage.getItem("linvo-article") === "1";
    sessionStorage.removeItem("linvo-article");
    const { articleAuto } = await chrome.storage.local.get("articleAuto");
    if (articleAuto && location.href.startsWith(articleAuto)) { auto = true; chrome.storage.local.remove("articleAuto"); }
    if (auto) start();
  })();
})();
