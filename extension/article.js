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
  const A = { byEl: new WeakMap(), running: false, panel: null, summary: "", keepTags: false, on: false, units: [], view: "tr", bar: null, done: 0, error: "", settings: null, gen: 0 };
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
        if (n.nodeType === 1 && n.classList.contains("linvo-unit")) { flush(); continue; } // already wrapped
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
        A.error = friendly(e.message);
        render();
        if (++fails >= 5 || /anahtar|key|bulunamadı|not found|Desteklenmeyen/i.test(e.message)) break;
        await new Promise((res) => setTimeout(res, 4000));
      }
      render();
    }
  }

  async function run() {
    if (A.running) return;
    A.running = true;
    const gen = ++A.gen;
    render();
    const local = A.settings.articleModel.startsWith("ollama:");
    draftAll(gen);
    await Promise.all(Array.from({ length: local ? 1 : 3 }, () => worker(gen)));
    if (gen === A.gen) A.units.forEach((u) => { if (u.state === "busy") u.state = u.prev; });
    A.running = false;
    render();
  }

  // Errors in words the reader can act on.
  function friendly(msg) {
    const m = /model \\?["']?([\w.:-]+?)\\?["']? not found/i.exec(msg) || (/not found/i.test(msg) && /ollama/i.test(msg) && [0, A.settings.articleModel]);
    if (m) return t("articleNoModel", String(m[1]).replace("ollama:", ""));
    return msg;
  }

  // ------------------------------------------------------------ shared floating UI (shadow DOM)
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .ui { font: 13px/1.4 "Segoe UI", Roboto, Arial, sans-serif; color: #f4f4f5; }
    button { all: unset; cursor: pointer; padding: 6px 10px; border-radius: 6px; color: #d4d4d8; font-size: 12.5px; white-space: nowrap; }
    button:hover { background: #27272a; color: #fff; }
    button[aria-pressed=true] { background: #f4f4f5; color: #0b0b0c; }
    button:focus-visible { outline: 2px solid #ff3355; outline-offset: 1px; }
    button:disabled { opacity: .5; cursor: default; }
    .card { background: #141416; border: 1px solid #27272a; border-radius: 12px; box-shadow: 0 8px 28px rgba(0,0,0,.35); }
    [hidden] { display: none !important; }`;

  function shadowHost(cls, html, style) {
    const host = document.createElement("div");
    host.className = cls;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${CSS}${style}</style>${html}`;
    document.documentElement.append(host);
    return { host, root };
  }

  // ------------------------------------------------------------ toolbar and panel
  function bar() {
    if (A.bar) return A.bar;
    A.bar = shadowHost("linvo-bar-host", `
      <div class="ui wrap">
        <div class="panel card" hidden>
          <div class="ph"><b class="pt"></b><button class="pc" aria-label="close">✕</button></div>
          <div class="pb"></div>
        </div>
        <div class="bar card" role="toolbar">
          <span class="brand">Linvo</span>
          <span class="status" aria-live="polite"></span>
          <button class="link retry" hidden></button>
          <button class="link full" hidden></button>
          <div class="seg"><button data-v="tr"></button><button data-v="bi"></button><button data-v="orig"></button></div>
          <button data-p="summary"></button><button data-p="terms"></button>
          <button class="ico" data-a="export">⤓</button>
          <button class="ico x">✕</button>
        </div>
      </div>`, `
      :host { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; }
      .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
      .bar { display: flex; align-items: center; gap: 6px; padding: 6px 6px 6px 12px; max-width: min(94vw, 760px); flex-wrap: wrap; }
      .brand { font-weight: 600; color: #ff3355; }
      .status { color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; max-width: 260px; }
      .status.err { color: #ff8a8a; white-space: normal; max-width: 360px; }
      .seg { display: flex; background: #1c1c1f; border-radius: 8px; padding: 2px; }
      .ico { padding: 6px 8px; }
      .link { color: #ff8095; text-decoration: underline; padding: 6px 4px; }
      .panel { width: min(92vw, 440px); max-height: min(64vh, 560px); display: flex; flex-direction: column; }
      .ph { display: flex; align-items: center; justify-content: space-between; padding: 10px 8px 6px 16px; border-bottom: 1px solid #27272a; }
      .pb { padding: 12px 16px 16px; overflow-y: auto; line-height: 1.6; font-size: 13.5px; color: #e4e4e7; }
      .pb p { margin: 0 0 .6em; } .pb ul { margin: 0 0 .8em; padding-left: 1.2em; } .pb li { margin: .2em 0; }
      .pb b { color: #fff; } .muted { color: #a1a1aa; }
      .term { display: flex; gap: 10px; padding: 7px 0; border-bottom: 1px solid #1f1f23; cursor: pointer; }
      .term:hover .en { color: #ff8095; } .en { font-weight: 600; color: #fff; flex: none; max-width: 48%; } .trm { color: #d4d4d8; }`);
    const { root } = A.bar;
    root.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => setView(b.dataset.v)));
    root.querySelectorAll("[data-p]").forEach((b) => b.addEventListener("click", () => openPanel(b.dataset.p)));
    root.querySelector(".pc").addEventListener("click", closePanel);
    root.querySelector('[data-a="export"]').addEventListener("click", exportMarkdown);
    root.querySelector(".x").addEventListener("click", stop);
    root.querySelector(".retry").addEventListener("click", () => {
      A.units.forEach((u) => { if (u.state === "failed") u.state = u.tr ? "draft" : "new"; });
      A.error = "";
      run();
    });
    return A.bar;
  }

  function render() {
    if (!A.on) return;
    const { root } = bar();
    const total = A.units.length;
    const pending = A.units.filter((u) => PENDING.has(u.state)).length;
    const failed = A.units.filter((u) => u.state === "failed").length;
    const st = root.querySelector(".status");
    st.classList.toggle("err", !!A.error);
    st.textContent = A.error ? A.error
      : !total ? t("articleNothing")
      : !pending ? t("articleDone", A.done)
      : t("articleProgress", A.done, total);
    const retry = root.querySelector(".retry");
    retry.hidden = !failed || pending > 0;
    retry.textContent = t("articleFailed", failed);
    root.querySelector('[data-v="tr"]').textContent = t("articleViewTr");
    root.querySelector('[data-v="bi"]').textContent = t("articleViewBi");
    root.querySelector('[data-v="orig"]').textContent = t("articleViewOrig");
    root.querySelector('[data-p="summary"]').textContent = t("articleSummary");
    root.querySelector('[data-p="terms"]').textContent = t("articleTerms");
    const ex = root.querySelector('[data-a="export"]');
    ex.title = t("articleExport"); ex.setAttribute("aria-label", t("articleExport"));
    const x = root.querySelector(".x");
    x.title = t("articleClose"); x.setAttribute("aria-label", t("articleClose"));
    root.querySelectorAll("[data-v]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === A.view)));
    root.querySelectorAll("[data-p]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.p === A.panel)));
    const full = arxivFull();
    const link = root.querySelector(".full");
    link.hidden = !full;
    if (full) { link.textContent = t("articleFullText"); link.onclick = () => { sessionStorage.setItem("linvo-article", "1"); location.href = full; }; }
    if (A.panel === "terms") renderTerms();
  }

  function setView(v) {
    A.view = v;
    document.documentElement.dataset.linvoView = v;
    hideTools();
    render();
  }

  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  // The small markdown the models write: **bold**, "- " bullets, paragraphs.
  function md(text) {
    const out = [];
    let list = false;
    for (const raw of text.split("\n")) {
      const line = esc(raw.trim()).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<b>$1</b>");
      const li = /^[-*•]\s+(.*)/.exec(line);
      if (li) { if (!list) { out.push("<ul>"); list = true; } out.push(`<li>${li[1]}</li>`); continue; }
      if (list) { out.push("</ul>"); list = false; }
      if (line) out.push(`<p>${line}</p>`);
    }
    if (list) out.push("</ul>");
    return out.join("");
  }

  function panelBody(title) {
    const { root } = bar();
    const panel = root.querySelector(".panel");
    panel.hidden = false;
    root.querySelector(".pt").textContent = title;
    return root.querySelector(".pb");
  }

  function closePanel() {
    A.panel = null;
    if (A.bar) A.bar.root.querySelector(".panel").hidden = true;
    render();
  }

  async function openPanel(kind) {
    if (A.panel === kind) return closePanel();
    A.panel = kind;
    render();
    if (kind === "terms") return renderTerms();
    const body = panelBody(t("articleSummary"));
    if (A.summary) { body.innerHTML = md(A.summary); return; }
    body.innerHTML = `<p class="muted">${esc(t("articleSummaryBusy"))}</p>`;
    try {
      const text = A.units.map((u) => plain(u.text).replace(/⟦\d+⟧/g, "")).join("\n\n");
      const r = await api("/article/summary", { title: document.title, target: A.settings.target, model: A.settings.articleModel, text });
      A.summary = r.text;
      if (A.panel === "summary") body.innerHTML = md(A.summary);
    } catch (e) {
      if (A.panel === "summary") body.innerHTML = `<p class="muted">${esc(friendly(e.message))}</p>`;
    }
  }

  // Terms the translation glossed: "self-attention (öz-dikkat)" or "öz-dikkat (self-attention)".
  // The English side must appear in the paragraph's original and the other side must not, so
  // citations, model names and invented expansions stay out.
  function collectTerms() {
    const terms = new Map();
    const word = /^[\p{L}][\p{L}\-' ]*[\p{L}]$/u;
    for (const u of A.units) {
      if (!u.tr || u.state !== "done") continue;
      const src = plain(u.text).toLowerCase();
      const has = (x) => new RegExp(`(^|[^\\p{L}])${x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "u").test(src);
      for (const m of u.tr.textContent.matchAll(/((?:[^\s()]+\s){0,2}[^\s()]+)\s\(([^()]{2,50})\)/g)) {
        const before = m[1].replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
        const inside = m[2].trim();
        if (!word.test(before) || !word.test(inside)) continue; // digits, citations, lists
        let en = null, local = null;
        // "öz-dikkat (self-attention)" puts the English inside; "self-attention (öz-dikkat)" before it.
        // Up to three words are captured before: keep only the trailing ones found in the source.
        const parts = before.split(" ");
        while (parts.length > 1 && !has(parts.join(" "))) parts.shift();
        const tail = parts.join(" ");
        if (has(inside) && !has(before)) [en, local] = [inside, before.split(" ").slice(-Math.max(2, inside.split(" ").length)).join(" ")];
        else if (has(tail) && !has(inside)) [en, local] = [tail, inside];
        if (!en || en.length < 3 || /^[A-Z0-9-]+$/.test(en) || en.toLowerCase() === local.toLowerCase()) continue;
        const key = en.toLowerCase();
        if (!terms.has(key)) terms.set(key, { en, local, unit: u });
      }
    }
    return [...terms.values()];
  }

  function renderTerms() {
    const body = panelBody(t("articleTerms"));
    const list = collectTerms();
    if (!list.length) { body.innerHTML = `<p class="muted">${esc(t("articleNoTerms"))}</p>`; return; }
    body.textContent = "";
    for (const x of list.sort((a, b) => a.en.localeCompare(b.en))) {
      const row = document.createElement("div");
      row.className = "term";
      row.innerHTML = `<span class="en">${esc(x.en)}</span><span class="trm">${esc(x.local)}</span>`;
      row.addEventListener("click", () => { x.unit.el.scrollIntoView({ behavior: "smooth", block: "center" }); flash(x.unit.el); });
      body.append(row);
    }
  }

  function flash(el) {
    el.classList.add("linvo-flash");
    setTimeout(() => el.classList.remove("linvo-flash"), 1600);
  }

  // The translated article as Markdown (headings kept), for reading or notes later.
  function exportMarkdown() {
    const lines = [`# ${document.title}`, "", `<${location.href}>`, ""];
    const level = (u) => { const h = u.el.closest("h1,h2,h3,h4,h5,h6"); return h ? Number(h.tagName[1]) : 0; };
    const top = Math.min(7, ...A.units.map(level).filter(Boolean)); // the page's highest heading becomes ##
    for (const u of A.units) {
      const text = (u.tr && u.state !== "failed" ? u.tr.textContent : u.orig.textContent).replace(/\s+/g, " ").trim();
      if (!text) continue;
      const h = level(u);
      lines.push(h ? `${"#".repeat(Math.min(6, h - top + 2))} ${text}` : text, "");
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/markdown" }));
    a.download = (document.title || "article").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) + `.${A.settings.target}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  // ------------------------------------------------------------ paragraph tools: original / better translation
  function tools() {
    if (A.tools) return A.tools;
    A.tools = shadowHost("linvo-tools-host", `
      <div class="ui t card"><button data-a="orig"></button><button data-a="better"></button></div>`, `
      :host { position: fixed; z-index: 2147483645; display: none; }
      .t { display: flex; gap: 2px; padding: 3px; border-radius: 9px; }
      button { padding: 4px 9px; font-size: 12px; }`);
    const { host, root } = A.tools;
    host.addEventListener("mouseenter", () => clearTimeout(A.toolsTimer));
    host.addEventListener("mouseleave", () => hideTools(300));
    root.querySelector('[data-a="orig"]').addEventListener("click", () => {
      const u = A.toolsUnit;
      if (u) u.el.classList.toggle("linvo-peek");
      placeTools(u);
    });
    root.querySelector('[data-a="better"]').addEventListener("click", () => better(A.toolsUnit));
    return A.tools;
  }

  function placeTools(u) {
    const { host, root } = tools();
    if (!u || !A.on) { host.style.display = "none"; return; }
    A.toolsUnit = u;
    const r = u.el.getBoundingClientRect();
    const o = root.querySelector('[data-a="orig"]');
    o.hidden = A.view !== "tr";
    o.textContent = u.el.classList.contains("linvo-peek") ? t("articleHideOrig") : t("articleOrigBtn");
    const b = root.querySelector('[data-a="better"]');
    b.textContent = u.state === "busy" ? t("articleBetterBusy") : t("articleBetter");
    b.disabled = u.state === "busy";
    host.style.display = "block";
    const w = host.getBoundingClientRect().width || 200;
    host.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + "px";
    host.style.top = Math.max(8, r.top - 34) + "px";
  }

  function hideTools(delay = 0) {
    clearTimeout(A.toolsTimer);
    A.toolsTimer = setTimeout(() => { if (A.tools) A.tools.host.style.display = "none"; }, delay);
  }

  document.addEventListener("mouseover", (e) => {
    if (!A.on || A.view === "orig" || !e.target.closest) return;
    const el = e.target.closest(".linvo-unit.linvo-has");
    if (!el) return hideTools(500);
    clearTimeout(A.toolsTimer);
    const u = A.byEl.get(el);
    if (u && (u !== A.toolsUnit || !A.tools || A.tools.host.style.display === "none")) placeTools(u);
  }, true);
  addEventListener("scroll", () => hideTools(), { passive: true, capture: true });

  async function better(u) {
    if (!u || u.state === "busy") return;
    const S = A.settings;
    const prev = u.state;
    u.state = "busy";
    placeTools(u);
    const i = A.units.indexOf(u);
    try {
      const r = await api("/article/translate", {
        url: location.href.split("#")[0], title: document.title, target: S.target, model: S.articleQualityModel,
        term_mode: S.termMode, glossary: parseGlossary(S.glossary), blocks: [u.text],
        context: i > 0 ? plain(A.units[i - 1].text).slice(-400) : "",
      });
      if (!r.tr[0]) throw new Error(t("articleBetterFail"));
      if (prev !== "done") A.done++;
      show(u, r.tr[0], false);
      u.state = "done";
      u.el.classList.add("linvo-better");
      A.error = "";
    } catch (e) {
      u.state = prev;
      A.error = friendly(e.message);
    }
    render();
    if (A.toolsUnit === u) placeTools(u);
  }

  // ------------------------------------------------------------ explain a selected word or phrase
  function explainer() {
    if (A.exp) return A.exp;
    A.exp = shadowHost("linvo-exp-host", `
      <div class="ui"><button class="go card"></button>
        <div class="pop card" hidden><div class="body"></div><div class="row"><button class="save"></button><button class="close">✕</button></div></div>
      </div>`, `
      :host { position: fixed; z-index: 2147483646; display: none; }
      .go { padding: 6px 12px; background: #141416; color: #fff; border-radius: 9px; }
      .pop { width: min(88vw, 360px); padding: 12px 14px 8px; }
      .body { line-height: 1.55; font-size: 13.5px; color: #e4e4e7; max-height: 40vh; overflow-y: auto; }
      .body p { margin: 0 0 .5em; } .body b { color: #fff; } .muted { color: #a1a1aa; }
      .row { display: flex; justify-content: space-between; margin-top: 6px; }`);
    const { root } = A.exp;
    root.querySelector(".go").addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection
    root.querySelector(".go").addEventListener("click", explainSelection);
    root.querySelector(".close").addEventListener("click", hideExplainer);
    return A.exp;
  }

  function hideExplainer() {
    if (!A.exp) return;
    A.exp.host.style.display = "none";
    A.exp.root.querySelector(".pop").hidden = true;
    A.exp.root.querySelector(".go").hidden = false;
  }

  document.addEventListener("mouseup", (e) => {
    if (!A.on || (A.exp && e.composedPath().includes(A.exp.host))) return;
    setTimeout(() => {
      const sel = getSelection();
      const text = sel && sel.toString().replace(/\s+/g, " ").trim();
      const node = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      const unitEl = node && node.closest && node.closest(".linvo-unit");
      if (!text || text.length > 80 || text.split(" ").length > 6 || !unitEl) {
        if (A.exp && A.exp.root.querySelector(".pop").hidden) hideExplainer();
        return;
      }
      const r = sel.getRangeAt(0).getBoundingClientRect();
      const { host, root } = explainer();
      root.querySelector(".pop").hidden = true;
      const go = root.querySelector(".go");
      go.hidden = false;
      go.textContent = t("articleExplain");
      A.expSel = { text, unit: A.byEl.get(unitEl) };
      host.style.display = "block";
      host.style.left = Math.max(8, Math.min(innerWidth - 380, r.left)) + "px";
      host.style.top = Math.min(innerHeight - 60, r.bottom + 8) + "px";
    }, 0);
  });

  async function explainSelection() {
    const { root, host } = explainer();
    const { text, unit } = A.expSel || {};
    if (!text) return;
    root.querySelector(".go").hidden = true;
    const pop = root.querySelector(".pop");
    const body = root.querySelector(".body");
    const save = root.querySelector(".save");
    pop.hidden = false;
    save.hidden = true;
    body.innerHTML = `<p class="muted">${esc(t("articleExplaining"))}</p>`;
    const r0 = host.getBoundingClientRect();
    if (r0.bottom > innerHeight - 8) host.style.top = Math.max(8, innerHeight - r0.height - 8) + "px";
    const context = unit ? plain(unit.text).replace(/⟦\d+⟧/g, "").slice(0, 600) : "";
    try {
      const r = await api("/explain", { term: text, context, title: document.title, model: A.settings.articleModel, target: A.settings.target });
      body.innerHTML = md(r.text);
      const V = globalThis.YTT_VOCAB;
      if (V) {
        save.hidden = false;
        save.disabled = false;
        save.textContent = (await V.has(text, A.settings.target)) ? t("savedWord") : t("saveWord");
        save.onclick = async () => {
          const { meaning, note } = V.parseExplanation(r.text);
          await V.add({ term: text, meaning, note, target: A.settings.target, src: context,
            tr: unit && unit.tr ? unit.tr.textContent.slice(0, 600) : "", t: 0, url: location.href, title: document.title });
          save.textContent = t("savedWord");
          save.disabled = true;
        };
      }
    } catch (e) {
      body.innerHTML = `<p class="muted">${esc(friendly(e.message))}</p>`;
    }
    const r1 = host.getBoundingClientRect();
    if (r1.bottom > innerHeight - 8) host.style.top = Math.max(8, innerHeight - r1.height - 8) + "px";
  }

  // ------------------------------------------------------------ content that appears later (SPA, lazy sections)
  function observe() {
    if (A.observer || !A.root) return;
    A.observer = new MutationObserver((records) => {
      const fresh = records.some((r) => [...r.addedNodes].some((n) =>
        n.nodeType === 1 && !n.closest(".linvo-unit, [class^='linvo-']") && !/\blinvo-/.test(n.className || "") && LETTERS.test(n.textContent || "")));
      if (!fresh || !A.on) return;
      clearTimeout(A.mutTimer);
      A.mutTimer = setTimeout(() => {
        const added = collect(A.root);
        if (!added.length) return;
        added.forEach((u) => A.byEl.set(u.el, u));
        A.units.push(...added);
        A.units.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        run();
      }, 1200);
    });
    A.observer.observe(A.root, { childList: true, subtree: true });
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
    A.settings = await chrome.storage.sync.get({
      target: "tr", termMode: "hybrid", glossary: "", articleModel: "ollama:gemma3:4b",
      articleQualityModel: "ollama:gemma3:12b", uiLang: "auto",
    });
    globalThis.YTT_I18N.setLang(A.settings.uiLang);
    A.on = true;
    A.error = "";
    A.keepTags = !A.settings.articleModel.startsWith("ollama:");
    if (!A.units.length) {
      A.root = pickRoot();
      A.units = collect(A.root);
      A.units.forEach((u) => A.byEl.set(u.el, u));
    }
    A.done = A.units.filter((u) => u.state === "done").length;
    setView("tr");
    observe();
    if (A.units.length) run();
  }

  function stop() {
    A.gen++; // running workers and drafts finish their current request and stop
    A.units.forEach((u) => { if (u.state === "busy") u.state = u.prev; });
    A.on = false;
    A.running = false;
    A.panel = null;
    if (A.observer) { A.observer.disconnect(); A.observer = null; }
    document.documentElement.dataset.linvoView = "orig";
    for (const k of ["bar", "tools", "exp"]) if (A[k]) { A[k].host.remove(); A[k] = null; }
  }

  chrome.runtime.onMessage.addListener((msg, _s, reply) => {
    if (msg.type === "article-toggle") { start(); reply({ ok: true }); }
    return false;
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && A.on) { hideExplainer(); if (A.panel) closePanel(); return; }
    if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.code !== "KeyA") return;
    const el = e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    e.preventDefault();
    start();
  }, true);

  // Opened from the toolbar's full-text link, the popup (PDF / arXiv) or the PDF reader: start right away.
  (async () => {
    let auto = sessionStorage.getItem("linvo-article") === "1";
    sessionStorage.removeItem("linvo-article");
    const { articleAuto } = await chrome.storage.local.get("articleAuto");
    if (articleAuto && location.href.startsWith(articleAuto)) { auto = true; chrome.storage.local.remove("articleAuto"); }
    if (auto) start();
  })();
})();
