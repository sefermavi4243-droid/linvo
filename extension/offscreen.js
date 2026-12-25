// Offscreen document: holds the captured tab audio, keeps it audible, and streams it to the local
// server for live captions. Started and stopped by the service worker (background.js).
const LIVE_URL = "ws://127.0.0.1:8765/live";
let session = null;

function post(tabId, data) {
  chrome.runtime.sendMessage({ type: "live-text", tabId, data });
}

async function start({ streamId, tabId, lang }) {
  stopCapture();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: "tab", chromeMediaSourceId: streamId } },
    video: false,
  });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  src.connect(ctx.destination); // capturing a tab mutes it; play it back so the user still hears it
  await ctx.audioWorklet.addModule("live-worklet.js");
  const pcm = new AudioWorkletNode(ctx, "pcm16");
  const sink = ctx.createGain();
  sink.gain.value = 0; // the worklet only runs while connected to the output graph
  src.connect(pcm).connect(sink).connect(ctx.destination);

  const ws = new WebSocket(LIVE_URL);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => ws.send(JSON.stringify({ target: lang }));
  ws.onmessage = (e) => post(tabId, JSON.parse(e.data));
  ws.onerror = () => post(tabId, { type: "closed", message: "server" });
  ws.onclose = () => { if (session && session.ws === ws) post(tabId, { type: "closed" }); };
  pcm.port.onmessage = (e) => { if (ws.readyState === WebSocket.OPEN) ws.send(e.data); };

  // The tab's own audio track ends when the tab is closed or navigates to another origin.
  stream.getAudioTracks().forEach((t) => (t.onended = () => post(tabId, { type: "closed" })));
  session = { stream, ctx, ws, tabId };
}

function stopCapture() {
  if (!session) return;
  const { stream, ctx, ws } = session;
  session = null;
  try { ws.close(); } catch (_) {}
  stream.getTracks().forEach((t) => t.stop());
  ctx.close().catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== "offscreen") return false;
  if (msg.type === "live-start") {
    start(msg).then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (msg.type === "live-stop") stopCapture();
  if (msg.type === "live-lang" && session && session.ws.readyState === WebSocket.OPEN) {
    session.ws.send(JSON.stringify({ target: msg.lang }));
  }
  sendResponse({ ok: true });
  return false;
});
