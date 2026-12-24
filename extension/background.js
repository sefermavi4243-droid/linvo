// All backend traffic goes through the service worker: the extension has host permission for the
// local server, so the YouTube page never talks to localhost directly (no mixed-content / LNA issues).
const API = "http://127.0.0.1:8765";

async function call({ path, method = "GET", body, binary = false }) {
  const res = await fetch(API + path, {
    method,
    headers: { "X-Voxlate": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = j.detail || msg;
    } catch (_) {}
    throw new Error(msg);
  }
  if (binary) {
    const buf = new Uint8Array(await res.arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { b64: btoa(s), type: (res.headers.get("content-type") || "audio/mpeg").split(";")[0] };
  }
  const type = res.headers.get("content-type") || "";
  return type.includes("json") ? res.json() : { text: await res.text() };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type !== "api") return false;
  call(msg)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) =>
      sendResponse({
        ok: false,
        error: e.message === "Failed to fetch" ? "Sunucu kapalı. backend\\start.bat çalıştır." : e.message,
      })
    );
  return true;
});

// ------------------------------------------------------------ live captions for a tab's audio
// The popup gets a tab-capture stream id (needs the user's click); the offscreen document turns it
// into audio and streams it to the server; captions come back here and go to that tab's page.
async function ensureOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: "offscreen.html",
    reasons: ["USER_MEDIA"],
    justification: "Capture the current tab's audio for live captions.",
  });
}

const toTab = (tabId, msg) => chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => {});

async function liveStop() {
  const { liveTab } = await chrome.storage.session.get("liveTab");
  await chrome.storage.session.remove("liveTab");
  if (await chrome.offscreen.hasDocument()) {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "live-stop" }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  if (liveTab != null) toTab(liveTab, { type: "live-off" });
}

async function liveStart({ streamId, tabId, lang }) {
  await liveStop();
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ target: "offscreen", type: "live-start", streamId, tabId, lang });
  if (!r || !r.ok) throw new Error((r && r.error) || "capture failed");
  await chrome.storage.session.set({ liveTab: tabId });
  toTab(tabId, { type: "live-on" });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.type === "live-start") {
    liveStart(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === "live-stop") {
    liveStop().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (msg.type === "live-lang") {
    chrome.runtime.sendMessage({ target: "offscreen", type: "live-lang", lang: msg.lang }).catch(() => {});
    return false;
  }
  if (msg.type === "live-text") {
    toTab(msg.tabId, { type: "live", data: msg.data });
    if (msg.data.type === "closed") liveStop();
    return false;
  }
  return false;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { liveTab } = await chrome.storage.session.get("liveTab");
  if (liveTab === tabId) liveStop();
});
