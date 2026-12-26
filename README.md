<p align="center">
  <img src="docs/assets/banner.png" alt="Linvo: instant bilingual subtitles and voice dubbing for videos on any website" width="100%">
</p>

<p align="center">
  <a href="https://github.com/sefermavi4243-droid/linvo/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/sefermavi4243-droid/linvo/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Chrome MV3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776AB?logo=python&logoColor=white">
  <img alt="42 languages" src="https://img.shields.io/badge/languages-42-ff0033">
  <img alt="Runs locally" src="https://img.shields.io/badge/runs-locally-2ea44f">
</p>

<p align="center">
  <b>Watch any video in your language.</b><br>
  Linvo is a Chrome extension with a small local server. It adds instant bilingual subtitles and frame-synced voice dubbing<br>
  to videos on YouTube, TED, Coursera and any other HTML5 player. It can even dub in the speaker's own voice.
</p>

<p align="center">
  <a href="https://sefermavi4243-droid.github.io/linvo/">Website</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#privacy">Privacy</a> ·
  <a href="#türkçe">Türkçe</a>
</p>

<p align="center">
  <img src="docs/assets/demo.gif" alt="Linvo on YouTube: English captions with Turkish translations under them, dubbing switched on from the player menu" width="88%"><br>
  <sub>Recorded on <a href="https://www.youtube.com/watch?v=_T8cn2J13-4">How We Are Going to the Moon</a>, a NASA video in the public domain. NASA does not endorse Linvo.</sub>
</p>

---

## Why Linvo

Most video translators either need a subscription, send everything to a cloud service, or produce subtitles that drift away from the speech. Linvo was built for watching technical talks, lectures and AI research videos in another language:

- **Fast.** The whole video is translated in a few seconds. Subtitles are on screen before the first sentence ends.
- **In sync.** Sentence timing comes from real per-word timestamps, not guesses. Dubbing is locked to the video clock and follows pause, seek and playback speed.
- **Yours.** The server runs on `127.0.0.1`. Use local models with Ollama, or add a Claude API key for the best terminology. No account and no subscription.

## Features

<table>
<tr>
<td width="62%"><img src="docs/assets/player-menu.png" alt="Linvo menu inside the video player with bilingual English and Japanese subtitles"></td>
<td>

**In the player**

- Bilingual or translated-only subtitles in the player's own style
- Switch the target language from the player menu
- Voice dubbing with an adjustable original-audio level
- Text size controls, transcript, term list, summary
- SRT export
- Click any word for a short explanation
- Save words to a spaced-repetition notebook
- Shortcuts: `Shift+T` subtitles, `Shift+D` dubbing

On YouTube the button sits in the player bar. On other sites it appears on the video when you hover.

</td>
</tr>
<tr>
<td>

**In the popup**

- **42 target languages,** including English, Spanish, German, French, Arabic, Hindi, Japanese, Korean, Chinese and Turkish
- **Translation model:** instant draft, optional refinement with a local Ollama model or Claude
- **Three voice engines:**
  - *Neural voices* (Edge TTS), free, native per language
  - *Chatterbox* (MIT, 23 languages) on your GPU: imitate the video's speaker, or your own recorded voice for accent-free dubbing
  - *ElevenLabs* with your own API key, the most natural option (Multilingual v2 or Flash v2.5)
- **Term policy and personal glossary** for consistent technical vocabulary
- **Live translation** of the current tab and the **vocabulary** notebook
- **Interface** in English and Turkish

</td>
<td width="38%"><img src="docs/assets/popup.png" alt="Linvo settings popup"></td>
</tr>
</table>

### Live translation

<p align="center"><img src="docs/assets/live.png" alt="Live captions bar translating a tab's audio from English to Turkish" width="88%"></p>

Translate a live stream, a meeting or any tab that plays audio. Click **Translate this tab** in the popup. Linvo captures the tab's sound, keeps it audible, and streams it to the local server. Whisper transcribes each sentence when the speaker pauses, with a partial line about every 2 seconds while they are still talking.

### Article translation

Translate papers and other long pages in place: arXiv, Wikipedia, journals, documentation, blogs. Click **Translate this page** in the popup or press `Alt+A`. Text on screen is translated first. A Google draft appears at once and the LLM translation replaces it a moment later.

