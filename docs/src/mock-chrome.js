// Minimal chrome.* stand-in so the real popup.html / content.css can be rendered for README screenshots.
window.MOCK_SETTINGS = Object.assign({
  target: "es", model: "ollama:qwen3:8b", refine: true, termMode: "hybrid",
  glossary: "overfitting = sobreajuste\ninference = inferencia", voiceEngine: "clone",
  voice: "es-ES-AlvaroNeural", ttsRate: 10, autoStart: false, hideYt: true, uiLang: "en", cloneRef: "custom",
}, window.MOCK_SETTINGS || {});

window.chrome = {
  runtime: {
    getManifest: () => ({ version: "2.2.0" }),
    getURL: (p) => p,
    sendMessage(msg, cb) {
      const p = msg.path.split("?")[0];
      const data = {
        "/languages": window.MOCK_LANGS,
        "/voices": window.MOCK_VOICES,
        "/config": { has_key: false, key_hint: "", default_model: "claude-opus-5-5" },
        "/models": { local: [{ id: "ollama:qwen3:8b", size_gb: 5.2 }], ollama_error: "" },
        "/voice/status": { clone: true },
        "/voice/ref": { exists: true, seconds: 10.5 },
        "/eleven/usage": null,
      }[p];
      setTimeout(() => cb({ ok: true, data }), 0);
    },
  },
  storage: {
    sync: {
      get: (defaults, cb) => cb(Object.assign({}, defaults, window.MOCK_SETTINGS)),
      set: () => Promise.resolve(),
    },
    local: {
      get: (defaults, cb) => cb(Object.assign({}, defaults, { vocab: window.MOCK_VOCAB || [] })),
      set: (obj, cb) => { if (obj.vocab) window.MOCK_VOCAB = obj.vocab; cb && cb(); },
    },
    onChanged: { addListener() {} },
  },
  tabs: { create() {}, query: async () => [{ id: 1, url: "https://example.org/" }] },
};
