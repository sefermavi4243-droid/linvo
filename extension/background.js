// All backend traffic goes through the service worker: the extension has host permission for the
// local server, so the YouTube page never talks to localhost directly (no mixed-content / LNA issues).
const API = "http://127.0.0.1:8765";

async function call({ path, method = "GET", body, binary = false }) {
  const res = await fetch(API + path, {
    method,
    headers: { "X-Tercuman": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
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