- **Terms stay in English.** Established terms are kept, with a Turkish equivalent in parentheses the first time. The term policy and your glossary apply.
- **Formulas, code, citations and images are kept.** They stay as the page's own elements inside the translated sentence.
- **Three views:** translation only, bilingual (translation under each paragraph) and original.
- **Per paragraph:** hover a paragraph to show its original or to translate it again with a larger model (**Translate better**, `gemma3:12b` by default, set in the popup).
- **Explain a word:** select a word or phrase and click **Explain** for its meaning in this sentence; save it to the vocabulary notebook.
- **Summary and terms:** **Summary** gives a short reading guide (what the paper does, how, the results, key terms). **Terms** lists the terms the translation glossed; click one to jump to it.
- **Export:** download the translation as Markdown, headings kept.
- **PDFs:** on a PDF tab, the popup opens it in Linvo's reader. The server extracts paragraphs and headings in reading order (two-column papers too), drops page headers and footnote marks, and keeps tables and references untranslated. Local files (`file://`) work as well. Scanned PDFs without a text layer cannot be read.
- **arXiv:** an abstract page offers the full HTML paper. On an arXiv PDF, the popup opens the HTML version, which keeps the formulas.
- **Model:** `gemma3:4b` by default (`ollama pull gemma3:4b`). It gave the most fluent Turkish of the small local models we tried, but it still translates some terms now and then; **Translate better** or a Claude model fixes those. Claude models translate best and keep every link and emphasis; with local models they come back wherever their words appear in the translation.

### Vocabulary notebook

<p align="center"><img src="docs/assets/review.png" alt="Flashcard review page with spaced-repetition grading" width="72%"></p>

Click a word in the subtitles, then **Save word**. Linvo keeps the word, its explanation, the sentence, the translation and a link back to the moment in the video. Review with spaced-repetition flashcards (keyboard: `Space`, `1`–`4`) or export everything to Anki as CSV.

### Dubbing that fits

Translated speech is often 30–70 % longer than the original. Linvo fits every line to its time slot in steps:

1. Neural voices are re-synthesised faster. Cloned voices get padding and long pauses trimmed, then a pitch-preserving speed-up of up to 1.3×.
2. If a line still overruns, the translation model writes a shorter version of it and that is spoken instead.
3. The browser absorbs any small remainder.

### Caption sources

Linvo picks the best source available for each video, in this order:

1. **Text tracks** already on the page (HTML5 `<track>`, site players)
2. **yt-dlp** for 1000+ sites, with word-level timestamps from YouTube auto-captions
3. **Whisper large-v3-turbo** on your GPU when a video has no captions at all

## How it works

<p align="center"><img src="docs/assets/architecture.png" alt="Architecture: content script in the browser, FastAPI server for captions, sentences, translation and dubbing, plus Edge TTS, Chatterbox and Ollama or Claude"></p>

- **Sentences.** Caption fragments are regrouped into full sentences using word timings and pauses, so a subtitle never cuts a sentence in half.
- **Translation.** An instant draft covers the whole video first. An optional refinement pass with Ollama or Claude then improves it in the background, starting from where you are watching.
- **Dubbing.** Each sentence is synthesised to fit its time slot: faster synthesis, trimmed pauses, and a shorter line from the model when needed.
- **Live.** Tab audio is captured in an offscreen document and streamed as 16 kHz PCM over a WebSocket to the server, which cuts speech at pauses and runs Whisper on each sentence.
- **Playback.** The client keeps the dub locked to the video. It corrects drift above 0.25 s and adjusts playback rate when needed.

## Quick start

