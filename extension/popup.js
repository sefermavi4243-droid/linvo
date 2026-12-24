const DEFAULT_MODEL = "ollama:qwen3:8b";
const FIELDS = {
  model: DEFAULT_MODEL,
  refine: false,
  termMode: "hybrid",
  glossary: "",
  voice: "tr-TR-AhmetNeural",
  ttsRate: 10,
  autoStart: true,
  hideYt: true,
};
const $ = (id) => document.getElementById(id);
const api = (path, opts = {}) =>
  new Promise((resolve, reject) =>
    chrome.runtime.sendMessage({ type: "api", path, ...opts }, (r) => (r && r.ok ? resolve(r.data) : reject(new Error(r ? r.error : "yanıt yok"))))
  );

let keyInfo = { has_key: false, key_hint: "" };
let ollamaError = "";

// Header pill shows server state; the note under it explains how to fix a problem (text only, no HTML).
function renderServer(ok, err) {
  const pill = $("server"), note = $("note");
  const setNote = (msg) => { note.textContent = msg || ""; note.classList.toggle("show", !!msg); };
  if (!ok) {
    pill.className = "pill bad";
    pill.textContent = "Sunucu kapalı";
    setNote(/kapalı|fetch/i.test(err) ? "Çeviri sunucusu çalışmıyor. backend\\start.bat dosyasını çalıştır." : err);
    return;
  }
  const local = $("model").value.startsWith("ollama:");
  pill.className = "pill ok";
  pill.textContent = "Hazır";
  if (local && ollamaError) setNote("Ollama kapalı. Anında çeviri çalışır; yapay zeka iyileştirme ve özet için 'ollama serve' çalıştır.");
  else if (!local && !keyInfo.has_key) setNote("Claude modeli için aşağıdan API anahtarı gir.");
  else setNote("");
  $("claudeBox").open = !local && !keyInfo.has_key;
}

$("ver").textContent = "v" + chrome.runtime.getManifest().version;

async function loadModels(selected) {
  const group = $("localGroup");
  try {
    const [cfg, models] = await Promise.all([api("/config"), api("/models")]);
    keyInfo = cfg;
    ollamaError = models.ollama_error;
    group.textContent = "";
    for (const m of models.local) {
      const o = document.createElement("option");
      o.value = m.id;
      const name = m.id.replace("ollama:", "");
      const note = m.id === DEFAULT_MODEL ? "önerilen" : m.size_gb > 7 ? "8 GB GPU'ya sığmaz, yavaş" : "denenmedi";
      o.textContent = `${name} (${m.size_gb} GB, ${note})`;
      group.append(o);
    }
    if (![...$("model").options].some((o) => o.value === selected)) {
      const o = document.createElement("option");
      o.value = selected;
      o.textContent = selected.replace("ollama:", "") + " (yüklü değil)";
      group.append(o);
    }
    $("model").value = selected;
    renderServer(true);
  } catch (e) {
    renderServer(false, e.message);
  }
}

chrome.storage.sync.get(FIELDS, (s) => {
  for (const [k, def] of Object.entries(FIELDS)) {
    const input = $(k);
    if (typeof def === "boolean") input.checked = s[k];
    else if (k !== "model") input.value = String(s[k]);
    let t;
    input.addEventListener(input.tagName === "TEXTAREA" ? "input" : "change", () => {
      const value = typeof def === "boolean" ? input.checked : typeof def === "number" ? Number(input.value) : input.value;
      clearTimeout(t);
      // Debounce the glossary so the page does not restart translation on every keystroke.
      t = setTimeout(() => chrome.storage.sync.set({ [k]: value }), input.tagName === "TEXTAREA" ? 1200 : 0);
      if (k === "model") renderServer(true);
    });
  }
  loadModels(s.model);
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
