const DEFAULT_MODEL = "ollama:qwen3:8b";
const ARTICLE_MODEL = "ollama:gemma3:4b"; // best Turkish of the small local models on papers
const QUALITY_MODEL = "ollama:gemma3:12b"; // one paragraph at a time: slower, clearly better
const FIELDS = {
  target: "tr",
  model: DEFAULT_MODEL,
  articleModel: ARTICLE_MODEL,
  articleQualityModel: QUALITY_MODEL,
  refine: false,
  termMode: "hybrid",
  glossary: "",
  voiceEngine: "edge",
  voice: "tr-TR-AhmetNeural",
  elevenVoice: "",
  elevenModel: "eleven_multilingual_v2",
  cloneRef: "speaker",
  ttsRate: 10,
  autoStart: false,
  hideYt: true,
  uiLang: "auto",
};
const I = globalThis.YTT_I18N;
const t = I.t;
const $ = (id) => document.getElementById(id);
const api = (path, opts = {}) =>
  new Promise((resolve, reject) =>
    chrome.runtime.sendMessage({ type: "api", path, ...opts }, (r) => (r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : t("noResponse")))))
  );

let keyInfo = { has_key: false, key_hint: "" };
let ollamaError = "";
let serverOk = false;
let cloneUp = false;

// Header pill shows server state; the note under it explains how to fix a problem (text only, no HTML).
function renderServer(ok, err) {
  serverOk = ok;
  const pill = $("server"), note = $("note");
  const setNote = (msg) => { note.textContent = msg || ""; note.classList.toggle("show", !!msg); };
  if (!ok) {
    pill.className = "pill bad";
    pill.textContent = t("serverOff");
    setNote(/kapalı|off|fetch/i.test(err || "") ? t("serverOffNote") : err);
    return;
  }
  const local = $("model").value.startsWith("ollama:");
  pill.className = "pill ok";
  pill.textContent = t("ready");
  if (local && ollamaError && $("refine").checked) setNote(t("ollamaOffNote"));
  else if (!local && !keyInfo.has_key) setNote(t("needKeyNote"));
  else setNote("");
  $("claudeBox").open = !local && !keyInfo.has_key;
  const engine = $("voiceEngine").value;
  $("engineHint").textContent = engine === "clone" && !cloneUp ? t("cloneMissing") : engine === "elevenlabs" ? t("elevenHint") : "";
  renderEleven();
}

// ElevenLabs: key field until a key is saved, then the account's voices and the quality choice.
let elevenLoaded = false;
async function renderEleven() {
  $("cloneBox").hidden = $("voiceEngine").value !== "clone";
  const on = $("voiceEngine").value === "elevenlabs";
  $("elevenBox").hidden = !on;
  $("edgeVoiceBox").style.visibility = on ? "hidden" : "";
  if (!on) return;
  $("elevenKeyRow").hidden = !!keyInfo.has_eleven;
  $("elevenVoice").disabled = !keyInfo.has_eleven;
  if (!keyInfo.has_eleven || elevenLoaded) return;
  elevenLoaded = true;
  api("/eleven/usage").then((u) => {
    const n = (x) => x.toLocaleString(I.lang === "tr" ? "tr-TR" : "en-US");
    $("elevenCredits").textContent = t("elevenCredits", n(u.left), n(u.limit));
  }).catch(() => {});
  const sel = $("elevenVoice");
  try {
    const list = await api("/voices/elevenlabs");
    const { elevenVoice } = await chrome.storage.sync.get({ elevenVoice: "" });
    sel.textContent = "";
    for (const v of list) {
      const o = document.createElement("option");
      o.value = v.id;
      o.textContent = v.label + (v.gender ? ` · ${v.gender === "Male" ? "♂" : v.gender === "Female" ? "♀" : v.gender}` : "");
      sel.append(o);
    }
    const pick = list.some((v) => v.id === elevenVoice) ? elevenVoice : (list[0] || {}).id;
    if (pick) { sel.value = pick; if (pick !== elevenVoice) chrome.storage.sync.set({ elevenVoice: pick }); }
  } catch (e) {
    elevenLoaded = false;
    $("engineHint").textContent = e.message;
  }
}

async function loadLanguages(selected) {
  const sel = $("target");
  try {
    const list = await api("/languages");
    sel.textContent = "";
    for (const l of list) {
      const o = document.createElement("option");
      o.value = l.code;
      o.textContent = l.native === l.name ? l.native : `${l.native} · ${l.name}`;
      sel.append(o);
    }
  } catch (_) { /* keep the static option */ }
  sel.value = selected;
}

