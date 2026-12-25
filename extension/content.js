(() => {
  "use strict";
  if (globalThis.__yttLoaded) return; // guard against double injection
  globalThis.__yttLoaded = true;

  const { t } = globalThis.YTT_I18N;
  const IS_YT = /(^|\.)youtube\.com$/.test(location.hostname);
  const HOST = location.hostname;

  // ------------------------------------------------------------ settings
  const DEFAULTS = {
    model: "ollama:qwen3:8b",
    refine: false, // local LLM rewrite of the draft: measured worse than the draft with qwen3:8b
    target: "tr",
    uiLang: "auto",
    termMode: "hybrid",
    glossary: "",
    voiceEngine: "edge", // edge | clone | elevenlabs
    voice: "tr-TR-AhmetNeural",
    elevenVoice: "",
    elevenModel: "eleven_multilingual_v2",
    cloneRef: "speaker", // speaker | custom (the user's own voice, voice.html)
    ttsRate: 10,
    subMode: "bi", // off | tr | bi  ("tr" = translated only, kept for stored settings)
    dub: false,
    duck: 0.15,
    fontSize: 22,
    position: 10, // % from bottom
    hideYt: true,
    autoStart: false, // YouTube: translate as soon as a video opens (off: start from the player button or Shift+T)
    sites: {}, // hostname -> true: auto-start on that site
  };
  let S = { ...DEFAULTS };

  const parseGlossary = (text) => {
    const g = {};
    for (const line of (text || "").split("\n")) {
      const m = line.match(/^\s*(.+?)\s*(?:=>|=|:)\s*(.+?)\s*$/);
      if (m) g[m[1]] = m[2];
    }
    return g;
  };

  // ------------------------------------------------------------ backend
  function api(path, opts = {}) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ type: "api", path, ...opts }, (r) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : t("noResponse")));
        });
      } catch (e) {
        reject(new Error(t("reloadPage")));
      }
    });
  }

  // ------------------------------------------------------------ state
  const st = {
    id: null, key: null, title: "", version: -1, status: "", message: "",
    sentences: [], terms: [], domain: "", summary: null, errors: [], progress: null,
    current: -1, pollTimer: null, video: null, ui: null, source: "", lang: "",
    triedCues: false, pageTrack: null,
  };

  // ------------------------------------------------------------ helpers
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const svg = (paths, size = 24) => {
    const ns = "http://www.w3.org/2000/svg";
    const s = document.createElementNS(ns, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("width", size);
    s.setAttribute("height", size);
    for (const d of paths) {
      const p = document.createElementNS(ns, "path");
      p.setAttribute("d", d);
      s.append(p);
    }
    return s;
  };
  const ICON_TRANSLATE = [
    "M12.87 15.07l-2.54-2.51.03-.03A17.52 17.52 0 0014.07 6H17V4h-7V2H8v2H1v2h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04z",
    "M18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7l1.62-4.33L19.12 17h-3.24z",
  ];
  const fmtTime = (sec) => {
    sec = Math.max(0, Math.floor(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
  };
  // Minimal, safe markdown: escape first, then bold / inline code / bullets.
  const mdToHtml = (md) => {
    const esc = (md || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const inline = (s) => s.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>");
    let html = "", inList = false;
    for (const raw of esc.split("\n")) {
      const line = raw.trim();
      const li = line.match(/^[-*•]\s+(.*)/);
      if (li) {
        if (!inList) { html += "<ul>"; inList = true; }
        html += "<li>" + inline(li[1]) + "</li>";
      } else {
        if (inList) { html += "</ul>"; inList = false; }
        if (line.startsWith("#")) html += "<h4>" + inline(line.replace(/^#+\s*/, "")) + "</h4>";
        else if (line) html += "<p>" + inline(line) + "</p>";
      }
    }
    return html + (inList ? "</ul>" : "");
  };

  // ------------------------------------------------------------ site adapters
  const ytVid = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null);
  const pageId = () => (IS_YT ? ytVid() : location.href.split("#")[0]);
  const getTitle = () =>
    (IS_YT && document.querySelector("h1.ytd-watch-metadata yt-formatted-string")?.textContent?.trim()) ||
    document.title.replace(/\s*[-|–]\s*YouTube$/, "").trim();

  // Largest visible video on the page (generic sites).
  function pickVideo() {
    let best = null, area = 0;
    for (const v of document.querySelectorAll("video")) {
      const r = v.getBoundingClientRect();
      const a = r.width * r.height;
      if (r.width >= 240 && r.height >= 135 && a > area && getComputedStyle(v).visibility !== "hidden") { best = v; area = a; }
    }
    return best;
  }

  // Captions the page already exposes as text tracks (Coursera, edX, many HTML5 players).
  async function readTextTracks(v) {
    const tracks = [...(v.textTracks || [])].filter((tr) => tr.kind === "subtitles" || tr.kind === "captions");
    let best = null;
    for (const tr of tracks) {
      if (tr.language && tr.language.split("-")[0] === S.target.split("-")[0]) continue; // already target language
      if (tr.mode === "disabled") tr.mode = "hidden";
      for (let k = 0; k < 25 && (!tr.cues || !tr.cues.length); k++) await new Promise((r) => setTimeout(r, 100));
      const n = tr.cues ? tr.cues.length : 0;
      if (n && (!best || n > best.cues.length)) best = tr;
    }
    if (!best) return null;
    const frags = [...best.cues].map((c) => ({
      start: c.startTime, dur: Math.max(0.2, c.endTime - c.startTime),
      text: (c.text || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
    })).filter((f) => f.text);
    const covered = frags.length ? frags[frags.length - 1].start + frags[frags.length - 1].dur : 0;
    return { track: best, fragments: frags, lang: best.language || "", coverage: isFinite(v.duration) && v.duration > 0 ? covered / v.duration : 1 };
  }

  // ------------------------------------------------------------ timing
  function lastStarted(time) {
    const a = st.sentences;
    let lo = 0, hi = a.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid].start <= time) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return idx;
  }
  // Subtitle on screen: from its start until the next one starts (at most 0.8 s after it ends).
  function findSentence(time) {
    const idx = lastStarted(time);
    if (idx < 0) return -1;
    const s = st.sentences[idx], next = st.sentences[idx + 1];
    return time < Math.min(next ? next.start : Infinity, s.end + 0.8) ? idx : -1;
  }
  // Time a sentence may speak for: until the next sentence starts (small pauses are borrowed).
  const slotOf = (i) => {
    const s = st.sentences[i], next = st.sentences[i + 1];
    return Math.max(0.6, Math.min(next ? next.start : s.end + 1.2, s.end + 1.2) - s.start);
  };

  // ------------------------------------------------------------ UI
  // YouTube: elements live inside #movie_player and the button sits in the player's control bar.
  // Other sites: a fixed-position root is laid over the video and follows it every frame.
  function buildUI(container) {
    const floating = !IS_YT;
    const root = floating ? el("div", "ytt-root") : container;
    const overlay = el("div", "ytt-overlay");
    const box = el("div", "ytt-box empty");
    const src = el("div", "ytt-src");
    const tr = el("div", "ytt-tr");
    box.append(src, tr);
    overlay.append(box);
    const toast = el("div", "ytt-toast");
    const pop = el("div", "ytt-pop");
    const menu = el("div", "ytt-menu" + (floating ? " top" : ""));
    root.append(overlay, toast, pop, menu);

    for (const ev of ["click", "dblclick", "mousedown", "mouseup", "pointerdown", "pointerup"]) {
      overlay.addEventListener(ev, (e) => e.stopPropagation());
      menu.addEventListener(ev, (e) => e.stopPropagation());
      pop.addEventListener(ev, (e) => e.stopPropagation());
    }

    // Vertical drag to reposition.
    box.addEventListener("mousedown", (e) => {
      if (e.target.classList.contains("ytt-word")) return;
      const rect = root.getBoundingClientRect();
      box.classList.add("drag");
      const move = (m) => {
        const pct = ((rect.bottom - m.clientY) / rect.height) * 100;
        S.position = Math.max(2, Math.min(85, Math.round(pct)));
        overlay.style.bottom = S.position + "%";
      };
      const up = () => {
        box.classList.remove("drag");
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        chrome.storage.sync.set({ position: S.position });
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });

    src.addEventListener("click", (e) => {
      const w = e.target.closest(".ytt-word");
      if (!w) return;
      const s = st.sentences[st.current];
      explain(w.textContent.replace(/[^\p{L}\p{N}\-+#.']/gu, "").replace(/\.$/, ""), s ? s.src : "", w);
    });

    const btn = el("button", (floating ? "ytt-fab" : "ytp-button") + " ytt-btn");
    btn.append(svg(ICON_TRANSLATE, floating ? 18 : 22), el("span", "ytt-dot"));
    btn.setAttribute("aria-label", t("appName"));
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      e.preventDefault();
      menu.classList.toggle("open");
      if (menu.classList.contains("open")) renderMenu();
    });
    for (const ev of ["mousedown", "pointerdown", "dblclick"]) btn.addEventListener(ev, (e) => e.stopPropagation());
    document.addEventListener("click", () => menu.classList.remove("open"));

    if (floating) {
      root.append(btn);
      document.body.append(root);
      // Show the button while the pointer is over the video, like native player controls.
      let hideTimer;
      document.addEventListener("mousemove", (e) => {
        const r = root.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          root.classList.add("hover");
          clearTimeout(hideTimer);
          hideTimer = setTimeout(() => root.classList.remove("hover"), 2500);
        }
      }, { passive: true });
    } else {
      container.querySelector(".ytp-right-controls")?.prepend(btn);
    }

    st.ui = { root, floating, overlay, box, src, tr, toast, pop, btn, menu, panel: null, panelTab: "transcript" };
    applyStyle();
  }

  // Generic sites: keep the root glued to the video, including inside a fullscreen container.
  function placeRoot() {
    const ui = st.ui, v = st.video;
    if (!ui || !ui.floating || !v) return;
    const fs = document.fullscreenElement;
    const parent = fs && fs !== v && fs.contains(v) ? fs : document.body;
    if (ui.root.parentElement !== parent) parent.append(ui.root);
    const r = v.getBoundingClientRect();
    const st2 = ui.root.style;
    const vis = r.width > 0 && r.height > 0;
    st2.display = vis ? "" : "none";
    st2.left = r.left + "px";
    st2.top = r.top + "px";
    st2.width = r.width + "px";
    st2.height = r.height + "px";
  }

  function applyStyle() {
    if (!st.ui) return;
    const { overlay, src, tr, btn } = st.ui;
    overlay.style.bottom = S.position + "%";
    tr.style.fontSize = S.fontSize + "px";
    src.style.fontSize = Math.round(S.fontSize * 0.7) + "px";
    src.style.display = S.subMode === "bi" ? "" : "none";
    overlay.style.display = S.subMode === "off" ? "none" : "";
    const hide = S.hideYt && S.subMode !== "off" && st.sentences.length > 0;
    document.documentElement.classList.toggle("ytt-hide-yt", IS_YT && hide);
    if (st.pageTrack) { try { st.pageTrack.mode = hide ? "hidden" : "showing"; } catch (_) {} }
    btn.classList.toggle("on", !!st.key && (S.subMode !== "off" || S.dub));
    btn.title = t("btnTitle");
  }

  function renderSubtitle(idx) {
    const { src, tr, box } = st.ui;
    st.current = idx;
    src.textContent = "";
    if (idx < 0) {
      tr.textContent = "";
      box.classList.add("empty");
      return;
    }
    const s = st.sentences[idx];
    box.classList.remove("empty");
    tr.textContent = s.tr.replace(/^⚠\s*/, "");
    for (const word of s.src.split(/(\s+)/)) {
      if (/^\s+$/.test(word)) src.append(word);
      else if (word) src.append(el("span", "ytt-word", word));
    }
    highlightTranscript(idx);
  }

  function setStatus() {
    if (!st.ui) return;
    const { toast, btn } = st.ui;
    const err = st.status === "error";
    // A toast only while nothing is on screen yet, or on errors. Background refining is silent.
    const waiting = !err && st.status && st.status !== "done" && !st.sentences.length;
    toast.textContent = err ? st.message : waiting ? st.message + "…" : "";
    toast.classList.toggle("show", !!(err || waiting));
    toast.classList.toggle("err", err);
    const busy = st.status && st.status !== "done" && !err;
    btn.classList.toggle("busy", !!busy);
    const p = st.progress;
    btn.style.setProperty("--p", busy && p && p.total ? Math.round((360 * p.done) / p.total) + "deg" : "0deg");
    if (st.ui.menu.classList.contains("open")) renderMenuInfo();
  }

  const SOURCE_LABEL = () => ({ auto: t("srcAuto"), manual: t("srcManual"), whisper: t("srcWhisper"), page: t("srcPage") });

  function renderMenuInfo() {
    const info = st.ui.menu.querySelector(".ytt-info");
    if (!info) return;
    const p = st.progress;
    const pct = p && p.total ? Math.round((100 * p.done) / p.total) : 0;
    info.textContent = "";
    if (!st.key) { info.textContent = t("notStarted"); return; }
    const label = st.status === "done"
      ? t("ready") + (st.source ? " · " + (SOURCE_LABEL()[st.source] || st.source) : "")
      : st.status === "error" ? st.message : st.message || t("preparing");
    info.append(el("div", "ytt-info-text", label));
    if (["translating", "transcript", "starting"].includes(st.status)) {
      const bar = el("div", "ytt-bar");
      const fill = el("i");
      fill.style.width = pct + "%";
      bar.append(fill);
      info.append(bar);
    }
  }

  let LANGS = null; // [{code, name, native}] from the backend
  async function languages() {
    if (!LANGS) { try { LANGS = await api("/languages"); } catch (_) { LANGS = [{ code: S.target, native: S.target }]; } }
    return LANGS;
  }

  function renderMenu() {
    const { menu } = st.ui;
    menu.textContent = "";
    const row = (label, control) => {
      const r = el("div", "ytt-row");
      r.append(el("span", "ytt-label", label), control);
      menu.append(r);
    };
    const seg = (opts, value, onPick) => {
      const g = el("div", "ytt-seg");
      for (const [v, text] of opts) {
        const b = el("button", v === value ? "sel" : "", text);
        b.addEventListener("click", () => onPick(v).then(renderMenu));
        g.append(b);
      }
      return g;
    };
    const toggle = (on, onPick) => {
      const b = el("button", "ytt-switch" + (on ? " on" : ""));
      b.setAttribute("role", "switch");
      b.setAttribute("aria-checked", String(on));
      b.addEventListener("click", () => onPick(!on).then(renderMenu));
      return b;
    };
    const link = (text, fn) => {
      const b = el("button", "ytt-link", text);
      b.addEventListener("click", () => { menu.classList.remove("open"); fn(); });
      return b;
    };

    menu.append(el("div", "ytt-mhead", t("menuTitle")));
    const sel = el("select", "ytt-select");
    sel.setAttribute("aria-label", t("targetLang"));
    languages().then((list) => {
      for (const l of list) {
        const o = el("option", null, l.native);
        o.value = l.code;
        if (l.code === S.target) o.selected = true;
        sel.append(o);
      }
    });
    sel.addEventListener("change", () => saveSetting({ target: sel.value }));
    row(t("targetLang"), sel);
    row(t("subtitles"), seg([["off", t("off")], ["tr", t("translated")], ["bi", t("bilingual")]], S.subMode, (v) => saveSetting({ subMode: v })));
    row(t("dubbing"), toggle(S.dub, (v) => saveSetting({ dub: v })));
    if (S.dub) {
      const vol = el("input", "ytt-range");
      Object.assign(vol, { type: "range", min: 0, max: 100, step: 5, value: Math.round(S.duck * 100) });
      vol.addEventListener("change", () => saveSetting({ duck: Number(vol.value) / 100 }));
      row(t("originalAudio"), vol);
    }
    const size = el("div", "ytt-seg");
    for (const [d, label] of [[-3, "A−"], [3, "A+"]]) {
      const b = el("button", "", label);
      b.addEventListener("click", () => saveSetting({ fontSize: Math.max(14, Math.min(44, S.fontSize + d)) }));
      size.append(b);
    }
    row(t("fontSize"), size);
    if (!IS_YT) row(t("autoThisSite"), toggle(!!S.sites[HOST], (v) => saveSetting({ sites: { ...S.sites, [HOST]: v || undefined } })));

    menu.append(el("div", "ytt-sep"));
    const links = el("div", "ytt-links");
    links.append(
      link(t("transcript"), () => openPanel("transcript")),
      link(t("terms"), () => openPanel("terms")),
      link(t("summary"), () => openPanel("summary")),
      link(t("downloadSrt"), () => downloadSrt("bi")),
    );
    menu.append(links);
    menu.append(el("div", "ytt-info"));
    const foot = el("div", "ytt-foot");
    foot.append(st.key
      ? link(t("rerunWhisper"), () => startTranslation(true))
      : link(t("startTranslation"), () => startTranslation(false)));
    menu.append(foot);
    renderMenuInfo();
  }

  // ------------------------------------------------------------ panel
  function ensurePanel() {
    if (st.ui.panel && document.contains(st.ui.panel)) return st.ui.panel;
    const panel = el("div", "ytt-panel");
    const host = IS_YT && (document.querySelector("#secondary-inner") || document.querySelector("#secondary"));
    if (host) host.prepend(panel);
    else { panel.classList.add("floating"); document.body.append(panel); }
    st.ui.panel = panel;
    return panel;
  }

  function openPanel(tab) {
    const panel = ensurePanel();
    st.ui.panelTab = tab;
    panel.classList.add("open");
    renderPanel();
    if (tab === "summary" && !st.summary && st.key) loadSummary();
  }

  function renderPanel() {
    const panel = st.ui && st.ui.panel;
    if (!panel || !panel.classList.contains("open")) return;
    const { panelTab } = st.ui;
    panel.textContent = "";
    const head = el("div", "ytt-phead");
    const tabs = el("div", "ytt-tabs");
    for (const [k, label] of [["transcript", t("transcript")], ["terms", t("terms")], ["summary", t("summary")]]) {
      const b = el("button", k === panelTab ? "sel" : "", label);
      b.addEventListener("click", () => openPanel(k));
      tabs.append(b);
    }
    const close = el("button", "ytt-close", "×");
    close.setAttribute("aria-label", t("close"));
    close.addEventListener("click", () => panel.classList.remove("open"));
    head.append(tabs, close);
    const body = el("div", "ytt-pbody");
    panel.append(head, body);

    if (panelTab === "transcript") {
      if (!st.sentences.length) body.append(el("p", "ytt-muted", t("noSubs")));
      st.sentences.forEach((s, i) => {
        const r = el("div", "ytt-line" + (s.draft ? " draft" : ""));
        r.dataset.i = i;
        r.append(el("span", "ytt-time", fmtTime(s.start)), el("div", "ytt-ltr", s.tr), el("div", "ytt-lsrc", s.src));
        r.addEventListener("click", () => { st.video.currentTime = s.start; st.video.play(); });
        body.append(r);
      });
      highlightTranscript(st.current, true);
    } else if (panelTab === "terms") {
      if (st.domain) body.append(el("p", "ytt-muted", st.domain));
      if (!st.terms.length) body.append(el("p", "ytt-muted", st.status === "done" ? t("noTerms") : t("extractingTerms")));
      for (const term of st.terms) {
        const c = el("div", "ytt-term");
        const h = el("div", "ytt-th");
        h.append(el("b", null, term.en), el("span", null, term.tr));
        c.append(h, el("div", "ytt-tn", term.note));
        body.append(c);
      }
    } else {
      if (!st.summary) {
        body.append(el("p", "ytt-muted", st.summaryError ? st.summaryError : t("summaryLoading")));
        return;
      }
      const sum = el("div", "ytt-md");
      sum.innerHTML = mdToHtml(st.summary.summary);
      body.append(sum, el("h4", null, t("chapters")));
      for (const c of st.summary.chapters) {
        const r = el("div", "ytt-chap");
        r.append(el("span", "ytt-time", fmtTime(c.t)), el("span", null, c.title));
        r.addEventListener("click", () => { st.video.currentTime = c.t; st.video.play(); });
        body.append(r);
      }
      body.append(el("h4", null, t("takeaways")));
      const ul = el("ul");
      for (const x of st.summary.takeaways) ul.append(el("li", null, x));
      body.append(ul);
    }
  }

  // Update transcript text in place (refined lines replace draft ones) without rebuilding the list.
  function patchTranscript() {
    const panel = st.ui.panel;
    if (!panel || !panel.classList.contains("open") || st.ui.panelTab !== "transcript") return;
    const lines = panel.querySelectorAll(".ytt-line");
    if (lines.length !== st.sentences.length) return renderPanel();
    lines.forEach((r, i) => {
      const s = st.sentences[i];
      const ltr = r.children[1];
      if (ltr.textContent !== s.tr) ltr.textContent = s.tr;
      r.classList.toggle("draft", !!s.draft);
    });
  }

  function highlightTranscript(idx, center = false) {
    const panel = st.ui.panel;
    if (!panel || !panel.classList.contains("open") || st.ui.panelTab !== "transcript") return;
    const body = panel.querySelector(".ytt-pbody");
    if (!body) return;
    body.querySelector(".ytt-line.cur")?.classList.remove("cur");
    const line = body.querySelector(`.ytt-line[data-i="${idx}"]`);
    if (!line) return;
    line.classList.add("cur");
    // Scroll inside the panel only, never the page.
    const top = line.offsetTop - body.offsetTop - (center ? body.clientHeight / 2 : body.clientHeight / 3);
    body.scrollTo({ top, behavior: center ? "auto" : "smooth" });
  }

  async function loadSummary() {
    st.summaryError = null;
    renderPanel();
    try {
      st.summary = await api(`/job/${st.key}/summary`, { method: "POST" });
    } catch (e) {
      st.summaryError = e.message;
    }
    renderPanel();
  }

  async function downloadSrt(mode) {
    if (!st.key) return;
    try {
      const r = await api(`/job/${st.key}/srt?mode=${mode}`);
      const blob = new Blob([r.text], { type: "application/x-subrip" });
      const a = el("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${st.title || "video"}.${S.target}.srt`.replace(/[\\/:*?"<>|]/g, "_");
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) {
      alertStatus(e.message);
    }
  }

  function alertStatus(msg) {
    st.status = "error";
    st.message = msg;
    setStatus();
  }

  // ------------------------------------------------------------ explain
  async function explain(term, context, anchor) {
    if (!term) return;
    const { pop, root } = st.ui;
    st.video.pause();
    const r = anchor.getBoundingClientRect();
    const pr = root.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(pr.width - 368, r.left - pr.left - 40)) + "px";
    pop.style.bottom = pr.bottom - r.top + 10 + "px";
    pop.innerHTML = "";
    pop.append(el("div", "ytt-muted", t("explaining", term)));
    pop.classList.add("open");
    const sentence = st.sentences[st.current] || null;
    try {
      const res = await api("/explain", { method: "POST", body: { term, context, title: st.title, model: S.model, target: S.target } });
      pop.innerHTML = mdToHtml(res.text);
      pop.append(vocabButton(term, res.text, sentence, context));
    } catch (e) {
      pop.textContent = e.message;
    }
    const close = el("button", "ytt-close", "×");
    close.setAttribute("aria-label", t("close"));
    close.addEventListener("click", () => { pop.classList.remove("open"); st.video.play(); });
    pop.prepend(close);
  }

  // "Save to vocabulary" under a word explanation: keeps the word with its sentence, translation
  // and the moment in the video, for spaced-repetition review (vocab.js, review.html).
  function vocabButton(term, explanation, sentence, context) {
    const V = globalThis.YTT_VOCAB;
    const b = el("button", "ytt-save", t("saveWord"));
    const done = () => { b.textContent = t("savedWord"); b.classList.add("done"); b.disabled = true; };
    V.has(term, S.target).then((yes) => yes && done());
    b.addEventListener("click", async () => {
      const { meaning, note } = V.parseExplanation(explanation);
      await V.add({
        term, meaning, note, target: S.target,
        src: sentence ? sentence.src : context, tr: sentence ? sentence.tr.replace(/^⚠\s*/, "") : "",
        t: sentence ? sentence.start : (st.video ? st.video.currentTime : 0),
        url: location.href, title: st.title || document.title,
      });
      done();
    });
    return b;
  }

  // ------------------------------------------------------------ dubbing (time-locked to the video)
  // Each subtitle gets TTS audio fitted to its slot. Playback is slaved to the video clock: audio
  // starts when its sentence starts, joins mid-sentence at the right offset after a seek, follows
  // pause / play / speed changes, and is nudged back if it drifts more than 0.25 s.
  // A line that runs a little long may finish over the start of the next one (up to SPILL s), and
  // the next line then starts from its beginning, slightly late, instead of being sped up or cut.
  const MAX_FIT = 1.06; // extra speed the browser may add; the server already fitted the line
  const SPILL = 1.2;
  const dub = { cache: new Map(), cur: null, savedVolume: null, voice: null };

  // A voice that can speak the target language: the chosen one if it matches, else the first native one.
  async function resolveVoice() {
    const base = S.target.split("-")[0];
    if (S.voice && (S.voice.toLowerCase().startsWith(base + "-") || S.voice.includes("Multilingual"))) return S.voice;
    try {
      const list = await api(`/voices?lang=${encodeURIComponent(S.target)}`);
      const native = list.filter((v) => !v.multilingual);
      return ((native.find((v) => v.gender === "Male") || native[0] || list[0]) || {}).id || S.voice;
    } catch (_) {
      return S.voice;
    }
  }

  function clipFor(i) {
    const s = st.sentences[i];
    if (!s || !dub.voice) return null;
    const text = s.tr.replace(/^⚠\s*/, "");
    const slot = slotOf(i);
    const clone = S.voiceEngine === "clone";
    const eleven = S.voiceEngine === "elevenlabs" && !!S.elevenVoice;
    // ElevenLabs gets the Edge voice too, as a fallback when the key or quota fails.
    const voice = eleven ? S.elevenVoice : dub.voice;
    const engine = eleven ? "elevenlabs" : clone ? "clone" : "edge";
    const k = `${engine}|${voice}|${eleven ? S.elevenModel : clone ? S.cloneRef : ""}|${S.ttsRate}|${slot.toFixed(1)}|${text}`;
    let c = dub.cache.get(k);
    if (!c) {
      c = { ready: false, url: null, dur: 0, clone };
      const q = `/dub?text=${encodeURIComponent(text)}&voice=${encodeURIComponent(voice)}&rate=${S.ttsRate}&slot=${slot.toFixed(2)}` +
        `&key=${encodeURIComponent(st.key)}&model=${encodeURIComponent(S.model)}&engine=${engine}&t=${(st.video ? st.video.currentTime : 0).toFixed(1)}` +
        (eleven ? `&xmodel=${encodeURIComponent(S.elevenModel)}&edge_voice=${encodeURIComponent(dub.voice)}` : "") +
        (clone ? `&ref=${S.cloneRef}` : "");
      c.promise = api(q, { binary: true })
        .then((r) => {
          const bytes = Uint8Array.from(atob(r.b64), (ch) => ch.charCodeAt(0));
          c.url = URL.createObjectURL(new Blob([bytes], { type: r.type || "audio/mpeg" }));
          return new Promise((res) => {
            const a = new Audio();
            a.preload = "metadata";
            a.onloadedmetadata = () => { c.dur = a.duration; res(); };
            a.onerror = () => res();
            a.src = c.url;
          });
        })
        .then(() => { c.ready = !!c.dur; })
        .catch(() => { dub.cache.delete(k); });
      dub.cache.set(k, c);
      if (dub.cache.size > 80) {
        const [oldK, old] = dub.cache.entries().next().value;
        if (old.url) URL.revokeObjectURL(old.url);
        dub.cache.delete(oldK);
      }
    }
    return c;
  }

  function stopDub() {
    if (dub.cur) { dub.cur.audio.pause(); dub.cur = null; }
  }

  function dubTick() {
    const v = st.video;
    if (!S.dub || !v || !st.sentences.length || !st.key) { if (dub.cur) stopDub(); return; }
    if (!dub.voice) {
      if (!dub.resolving) dub.resolving = resolveVoice().then((id) => { dub.voice = id; dub.resolving = null; });
      return;
    }
    const time = v.currentTime;
    const i = lastStarted(time);
    // Prefetch the lines due in the next stretch of video, nearest first. GPU voice cloning makes
    // one line at a time, so it looks less far ahead.
    const clone = S.voiceEngine === "clone";
    const horizon = time + (clone ? 20 : 35) * Math.max(1, v.playbackRate);
    const most = clone ? 6 : 12;
    for (let k = Math.max(0, i), n = 0; k < st.sentences.length && n <= most; k++, n++) {
      if (k > i + 1 && st.sentences[k].start > horizon) break;
      clipFor(k);
    }

    const cur = dub.cur;
    if (cur && cur.i !== i && i >= 0 && time - st.sentences[i].start < slotOf(i)) {
      // A new sentence began: let the old one finish if it ends within SPILL seconds.
      const left = (cur.audio.duration - cur.audio.currentTime) / (cur.audio.playbackRate || 1);
      if (!(left < SPILL && !cur.audio.ended)) stopDub();
    }
    if (dub.cur) {
      const a = dub.cur.audio, s = st.sentences[dub.cur.i];
      if (a.ended) { if (dub.cur.i !== i) dub.cur = null; return; }
      a.playbackRate = dub.cur.fit * v.playbackRate;
      if (v.paused) { if (!a.paused) a.pause(); return; }
      if (dub.cur.i === i) {
        const expected = (time - s.start - dub.cur.late) * dub.cur.fit;
        if (expected < a.duration && Math.abs(a.currentTime - expected) > 0.25) a.currentTime = expected;
      }
      if (a.paused) a.play().catch(() => {});
      return;
    }
    if (i < 0 || v.paused || v.seeking) return;
    const s = st.sentences[i];
    const c = clipFor(i);
    if (!c || !c.ready) return; // not fetched yet: it joins at the correct offset once ready
    const slot = slotOf(i);
    // The server already fitted the line (faster TTS / trimmed + atempo / shortened text); the
    // browser absorbs what is left, pitch preserved.
    const fit = Math.min(MAX_FIT, Math.max(1, c.dur / slot));
    // Up to SPILL s late (previous line still finishing, or the clip just arrived): start from the
    // beginning. Later than that (a seek, a slow clip): join the line where the speaker is.
    const lag = time - s.start;
    const late = Math.min(Math.max(0, lag), SPILL);
    const offset = (lag - late) * fit;
    if (offset > c.dur - 0.4) return; // too late for this line, wait for the next one
    const a = new Audio(c.url);
    a.preservesPitch = true;
    a.playbackRate = fit * v.playbackRate;
    a.currentTime = Math.max(0, offset);
    a.play().catch(() => {});
    dub.cur = { i, audio: a, fit, late };
  }

  function applyDuck() {
    const v = st.video;
    if (!v) return;
    if (S.dub && st.key) {
      if (dub.savedVolume === null) dub.savedVolume = v.volume;
      v.volume = Math.min(1, dub.savedVolume * S.duck);
    } else if (dub.savedVolume !== null) {
      v.volume = dub.savedVolume;
      dub.savedVolume = null;
    }
  }

  // ------------------------------------------------------------ translation job
  async function buildSource(whisper) {
    if (IS_YT) return { type: "youtube", id: st.id };
    const url = location.href.split("#")[0];
    if (whisper) return { type: "cues", url, fragments: [] }; // backend transcribes the page URL
    const page = await readTextTracks(st.video);
    // Page captions that cover most of the video are used directly (fast, exact). Partially loaded
    // tracks (segmented HLS subtitles) go through yt-dlp first and fall back to the page cues.
    if (page && page.fragments.length >= 5 && (page.coverage > 0.6 || st.triedCues)) {
      st.pageTrack = page.track;
      return { type: "cues", url, fragments: page.fragments, lang: page.lang };
    }
    st.pendingCues = page && page.fragments.length >= 5 ? page : null;
    return { type: "url", url };
  }

  async function startTranslation(whisper = false) {
    if (!st.id || !st.video) return;
    clearTimeout(st.pollTimer);
    st.title = getTitle();
    st.status = "starting";
    st.message = whisper ? t("whisperRunning") : t("preparing");
    if (whisper) st.sentences = [];
    setStatus();
    const id = st.id;
    try {
      const source = await buildSource(whisper);
      const r = await api("/start", {
        method: "POST",
        body: {
          source,
          target: S.target,
          title: st.title,
          model: S.model,
          refine: S.refine,
          term_mode: S.termMode,
          glossary: parseGlossary(S.glossary),
          t: st.video ? st.video.currentTime : 0,
          whisper,
        },
      });
      if (id !== st.id) return;
      st.key = r.key;
      applyJob(r);
      applyDuck();
      if (r.status !== "done" && r.status !== "error") poll();
    } catch (e) {
      alertStatus(e.message);
    }
  }

  async function poll() {
    const key = st.key;
    try {
      const time = st.video ? st.video.currentTime.toFixed(1) : -1;
      const r = await api(`/job/${key}?v=${st.version}&t=${time}`);
      if (key !== st.key) return;
      if (!r.unchanged) applyJob(r);
      if (r.unchanged || (r.status !== "done" && r.status !== "error")) st.pollTimer = setTimeout(poll, 1500);
    } catch (e) {
      if (key === st.key) {
        alertStatus(e.message);
        st.pollTimer = setTimeout(poll, 4000);
      }
    }
  }

  function applyJob(r) {
    Object.assign(st, {
      version: r.version, status: r.status, message: r.message, progress: r.progress,
      sentences: r.sentences, terms: r.terms, domain: r.domain, lang: r.lang, source: r.source, errors: r.errors,
    });
    if (r.summary) st.summary = r.summary;
    // yt-dlp could not handle this site: use the captions the page itself exposes.
    if (r.status === "error" && st.pendingCues && !st.triedCues) {
      st.triedCues = true;
      setTimeout(() => startTranslation(false), 0);
      return;
    }
    setStatus();
    applyStyle();
    st.current = -2; // force re-render
    if (st.ui.panelTab === "transcript") patchTranscript();
    else renderPanel();
  }

  // ------------------------------------------------------------ main loop
  function tick() {
    const v = st.video;
    if (!v || !st.ui) return;
    if (document.hidden && !S.dub) return; // background tab: nothing to show
    placeRoot();
    if (!st.sentences.length) return;
    const idx = findSentence(v.currentTime);
    if (idx !== st.current) renderSubtitle(idx);
    dubTick();
  }

  // Frame-accurate while playing (requestVideoFrameCallback), plus a timer for paused / hidden states.
  function frameLoop(v) {
    if (!v.requestVideoFrameCallback) return;
    const step = () => {
      if (st.video !== v) return;
      if (st.sentences.length && !document.hidden) tick(); // idle videos cost nothing per frame
      v.requestVideoFrameCallback(step);
    };
    v.requestVideoFrameCallback(step);
  }

  function attachVideo(v) {
    st.video = v;
    v.addEventListener("seeking", stopDub);
    v.addEventListener("seeked", tick);
    v.addEventListener("pause", () => dub.cur && dub.cur.audio.pause());
    v.addEventListener("ratechange", tick);
    v.addEventListener("volumechange", () => {
      // User moved the volume slider while ducked: treat it as the new base volume.
      if (S.dub && dub.savedVolume !== null && Math.abs(v.volume - dub.savedVolume * S.duck) > 0.02) {
        dub.savedVolume = Math.min(1, v.volume / Math.max(S.duck, 0.01));
      }
    });
    frameLoop(v);
  }

  function resetJob(id) {
    clearTimeout(st.pollTimer);
    stopDub();
    if (dub.savedVolume !== null && st.video) { st.video.volume = dub.savedVolume; dub.savedVolume = null; }
    Object.assign(st, { id, key: null, version: -1, status: "", message: "", sentences: [], terms: [], domain: "",
      summary: null, summaryError: null, errors: [], current: -1, progress: null, triedCues: false,
      pendingCues: null, pageTrack: null });
  }

  // YouTube: SPA navigation between watch pages.
  function onNavigateYT() {
    const vid = ytVid();
    if (vid === st.id) return;
    resetJob(vid);
    if (!vid) return;
    waitForYTPlayer().then(() => {
      if (st.ui) { renderSubtitle(-1); setStatus(); applyStyle(); renderPanel(); }
      if (S.autoStart) setTimeout(startTranslation, 800); // let the title render
    });
  }

  function waitForYTPlayer() {
    return new Promise((resolve) => {
      const check = () => {
        const player = document.querySelector("#movie_player");
        const video = player && player.querySelector("video");
        if (player && video && player.querySelector(".ytp-right-controls")) {
          if (!st.ui || !document.contains(st.ui.overlay)) buildUI(player);
          if (st.video !== video) attachVideo(video);
          resolve();
        } else setTimeout(check, 300);
      };
      check();
    });
  }

  // Other sites: watch for the main video and for URL changes (SPA players).
  function scanGeneric() {
    if (document.hidden) return;
    const v = pickVideo();
    if (!v) return;
    if (!st.ui) buildUI(null);
    if (v !== st.video) attachVideo(v);
    const id = pageId();
    if (id !== st.id) {
      resetJob(id);
      renderSubtitle(-1);
      setStatus();
      applyStyle();
      if (S.sites[HOST]) setTimeout(startTranslation, 600);
    }
  }

  function saveSetting(patch) {
    return chrome.storage.sync.set(patch);
  }

  chrome.storage.onChanged.addListener((changes) => {
    const before = { ...S };
    for (const [k, { newValue }] of Object.entries(changes)) if (k in DEFAULTS) S[k] = newValue ?? DEFAULTS[k];
    if (before.uiLang !== S.uiLang) globalThis.YTT_I18N.setLang(S.uiLang);
    if (["voice", "target", "voiceEngine", "elevenVoice", "elevenModel", "cloneRef"].some((k) => before[k] !== S[k])) { dub.voice = null; stopDub(); }
    if (live.on && before.target !== S.target) chrome.runtime.sendMessage({ type: "live-lang", lang: S.target });
    if (!st.ui) return;
    applyStyle();
    if (before.dub !== S.dub || before.duck !== S.duck) {
      if (!S.dub) stopDub();
      if (before.duck !== S.duck && S.dub && dub.savedVolume !== null) st.video.volume = Math.min(1, dub.savedVolume * S.duck);
      else applyDuck();
    }
    if (before.subMode !== S.subMode) st.current = -2;
    if (st.ui.menu.classList.contains("open")) renderMenu();
    const retranslate = ["model", "termMode", "glossary", "refine", "target"].some((k) => before[k] !== S[k]);
    if (retranslate && st.key) startTranslation();
  });

  document.addEventListener("keydown", (e) => {
    const el2 = e.target;
    if (!st.ui || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (el2 && (el2.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el2.tagName))) return;
    if (e.code === "KeyT") {
      if (!st.key) { startTranslation(); }
      else {
        const order = ["off", "tr", "bi"];
        saveSetting({ subMode: order[(order.indexOf(S.subMode) + 1) % 3] });
      }
      e.preventDefault(); e.stopPropagation();
    } else if (e.code === "KeyD") {
      saveSetting({ dub: !S.dub });
      e.preventDefault(); e.stopPropagation();
    }
  }, true);

  // ------------------------------------------------------------ live captions (tab audio)
  // Shown in the top frame only. Lines come from the service worker while live translation runs:
  // "partial" replaces the line in progress, "final" settles it and fades after a few seconds.
  const live = { bar: null, src: null, tr: null, timer: 0, on: false };

  function liveBar() {
    if (live.bar) return live.bar;
    const bar = el("div", "ytt-live");
    const head = el("div", "ytt-live-head");
    head.append(el("span", "ytt-live-badge", t("liveBadge")));
    const stop = el("button", "ytt-live-stop", "×");
    stop.setAttribute("aria-label", t("liveStop"));
    stop.addEventListener("click", () => chrome.runtime.sendMessage({ type: "live-stop" }));
    head.append(stop);
    live.src = el("div", "ytt-live-src");
    live.tr = el("div", "ytt-live-tr", t("liveListening"));
    bar.append(head, live.src, live.tr);
    live.bar = bar;
    placeLiveBar();
    return bar;
  }

  // A fixed bar is invisible over a fullscreen player unless it lives inside the fullscreen element.
  function placeLiveBar() {
    if (!live.bar) return;
    const host = document.fullscreenElement || document.body;
    if (live.bar.parentNode !== host) host.append(live.bar);
  }

  function liveShow(src, tr, final) {
    liveBar();
    live.src.textContent = src || "";
    live.tr.textContent = tr || src || "";
    live.bar.classList.toggle("partial", !final);
    live.bar.classList.remove("idle");
    clearTimeout(live.timer);
    if (final) live.timer = setTimeout(() => live.bar && live.bar.classList.add("idle"), 7000);
  }

  function liveOff() {
    live.on = false;
    clearTimeout(live.timer);
    if (live.bar) live.bar.remove();
    live.bar = null;
  }

  if (window === window.top) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "live-on") { live.on = true; liveShow("", t("liveListening"), false); }
      else if (msg.type === "live-off") liveOff();
      else if (msg.type === "live") {
        const d = msg.data || {};
        if (d.type === "partial" || d.type === "final") {
          if (d.src || d.tr) liveShow(d.src, d.tr, d.type === "final");
        } else if (d.type === "status" && d.message !== "ready") {
          liveShow("", d.message, true);
        }
      }
    });
    document.addEventListener("fullscreenchange", placeLiveBar);
  }

  chrome.storage.sync.get({ ...DEFAULTS, autoOffV1: false }, (stored) => {
    if (!stored.autoOffV1) {
      // Earlier versions started translating every video automatically; start manually from now on.
      Object.assign(stored, { autoStart: false, sites: {}, dub: false, autoOffV1: true });
      saveSetting({ autoStart: false, sites: {}, dub: false, autoOffV1: true });
    }
    S = { ...DEFAULTS, ...stored };
    globalThis.YTT_I18N.setLang(S.uiLang);
    if (IS_YT) {
      document.addEventListener("yt-navigate-finish", onNavigateYT);
      setInterval(() => { if (ytVid() !== st.id) onNavigateYT(); }, 1000);
      onNavigateYT();
    } else {
      setInterval(scanGeneric, 1500);
      scanGeneric();
    }
    setInterval(tick, 250); // paused / seeking states; playback runs on requestVideoFrameCallback
  });
})();