**Requirements:** Windows, Python 3.11+, Google Chrome.<br>
**Optional:** [Ollama](https://ollama.com/download) for local refinement, an NVIDIA GPU for Whisper and voice cloning, and ffmpeg (`winget install Gyan.FFmpeg`).

```bash
git clone https://github.com/sefermavi4243-droid/linvo.git
cd linvo\backend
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

- **Local server.** The server listens on `127.0.0.1` only. Requests need the `X-Linvo` header, and CORS allows only `chrome-extension://` origins.
- **Starts on request.** The extension sends nothing until you start a translation. YouTube auto-start can be turned off.
- **Google Translate.** Caption text is sent for the instant draft.
- **Anthropic.** Caption or page text is sent only if you select a Claude model.
- **Article translation.** Page text is sent to the local server only after you start it; the instant draft sends the paragraphs near the screen to Google.
- **Microsoft Edge TTS.** Translated text is sent only if you use neural voices.
- **ElevenLabs.** Translated text is sent only if you choose the ElevenLabs engine. Your key is stored only in `backend/.env`.
- **Voice cloning, Whisper and live audio.** All run on your machine. Tab audio is captured only after you click **Translate this tab** and stops when you click **Stop** or close the tab.
- **Vocabulary.** Saved words stay in the browser's local extension storage.

The full policy: [sefermavi4243-droid.github.io/linvo/privacy.html](https://sefermavi4243-droid.github.io/linvo/privacy.html).

## Known limitations

- Sites that require a login and do not expose captions on the page (for example some Vimeo videos) cannot be read by yt-dlp.
- Voice-cloning speed depends on your GPU. On slower cards, some sentences fall back to neural voices.
- The instant draft uses Google's unofficial translate endpoint. When it rate-limits (HTTP 429), a second Google endpoint takes over for 10 minutes.
- PDF reader: figures and images are not shown, formulas come through as plain text, and PDFs behind a login cannot be downloaded by the server.

## Project structure

```
extension/      Chrome MV3 extension (content script, popup, service worker, i18n)
backend/        FastAPI server: captions, segmentation, translation, TTS
  live.py           live tab-audio captions (WebSocket /live)
  voice_server.py   optional Chatterbox voice-cloning server on :8766
  tests/            pytest suite
docs/           README images and the HTML sources used to render them
  store/            Chrome Web Store screenshots and promo tiles
site/           landing page and privacy policy, deployed to GitHub Pages
```

The README images are rendered from `docs/src/*.html` with headless Chrome: `powershell docs/src/render.ps1`.

## Development

```bash
# Backend: lint and tests (isolated cache, no keys or network needed)
cd backend
.venv\Scripts\pip install -r requirements-dev.txt
.venv\Scripts\ruff check .
.venv\Scripts\pytest -q

# Extension: lint and tests
npm ci
npm run lint
npm test
```

CI runs both on every push. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

---

## Türkçe

**Linvo**, her sitedeki videoları kendi dilinde izlemen için bir Chrome eklentisi ve yerel sunucudur.

- **42 dilde anında çift dilli altyazı:** videonun tamamı birkaç saniyede çevrilir.
- **Videoyla senkron dublaj:** ücretsiz Edge sesleri, konuşmacının kendi sesi (Chatterbox, yerel GPU) ya da kendi anahtarınla ElevenLabs.
- **Terim paneli ve kişisel sözlük:** mühendislik ve yapay zekâ videoları için tutarlı terimler.
- **Canlı çeviri:** canlı yayın, toplantı ya da sesi olan herhangi bir sekme.
- **Makale çevirisi:** arXiv, Wikipedia, dergiler ve dokümanlar sayfanın içinde çevrilir (`Alt+A`). Terimler İngilizce kalır, formüller ve atıflar korunur. PDF'ler Linvo'nun okuyucusunda açılır. Paragrafı daha büyük modelle yeniden çevirme, kelime açıklama, özet, terim listesi ve Markdown'a aktarma var.
- **Kelime defteri:** aralıklı tekrar kartları ve Anki için CSV.
- **Diğer araçlar:** transkript, özet, SRT indirme, kelimeye tıklayıp açıklama.

**Kurulum:**

1. `backend\setup.bat` dosyasını çalıştır.
2. İsteğe bağlı: konuşmacının sesiyle dublaj için `backend\setup-voice.bat` dosyasını çalıştır.
3. `backend\start.bat` dosyasını çalıştır.
4. Chrome'da `chrome://extensions` sayfasını aç, **Geliştirici modu**nu aç ve **Paketlenmemiş öğe yükle** ile `extension` klasörünü seç.

**Arayüz:** Türkçe ve İngilizce. Dili popup'tan değiştirebilirsin.

## License

[MIT](LICENSE). The Chatterbox model is MIT-licensed. Edge TTS and Google Translate are third-party services with their own terms.