// Voices for the target language; keeps the stored one when it fits, else picks a native voice.
async function loadVoices(target, selected) {
  const sel = $("voice");
  let list = [];
  try { list = await api(`/voices?lang=${encodeURIComponent(target)}`); } catch (_) {}
  sel.textContent = "";
  const native = list.filter((v) => !v.multilingual), multi = list.filter((v) => v.multilingual);
  const add = (group, items) => {
    if (!items.length) return;
    const g = document.createElement("optgroup");
    g.label = group;
    for (const v of items) {
      const o = document.createElement("option");
      o.value = v.id;
      o.textContent = `${v.label.replace(/\s*\(.*\)$/, "")} · ${v.gender === "Male" ? "♂" : "♀"}`;
      g.append(o);
    }
    sel.append(g);
  };
  add(target, native);
  add(t("multilingual"), multi);
  if (![...sel.options].some((o) => o.value === selected)) {
    const pick = native.find((v) => v.gender === "Male") || native[0] || multi[0];
    if (pick) { selected = pick.id; chrome.storage.sync.set({ voice: pick.id }); }
  }
  sel.value = selected;
}

async function loadModels(selected) {
  const group = $("localGroup");
  try {
    const [cfg, models, voice] = await Promise.all([api("/config"), api("/models"), api("/voice/status").catch(() => ({ clone: false }))]);
    keyInfo = cfg;
    ollamaError = models.ollama_error;
    cloneUp = voice.clone;
    group.textContent = "";
    for (const m of models.local) {
      const o = document.createElement("option");
      o.value = m.id;
      const name = m.id.replace("ollama:", "");
      const note = m.id === DEFAULT_MODEL ? t("recommended") : m.size_gb > 7 ? t("tooBig") : t("untested");
      o.textContent = `${name} (${m.size_gb} GB, ${note})`;
      group.append(o);
    }
    if (![...$("model").options].some((o) => o.value === selected)) {
      const o = document.createElement("option");
      o.value = selected;
      o.textContent = `${selected.replace("ollama:", "")} (${t("notInstalled")})`;
      group.append(o);
    }
    $("model").value = selected;
    fillArticleModels(models.local);
    renderServer(true);
  } catch (e) {
    $("model").value = selected;
    renderServer(false, e.message);
  }
}

chrome.storage.sync.get(FIELDS, (s) => {
  I.setLang(s.uiLang);
  I.apply();
  $("ver").textContent = "v" + chrome.runtime.getManifest().version;
  for (const [k, def] of Object.entries(FIELDS)) {
    const input = $(k);
    if (typeof def === "boolean") input.checked = s[k];
    else if (!["model", "articleModel", "articleQualityModel", "target", "voice", "elevenVoice"].includes(k)) input.value = String(s[k]);
    let timer;
    input.addEventListener(input.tagName === "TEXTAREA" ? "input" : "change", () => {
      const value = typeof def === "boolean" ? input.checked : typeof def === "number" ? Number(input.value) : input.value;
      clearTimeout(timer);
      // Debounce the glossary so the page does not restart translation on every keystroke.
      timer = setTimeout(() => chrome.storage.sync.set({ [k]: value }), input.tagName === "TEXTAREA" ? 1200 : 0);
      if (k === "target") loadVoices(value, $("voice").value);
      if (k === "uiLang") { I.setLang(value); I.apply(); renderServer(serverOk); }
      if (["model", "refine", "voiceEngine"].includes(k)) renderServer(serverOk);
    });
  }
  loadLanguages(s.target);
  loadVoices(s.target, s.voice);
  articleSelected = s.articleModel;
  qualitySelected = s.articleQualityModel;
  loadModels(s.model);
});

$("saveEleven").addEventListener("click", async () => {
  const key = $("elevenKey").value.trim();
  if (!key) return;
  $("saveEleven").disabled = true;
  try {
    await api("/config", { method: "POST", body: { eleven_key: key } });
    $("elevenKey").value = "";
    keyInfo = await api("/config");
    renderServer(true);
  } catch (e) {
    $("engineHint").textContent = e.message;
  }
  $("saveEleven").disabled = false;
});

$("saveKey").addEventListener("click", async () => {
  const key = $("key").value.trim();
  if (!key) return;
  try {
    await api("/config", { method: "POST", body: { api_key: key } });
    $("key").value = "";
    keyInfo = await api("/config");
    renderServer(true);
  } catch (e) {
    renderServer(false, e.message);
  }
});

