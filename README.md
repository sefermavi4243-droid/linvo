<p align="center">
  <img src="docs/assets/banner.png" alt="Voxlate: instant bilingual subtitles and voice dubbing for videos on any website" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white">
  <img alt="42 languages" src="https://img.shields.io/badge/languages-42-ff0033">
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-locally-2ea44f">
</p>

<p align="center">
  <b>Watch any video in your language.</b><br>
  Voxlate is a Chrome extension with a small local server. It adds instant bilingual subtitles and frame-synced voice dubbing<br>
  to videos on YouTube, TED, Coursera and any other HTML5 player. It can even dub in the speaker's own voice.
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#türkçe">Türkçe</a>
</p>

---

## Why Voxlate

Most video translators either need a subscription, send everything to a cloud service, or produce subtitles that drift away from the speech. Voxlate was built for watching technical talks, lectures and AI research videos in another language:

- **Fast.** The whole video is translated in a few seconds. Subtitles are on screen before the first sentence ends.
- **In sync.** Sentence timing comes from real per-word timestamps, not guesses. Dubbing is locked to the video clock and follows pause, seek and playback speed.
- **Yours.** The server runs on `127.0.0.1`. Use local models with Ollama, or add a Claude API key for the best terminology. No account and no subscription.

## Features

<table>
<tr>
<td width="62%"><img src="docs/assets/player-menu.png" alt="Voxlate menu inside the video player with bilingual English and Japanese subtitles"></td>
<td>

**In the player**

- Bilingual or translated-only subtitles in the player's own style
- Switch the target language from the player menu
- Voice dubbing with an adjustable original-audio level
- Text size controls, transcript, term list, summary
- SRT export
- Click any word for a short explanation
- Shortcuts: `Shift+T` subtitles, `Shift+D` dubbing

On YouTube the button sits in the player bar. On other sites it appears on the video when you hover.

</td>
</tr>
<tr>
<td>

**In the popup**

- **42 target languages,** including English, Spanish, German, French, Arabic, Hindi, Japanese, Korean, Chinese and Turkish
- **Translation model:** instant draft, optional refinement with a local Ollama model or Claude
- **Two voice engines:**
  - *Neural voices* (Edge TTS), native per language
  - *Speaker's own voice* (Chatterbox Multilingual, MIT, 23 languages) on your GPU
- **Term policy and personal glossary** for consistent technical vocabulary
- **Interface** in English and Turkish

</td>
<td width="38%"><img src="docs/assets/popup.png" alt="Voxlate settings popup"></td>
</tr>
</table>

### Caption sources

Voxlate picks the best source available for each video, in this order:

1. **Text tracks** already on the page (HTML5 `<track>`, site players)
2. **yt-dlp** for 1000+ sites, with word-level timestamps from YouTube auto-captions
3. **Whisper large-v3-turbo** on your GPU when a video has no captions at all

## How it works

<p align="center"><img src="docs/assets/architecture.png" alt="Architecture: content script in the browser, FastAPI server for captions, sentences, translation and dubbing, plus Edge TTS, Chatterbox and Ollama or Claude"></p>

- **Sentences.** Caption fragments are regrouped into full sentences using word timings and pauses, so a subtitle never cuts a sentence in half.
- **Translation.** An instant draft covers the whole video first. An optional refinement pass with Ollama or Claude then improves it in the background, starting from where you are watching.
- **Dubbing.** Each sentence is synthesised to fit its time slot. If a line runs long, it is re-synthesised faster rather than cut off.
- **Playback.** The client keeps the dub locked to the video. It corrects drift above 0.25 s and adjusts playback rate when needed.

## Quick start

**Requirements:** Windows, Python 3.11+, Google Chrome.<br>
**Optional:** [Ollama](https://ollama.com/download) for local refinement, an NVIDIA GPU for Whisper and voice cloning, and ffmpeg (`winget install Gyan.FFmpeg`).

```bash
git clone https://github.com/sefermavi4243-droid/voxlate.git
cd voxlate\backend
setup.bat          # one-time install
setup-voice.bat    # optional: speaker-voice dubbing (~5 GB, NVIDIA GPU)
start.bat          # starts the server on 127.0.0.1:8765
```

Then load the extension:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose the `extension` folder.
3. Open a video. On YouTube, translation starts by itself. On other sites, hover the video and click the translate button, or press `Shift+T`.

## Models

| Mode | Speed | Quality | Cost |
|---|---|---|---|
| Instant draft (default) | Whole video in a few seconds | Good | Free |
| + Claude refinement | Background, nearest the playhead first | Best, consistent terms | Paid API |
| + Local refinement (Ollama `qwen3:8b`) | ~20 sentences per 20 s on an RTX 4060 | 8B models are often not better than the draft | Free |

## Privacy

- **Local server.** The server listens on `127.0.0.1` only. Requests need the `X-Voxlate` header, and CORS allows only `chrome-extension://` origins.
- **Starts on request.** The extension sends nothing until you start a translation. YouTube auto-start can be turned off.
- **Google Translate.** Caption text is sent for the instant draft.
- **Anthropic.** Caption text is sent only if you select a Claude model.
- **Microsoft Edge TTS.** Translated text is sent only if you use neural voices.
- **Voice cloning and Whisper.** Both run fully on your machine.

## Known limitations

- Sites that require a login and do not expose captions on the page (for example some Vimeo videos) cannot be read by yt-dlp.
- Voice-cloning speed depends on your GPU. On slower cards, some sentences fall back to neural voices.
- The instant draft uses Google's unofficial translate endpoint.

## Project structure

```
extension/      Chrome MV3 extension (content script, popup, service worker, i18n)
backend/        FastAPI server: captions, segmentation, translation, TTS
  voice_server.py   optional Chatterbox voice-cloning server on :8766
docs/           README images and the HTML sources used to render them
```

The README images are rendered from `docs/src/*.html` with headless Chrome: `powershell docs/src/render.ps1`.

---

## Türkçe

**Voxlate**, her sitedeki videoları kendi dilinde izlemen için bir Chrome eklentisi ve yerel sunucudur.

- **42 dilde anında çift dilli altyazı:** videonun tamamı birkaç saniyede çevrilir.
- **Videoyla senkron dublaj:** doğal Edge sesleriyle ya da konuşmacının kendi sesiyle (Chatterbox, yerel GPU).
- **Terim paneli ve kişisel sözlük:** mühendislik ve yapay zekâ videoları için tutarlı terimler.
- **Diğer araçlar:** transkript, özet, SRT indirme, kelimeye tıklayıp açıklama.

**Kurulum:**

1. `backend\setup.bat` dosyasını çalıştır.
2. İsteğe bağlı: konuşmacının sesiyle dublaj için `backend\setup-voice.bat` dosyasını çalıştır.
3. `backend\start.bat` dosyasını çalıştır.
4. Chrome'da `chrome://extensions` sayfasını aç, **Geliştirici modu**nu aç ve **Paketlenmemiş öğe yükle** ile `extension` klasörünü seç.

**Arayüz:** Türkçe ve İngilizce. Dili popup'tan değiştirebilirsin.

## License

[MIT](LICENSE). The Chatterbox model is MIT-licensed. Edge TTS and Google Translate are third-party services with their own terms.
