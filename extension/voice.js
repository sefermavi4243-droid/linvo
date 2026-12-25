// Custom dubbing voice: record ~10 s with the microphone or pick a file. The server trims it and
// keeps it as the reference Chatterbox imitates (engine "clone", voice source "custom").
// Only use your own voice or one you have permission to use.
const API = "http://127.0.0.1:8765";
const I = globalThis.YTT_I18N;
const t = I.t;
const $ = (id) => document.getElementById(id);
const MAX_S = 12;

function showStatus(msg, kind = "") {
  $("status").textContent = msg || "";
  $("status").className = "status " + kind;
}

async function loadCurrent() {
  try {
    const info = await (await fetch(API + "/voice/ref", { headers: { "X-Voxlate": "1" } })).json();
    $("none").hidden = info.exists;
    $("current").hidden = !info.exists;
    if (info.exists) {
      const blob = await (await fetch(API + "/voice/ref/audio", { headers: { "X-Voxlate": "1" } })).blob();
      $("current").src = URL.createObjectURL(blob);
    }
  } catch (_) {
    showStatus(t("serverDown"), "bad");
  }
}

async function upload(blob) {
  showStatus(t("voiceSaving"));
  try {
    const r = await fetch(API + "/voice/ref", { method: "POST", headers: { "X-Voxlate": "1" }, body: blob });
    const j = await r.json();
    if (!r.ok) throw new Error(j.detail || `HTTP ${r.status}`);
    showStatus(t("voiceSaved", j.seconds), "ok");
    chrome.storage.sync.set({ voiceEngine: "clone", cloneRef: "custom" });
    loadCurrent();
  } catch (e) {
    showStatus(e.message === "Failed to fetch" ? t("serverDown") : e.message, "bad");
  }
}

let rec = null;

async function startRecording() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (_) {
    showStatus(t("voiceMicDenied"), "bad");
    return;
  }
  const chunks = [];
  const mr = new MediaRecorder(stream);
  const ctx = new AudioContext();
  const an = ctx.createAnalyser();
  an.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const t0 = performance.now();
  rec = { mr, stream, ctx };
  mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  mr.onstop = () => {
    stream.getTracks().forEach((tr) => tr.stop());
    ctx.close();
    $("rec").textContent = t("voiceStart");
    $("rec").classList.remove("rec");
    $("level").style.width = "0";
    rec = null;
    upload(new Blob(chunks, { type: mr.mimeType }));
  };
  mr.start();
  $("rec").textContent = t("voiceStop");
  $("rec").classList.add("rec");
  showStatus("");
  const tick = () => {
    if (!rec) return;
    const s = (performance.now() - t0) / 1000;
    an.getFloatTimeDomainData(buf);
    const rms = Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length);
    $("level").style.width = Math.min(100, rms * 400) + "%";
    $("time").textContent = `0:${String(Math.floor(s)).padStart(2, "0")} / 0:${MAX_S}`;
    if (s >= MAX_S) mr.stop();
    else requestAnimationFrame(tick);
  };
  tick();
}

$("rec").addEventListener("click", () => (rec ? rec.mr.stop() : startRecording()));
$("file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) upload(f);
  e.target.value = "";
});

chrome.storage.sync.get({ uiLang: "auto", target: "tr" }, (s) => {
  I.setLang(s.uiLang);
  I.apply();
  document.title = "Voxlate · " + t("voiceTitle");
  // A passage in the target language: the voice is cloned best from the language it will speak.
  $("script").textContent = t(s.target === "tr" ? "voiceScriptTr" : "voiceScriptEn");
  loadCurrent();
});