// Vocabulary card: word count, cards due, and a button that opens the review page.
async function renderVocab() {
  const list = await globalThis.YTT_VOCAB.load();
  const due = globalThis.YTT_VOCAB.dueList(list).length;
  $("vocabStats").textContent = t("vocabStats", list.length, due);
  $("vocabHint").style.display = list.length ? "none" : "";
  $("openReview").disabled = !list.length;
}
$("openReview").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("review.html") }));
renderVocab();

// Live translation of the current tab's audio. tabCapture needs this click as the user gesture,
// so the stream id is requested here and handed to the service worker.
async function renderLive() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { liveTab } = await chrome.storage.session.get("liveTab");
  const on = tab && liveTab === tab.id;
  $("liveState").textContent = on ? t("liveOn") : liveTab != null ? t("liveOther") : t("liveOff");
  $("liveBtn").textContent = on ? t("liveStop") : t("liveStart");
  $("liveBtn").onclick = async () => {
    $("liveBtn").disabled = true;
    try {
      if (on) {
        await chrome.runtime.sendMessage({ type: "live-stop" });
      } else {
        if (!serverOk) throw new Error(t("liveServer"));
        const streamId = await new Promise((res, rej) =>
          chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id }, (id) =>
            chrome.runtime.lastError ? rej(new Error(t("liveNoTab"))) : res(id)));
        const r = await chrome.runtime.sendMessage({ type: "live-start", streamId, tabId: tab.id, lang: $("target").value });
        if (!r || !r.ok) throw new Error((r && r.error) || t("liveNoTab"));
      }
      $("liveBtn").disabled = false;
      renderLive();
    } catch (e) {
      $("liveBtn").disabled = false;
      $("liveState").textContent = e.message; // keep the reason visible
    }
  };
}
renderLive();

$("openVoice").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("voice.html") }));

// ------------------------------------------------------------ article translation
let articleSelected = ARTICLE_MODEL;
let qualitySelected = QUALITY_MODEL;
function fillArticleModels(local) {
  fillModelSelect($("articleModel"), local, articleSelected, ARTICLE_MODEL);
  fillModelSelect($("articleQualityModel"), local, qualitySelected, QUALITY_MODEL);
}

function fillModelSelect(sel, local, selected, recommended) {
  sel.textContent = "";
  const g1 = document.createElement("optgroup");
  g1.label = t("localGroup");
  for (const m of local) {
    const o = document.createElement("option");
    o.value = m.id;
    o.textContent = `${m.id.replace("ollama:", "")} (${m.size_gb} GB${m.id === recommended ? ", " + t("recommended") : ""})`;
    g1.append(o);
  }
  const g2 = $("model").querySelector("optgroup:not(#localGroup)").cloneNode(true);
  sel.append(g1, g2);
  if (![...sel.options].some((o) => o.value === selected)) {
    const o = document.createElement("option");
    o.value = selected;
    o.textContent = `${selected.replace("ollama:", "")} (${t("notInstalled")})`;
    g1.append(o);
  }
  sel.value = selected;
}

$("articleBtn").addEventListener("click", async () => {
  const note = (msg) => { $("articleNote").textContent = msg; };
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;
  const url = tab.url || "";
  // arXiv PDF: open the paper's HTML version and start there.
  const ax = url.match(/^https?:\/\/(?:www\.)?arxiv\.org\/pdf\/([^?#]+?)(?:\.pdf)?(?:[?#].*)?$/);
  if (ax) {
    const html = `https://arxiv.org/html/${ax[1]}`;
    await chrome.storage.local.set({ articleAuto: html });
    chrome.tabs.update(tab.id, { url: html });
    window.close();
    return;
  }
  // Other PDFs (Chrome's viewer runs no content scripts): open them in Linvo's reader.
  const reader = () => {
    chrome.tabs.update(tab.id, { url: chrome.runtime.getURL("reader.html") + "?src=" + encodeURIComponent(url) });
    window.close();
  };
  if (/\.pdf($|[?#])/i.test(url) || url.startsWith("file:")) return reader();
  chrome.tabs.sendMessage(tab.id, { type: "article-toggle" }, { frameId: 0 }, (r) => {
    if (!chrome.runtime.lastError && r) return window.close();
    // No content script: a PDF without .pdf in its address, or a page opened before the extension loaded.
    if (/^https?:/i.test(url)) return reader();
    note(t("articleNoPage"));
  });
});
