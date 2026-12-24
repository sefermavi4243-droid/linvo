(() => {
  "use strict";

  // ------------------------------------------------------------ settings
  const DEFAULTS = {
    model: "ollama:qwen3:8b",
    refine: false, // local LLM rewrite of the draft: measured worse than the draft with qwen3:8b
    termMode: "hybrid",
    glossary: "",
    voice: "tr-TR-AhmetNeural",
    ttsRate: 10,
    subMode: "bi", // off | tr | bi
    dub: false,
    duck: 0.15,
    fontSize: 22,
    position: 10, // % from bottom
    hideYt: true,
    autoStart: true,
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
          r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : "yanıt yok"));
        });
      } catch (e) {
        reject(new Error("Eklenti yenilendi, sayfayı yenile (F5)."));
      }
    });
  }

  // ------------------------------------------------------------ state
  const st = {
    vid: null, key: null, title: "", version: -1, status: "", message: "",
    sentences: [], terms: [], domain: "", summary: null, errors: [], progress: null,
    current: -1, pollTimer: null, video: null, ui: null,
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
  const fmtTime = (t) => {
    t = Math.max(0, Math.floor(t));
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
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
  const getVid = () => (location.pathname === "/watch" ? new URLSearchParams(location.search).get("v") : null);
  const getTitle = () =>
    document.querySelector("h1.ytd-watch-metadata yt-formatted-string")?.textContent?.trim() ||
    document.title.replace(/\s*-\s*YouTube$/, "");

  // Index of the last sentence that started at or before t (binary search), or -1.
  function lastStarted(t) {
    const a = st.sentences;
    let lo = 0, hi = a.length - 1, idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (a[mid].start <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return idx;
  }
  // Subtitle on screen: from its start until the next one starts (at most 0.8 s after it ends).
  function findSentence(t) {
    const idx = lastStarted(t);
    if (idx < 0) return -1;
    const s = st.sentences[idx], next = st.sentences[idx + 1];
    return t < Math.min(next ? next.start : Infinity, s.end + 0.8) ? idx : -1;
  }
  // Time a sentence may speak for: until the next sentence starts (small pauses are borrowed).
  const slotOf = (i) => {
    const s = st.sentences[i], next = st.sentences[i + 1];
    return Math.max(0.6, Math.min(next ? next.start : s.end + 1.2, s.end + 1.2) - s.start);
  };

  // ------------------------------------------------------------ UI
  function buildUI(player) {
    const overlay = el("div", "ytt-overlay");
    const box = el("div", "ytt-box empty");
    const src = el("div", "ytt-src");
    const tr = el("div", "ytt-tr");
    box.append(src, tr);
    overlay.append(box);
    const toast = el("div", "ytt-toast");
    player.append(overlay, toast);

    // Keep clicks on subtitles from toggling play/pause.
    for (const ev of ["click", "dblclick", "mousedown", "mouseup"]) overlay.addEventListener(ev, (e) => e.stopPropagation());

    // Vertical drag to reposition.
    box.addEventListener("mousedown", (e) => {
      if (e.target.classList.contains("ytt-word")) return;
      const rect = player.getBoundingClientRect();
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

    const pop = el("div", "ytt-pop");
    pop.addEventListener("click", (e) => e.stopPropagation());
    player.append(pop);

    // Player button: translate icon with a thin progress ring while working.
    const btn = el("button", "ytp-button ytt-btn");
    btn.append(svg(ICON_TRANSLATE, 22), el("span", "ytt-dot"));
    btn.setAttribute("aria-label", "YT Tercüman");
    const menu = el("div", "ytt-menu");
    menu.addEventListener("click", (e) => e.stopPropagation());
    player.append(menu);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      menu.classList.toggle("open");
      if (menu.classList.contains("open")) renderMenu();
    });
    document.addEventListener("click", () => menu.classList.remove("open"));
    const controls = player.querySelector(".ytp-right-controls");
    if (controls) controls.prepend(btn);

    st.ui = { player, overlay, box, src, tr, toast, pop, btn, menu, panel: null, panelTab: "transcript" };
    applyStyle();
  }

  function applyStyle() {
    if (!st.ui) return;
    const { overlay, src, tr, btn } = st.ui;
    overlay.style.bottom = S.position + "%";
    tr.style.fontSize = S.fontSize + "px";
    src.style.fontSize = Math.round(S.fontSize * 0.7) + "px";
    src.style.display = S.subMode === "bi" ? "" : "none";
    overlay.style.display = S.subMode === "off" ? "none" : "";
    document.documentElement.classList.toggle("ytt-hide-yt", S.hideYt && S.subMode !== "off" && st.sentences.length > 0);
    btn.classList.toggle("on", S.subMode !== "off" || S.dub);
    btn.title = "Türkçe altyazı ve dublaj (Shift+T, Shift+D)";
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

  function renderMenuInfo() {
    const info = st.ui.menu.querySelector(".ytt-info");
    if (!info) return;
    const p = st.progress;
    const pct = p && p.total ? Math.round((100 * p.done) / p.total) : 0;
    info.textContent = "";
    if (!st.key) { info.textContent = "Çeviri başlamadı"; return; }
    const line = el("div", "ytt-info-text",
      st.status === "done" ? "Hazır" + (st.source ? " · " + ({ auto: "otomatik altyazı", manual: "elle yazılmış altyazı", whisper: "Whisper" }[st.source] || st.source) : "")
        : st.status === "error" ? st.message : `${st.message || "Hazırlanıyor"}`);
    info.append(line);
    if (st.status === "translating" || st.status === "transcript" || st.status === "starting") {
      const bar = el("div", "ytt-bar");
      const fill = el("i");
      fill.style.width = pct + "%";
      bar.append(fill);
      info.append(bar);
    }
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
      const t = el("button", "ytt-switch" + (on ? " on" : ""));
      t.setAttribute("role", "switch");
      t.setAttribute("aria-checked", String(on));
      t.addEventListener("click", () => onPick(!on).then(renderMenu));
      return t;
    };
    const link = (text, fn) => {
      const b = el("button", "ytt-link", text);
      b.addEventListener("click", () => { menu.classList.remove("open"); fn(); });
      return b;
    };

    menu.append(el("div", "ytt-mhead", "Türkçe çeviri"));
    row("Altyazı", seg([["off", "Kapalı"], ["tr", "Türkçe"], ["bi", "Çift dil"]], S.subMode, (v) => saveSetting({ subMode: v })));
    row("Sesli dublaj", toggle(S.dub, (v) => saveSetting({ dub: v })));
    if (S.dub) {
      const vol = el("input", "ytt-range");
      Object.assign(vol, { type: "range", min: 0, max: 100, step: 5, value: Math.round(S.duck * 100) });
      vol.addEventListener("change", () => saveSetting({ duck: Number(vol.value) / 100 }));
      row("Orijinal ses", vol);
    }
    const size = el("div", "ytt-seg");
    for (const [d, t] of [[-3, "A−"], [3, "A+"]]) {
      const b = el("button", "", t);
      b.addEventListener("click", () => saveSetting({ fontSize: Math.max(14, Math.min(44, S.fontSize + d)) }));
      size.append(b);
    }
    row("Yazı boyutu", size);

    menu.append(el("div", "ytt-sep"));
    const links = el("div", "ytt-links");
    links.append(
      link("Transkript", () => openPanel("transcript")),
      link("Terimler", () => openPanel("terms")),
      link("Özet", () => openPanel("summary")),
      link("SRT indir", () => downloadSrt("bi")),
    );
    menu.append(links);
    const info = el("div", "ytt-info");
    menu.append(info);
    const foot = el("div", "ytt-foot");
    foot.append(st.key
      ? link("Whisper ile yeniden yazıya dök", () => startTranslation(true))
      : link("Çeviriyi başlat", () => startTranslation(false)));
    menu.append(foot);
    renderMenuInfo();
  }

  // ------------------------------------------------------------ panel (sits in YouTube's sidebar)
  function ensurePanel() {
    if (st.ui.panel && document.contains(st.ui.panel)) return st.ui.panel;
    const panel = el("div", "ytt-panel");
    const host = document.querySelector("#secondary-inner") || document.querySelector("#secondary");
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
    for (const [k, t] of [["transcript", "Transkript"], ["terms", "Terimler"], ["summary", "Özet"]]) {
      const b = el("button", k === panelTab ? "sel" : "", t);
      b.addEventListener("click", () => openPanel(k));
      tabs.append(b);
    }
    const close = el("button", "ytt-close", "×");
    close.setAttribute("aria-label", "Kapat");
    close.addEventListener("click", () => panel.classList.remove("open"));
    head.append(tabs, close);
    const body = el("div", "ytt-pbody");
    panel.append(head, body);

    if (panelTab === "transcript") {
      if (!st.sentences.length) body.append(el("p", "ytt-muted", "Altyazı henüz yok."));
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
      if (!st.terms.length) body.append(el("p", "ytt-muted", st.status === "done" ? "Terim bulunamadı." : "Terimler çıkarılıyor…"));
      for (const t of st.terms) {
        const c = el("div", "ytt-term");
        const h = el("div", "ytt-th");
        h.append(el("b", null, t.en), el("span", null, t.tr));
        c.append(h, el("div", "ytt-tn", t.note));
        body.append(c);
      }
    } else {
      if (!st.summary) {
        body.append(el("p", "ytt-muted", st.summaryError ? st.summaryError : "Özet hazırlanıyor…"));
        return;
      }
      const sum = el("div", "ytt-md");
      sum.innerHTML = mdToHtml(st.summary.summary);
      body.append(sum, el("h4", null, "Bölümler"));
      for (const c of st.summary.chapters) {
        const r = el("div", "ytt-chap");
        r.append(el("span", "ytt-time", fmtTime(c.t)), el("span", null, c.title));
        r.addEventListener("click", () => { st.video.currentTime = c.t; st.video.play(); });
        body.append(r);
      }
      body.append(el("h4", null, "Çıkarımlar"));
      const ul = el("ul");
      for (const t of st.summary.takeaways) ul.append(el("li", null, t));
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
      a.download = `${st.title || st.vid}.${mode === "tr" ? "tr" : "tr-en"}.srt`.replace(/[\\/:*?"<>|]/g, "_");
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
    const { pop, player } = st.ui;
    st.video.pause();
    const r = anchor.getBoundingClientRect();
    const pr = player.getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(pr.width - 368, r.left - pr.left - 40)) + "px";
    pop.style.bottom = pr.bottom - r.top + 10 + "px";
    pop.innerHTML = "";
    pop.append(el("div", "ytt-muted", `“${term}” açıklanıyor…`));
    pop.classList.add("open");
    try {
      const res = await api("/explain", { method: "POST", body: { term, context, title: st.title, model: S.model } });
      pop.innerHTML = mdToHtml(res.text);
    } catch (e) {
      pop.textContent = e.message;
    }
    const close = el("button", "ytt-close", "×");
    close.addEventListener("click", () => { pop.classList.remove("open"); st.video.play(); });
    pop.prepend(close);
  }

  // ------------------------------------------------------------ dubbing (time-locked to the video)
  // Each subtitle gets TTS audio fitted to its slot by the backend. Playback is slaved to the video
  // clock: audio starts when its sentence starts, joins mid-sentence at the right offset after a
  // seek, follows pause / play / speed changes, and is nudged back if it drifts more than 0.25 s.
  const dub = { cache: new Map(), cur: null, savedVolume: null };

  function clipFor(i) {
    const s = st.sentences[i];
    if (!s) return null;
    const text = s.tr.replace(/^⚠\s*/, "");
    const slot = slotOf(i);
    const k = `${S.voice}|${S.ttsRate}|${slot.toFixed(1)}|${text}`;
    let c = dub.cache.get(k);
    if (!c) {
      c = { ready: false, failed: false, url: null, dur: 0 };
      c.promise = api(`/dub?text=${encodeURIComponent(text)}&voice=${S.voice}&rate=${S.ttsRate}&slot=${slot.toFixed(2)}`, { binary: true })
        .then((r) => {
          const bytes = Uint8Array.from(atob(r.b64), (ch) => ch.charCodeAt(0));
          c.url = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
          return new Promise((res) => {
            const a = new Audio();
            a.preload = "metadata";
            a.onloadedmetadata = () => { c.dur = a.duration; res(); };
            a.onerror = () => res();
            a.src = c.url;
          });
        })
        .then(() => { c.ready = !!c.dur; c.failed = !c.dur; })
        .catch(() => { c.failed = true; dub.cache.delete(k); });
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
    if (!S.dub || !v || !st.sentences.length) { if (dub.cur) stopDub(); return; }
    const t = v.currentTime;
    const i = lastStarted(t);
    for (let k = Math.max(0, i); k <= i + 6; k++) clipFor(k); // prefetch the next lines

    const cur = dub.cur;
    if (cur && cur.i !== i && i >= 0 && t - st.sentences[i].start < slotOf(i)) {
      // A new sentence began: let the old one finish only if it is about to end anyway.
      const left = (cur.audio.duration - cur.audio.currentTime) / (cur.audio.playbackRate || 1);
      if (!(left < 0.35 && !cur.audio.ended)) stopDub();
    }
    if (dub.cur) {
      const a = dub.cur.audio, s = st.sentences[dub.cur.i];
      if (a.ended) { if (dub.cur.i !== i) dub.cur = null; return; }
      a.playbackRate = dub.cur.fit * v.playbackRate;
      if (v.paused) { if (!a.paused) a.pause(); return; }
      if (dub.cur.i === i) {
        const expected = (t - s.start) * dub.cur.fit;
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
    const fit = Math.min(1.25, Math.max(1, c.dur / slot)); // residual squeeze; backend already sped up TTS
    const offset = (t - s.start) * fit;
    if (offset > c.dur - 0.4) return; // too late for this line, wait for the next one
    const a = new Audio(c.url);
    a.preservesPitch = true;
    a.playbackRate = fit * v.playbackRate;
    a.currentTime = Math.max(0, offset);
    a.play().catch(() => {});
    dub.cur = { i, audio: a, fit };
  }

  function applyDuck() {
    const v = st.video;
    if (!v) return;
    if (S.dub) {
      if (dub.savedVolume === null) dub.savedVolume = v.volume;
      v.volume = Math.min(1, dub.savedVolume * S.duck);
    } else if (dub.savedVolume !== null) {
      v.volume = dub.savedVolume;
      dub.savedVolume = null;
    }
  }

  // ------------------------------------------------------------ translation job
  async function startTranslation(whisper = false) {
    if (!st.vid) return;
    clearTimeout(st.pollTimer);
    st.title = getTitle();
    st.status = "starting";
    st.message = whisper ? "Whisper ile yazıya dökülüyor" : "Altyazılar hazırlanıyor";
    if (whisper) st.sentences = [];
    setStatus();
    const vid = st.vid;
    try {
      const r = await api(`/video/${vid}/start`, {
        method: "POST",
        body: {
          title: st.title,
          model: S.model,
          refine: S.refine,
          term_mode: S.termMode,
          glossary: parseGlossary(S.glossary),
          t: st.video ? st.video.currentTime : 0,
          whisper,
        },
      });
      if (vid !== st.vid) return;
      st.key = r.key;
      applyJob(r);
      if (r.status !== "done" && r.status !== "error") poll();
    } catch (e) {
      alertStatus(e.message);
    }
  }

  async function poll() {
    const key = st.key;
    try {
      const t = st.video ? st.video.currentTime.toFixed(1) : -1;
      const r = await api(`/job/${key}?v=${st.version}&t=${t}`);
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
    setStatus();
    applyStyle();
    st.current = -2; // force re-render
    if (st.ui.panelTab === "transcript") patchTranscript();
    else renderPanel();
  }

  // ------------------------------------------------------------ main loop
  function tick() {
    const v = st.video;
    if (!v || !st.ui || !st.sentences.length) return;
    const idx = findSentence(v.currentTime);
    if (idx !== st.current) renderSubtitle(idx);
    dubTick();
  }

  // Frame-accurate while playing (requestVideoFrameCallback), plus a timer for paused / hidden states.
  function frameLoop(v) {
    if (!v.requestVideoFrameCallback) return;
    const step = () => { if (st.video === v) { tick(); v.requestVideoFrameCallback(step); } };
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
    applyDuck();
  }

  function onNavigate() {
    const vid = getVid();
    if (vid === st.vid) return;
    clearTimeout(st.pollTimer);
    stopDub();
    Object.assign(st, { vid, key: null, version: -1, status: "", message: "", sentences: [], terms: [], domain: "",
      summary: null, summaryError: null, errors: [], current: -1, progress: null });
    if (!vid) return;
    waitForPlayer().then(() => {
      if (st.ui) { renderSubtitle(-1); setStatus(); applyStyle(); renderPanel(); }
      if (S.autoStart) setTimeout(startTranslation, 800); // let the title render
    });
  }

  function waitForPlayer() {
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

  function saveSetting(patch) {
    return chrome.storage.sync.set(patch);
  }

  chrome.storage.onChanged.addListener((changes) => {
    const before = { ...S };
    for (const [k, { newValue }] of Object.entries(changes)) if (k in DEFAULTS) S[k] = newValue;
    applyStyle();
    if (before.dub !== S.dub || before.duck !== S.duck) {
      if (!S.dub) stopDub();
      if (before.duck !== S.duck && S.dub && dub.savedVolume !== null) st.video.volume = Math.min(1, dub.savedVolume * S.duck);
      else applyDuck();
    }
    if (before.subMode !== S.subMode) st.current = -2;
    if (st.ui && st.ui.menu.classList.contains("open")) renderMenu();
    const retranslate = ["model", "termMode", "glossary", "refine"].some((k) => before[k] !== S[k]);
    if (retranslate && st.key) startTranslation();
  });

  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (!e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.code === "KeyT") {
      const order = ["off", "tr", "bi"];
      saveSetting({ subMode: order[(order.indexOf(S.subMode) + 1) % 3] });
      e.preventDefault(); e.stopPropagation();
    } else if (e.code === "KeyD") {
      saveSetting({ dub: !S.dub });
      e.preventDefault(); e.stopPropagation();
    }
  }, true);

  chrome.storage.sync.get(DEFAULTS, (stored) => {
    S = { ...DEFAULTS, ...stored };
    document.addEventListener("yt-navigate-finish", onNavigate);
    setInterval(() => { if (getVid() !== st.vid) onNavigate(); }, 1000);
    setInterval(tick, 100);
    onNavigate();
  });
})();
