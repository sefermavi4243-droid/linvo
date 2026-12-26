# Changelog

All notable changes to Linvo. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [2.6.0] - 2026-12-26

### Added
- Article toolbar: **Summary** (a short reading guide to the paper), **Terms** (glossed terms, click to jump) and Markdown export.
- Per paragraph: show the original in place, or **Translate better** with a larger model (`gemma3:12b` by default, set in the popup).
- Select a word or phrase in an article to explain it in context and save it to the vocabulary notebook.
- Content added to the page later (lazy sections, single-page apps) is translated as it appears.
- Failed paragraphs can be retried from the toolbar.

### Fixed
- PDF: words split by justified spacing ("trans former") come out whole; real hyphens at line ends are kept (ResNet-34); authors are no longer translated.
- Terms that should stay in English are listed to the model for each batch, so small local models keep them more often.
- A block the model left half in English is retried and not cached.
- Prompt fixes now reach articles translated before (the cache key carries the prompt version).
- A missing Ollama model shows the `ollama pull` command to run.
- The summary and word explanations follow the selected language.

## [2.5.0] - 2026-12-26

### Added
- PDF reader: on a PDF tab the popup opens it as a readable article and translates it. Paragraphs and headings come out in reading order, two-column papers included; page headers, footnote marks and figure labels are dropped; tables and references stay untranslated. Works with local `file://` PDFs.

## [2.4.0] - 2026-12-26

### Added
- Article translation: any web page (arXiv, Wikipedia, journals, docs) is translated in place from the popup or with `Alt+A`. Text on screen comes first; a Google draft shows at once and the LLM translation replaces it.
- Established terms stay in English with a Turkish equivalent the first time; formulas, code, citations and images are kept as the page's own elements.
- Translation, bilingual and original views; finished paragraphs are cached on disk.
- arXiv: the full HTML paper from an abstract page, and the popup opens the HTML version of an arXiv PDF.
- Article model setting, `gemma3:4b` by default.

### Fixed
- Links and bold/italic words come back in the translated view with local models, wherever their words appear in the translation.
- Google draft: a second endpoint takes over for 10 minutes when the first answers 429.
- Acronyms (NLP, RNN, LLM) stay as they are instead of becoming Turkish acronyms.

### Changed
- The extension asks for `activeTab` so the popup can see whether the open tab is a PDF.

## [2.3.1] - 2026-12-25

### Fixed
- Dubbed voice no longer races: lines are sped up at most about 1.15x in total (was up to 1.6x). A line that is still long is shortened by the model, or allowed to finish up to 1.2 s into the next one.
- Dubbing no longer waits on the model: shortening runs in the background and upcoming long lines are shortened ahead of the playhead.
- Faster Edge dubbing: the speaking rate is guessed from the line length, so most lines are made in one pass.
- Voice cloning after a seek: the line nearest the playhead is made first and lines already passed are skipped.
- Local models now really shorten dubbing lines (a word limit instead of a percentage).

## [2.3.0] - 2026-12-25

### Changed
- Renamed from Voxlate to Linvo: extension name, interface, server, header (`X-Linvo`), repository and website.
- New landing page and privacy policy at https://sefermavi4243-droid.github.io/linvo/.
- README images render over our own sample slide instead of third-party video frames; demo GIF recorded on a public-domain NASA video.

## [2.2.0] - 2026-12-25

### Added
- Custom dubbing voice: record 10 seconds or upload a file on the new voice page; Chatterbox speaks in that voice with no accent.
- Voice source choice for Chatterbox: the video's speaker or your custom voice.
- ElevenLabs credits left are shown in the popup.
- Test suites: pytest for the backend (API, voice upload, clone fitting, live captions, text helpers) and `node --test` for the extension (i18n coverage, manifest, spaced repetition).
- GitHub Actions CI: lint and tests on every push and pull request.

### Changed
- Translation and dubbing never start on their own; start them from the player button or `Shift+T`. Earlier auto-start settings are switched off once.
- Backend, voice server and Ollama run at below-normal CPU priority.
- Ollama frees the GPU 2 minutes after the last request; Whisper and Chatterbox unload after 3 idle minutes (`YTT_IDLE_UNLOAD`).
- Only one local model is loaded on the GPU at a time; idle Ollama models are unloaded before voice cloning.
- Cache and key-file locations can be overridden with `YTT_CACHE_DIR` and `YTT_ENV_FILE`.

### Fixed
- The PC stuttering while dubbing: models no longer pile up in an 8 GB GPU.
- Voice upload no longer blocks the server while ffmpeg runs.
- A re-recorded custom voice is picked up without restarting the voice server.
- Extension functions named `stop`, `status` and `when` no longer shadow browser globals.

## [2.1.0] - 2026-12-24

### Added
- Live translation of any tab's audio (streams, meetings) with a caption bar on the page.
- Vocabulary notebook with spaced-repetition review and Anki CSV export.
- ElevenLabs voice engine with slot fitting, cached lines and Edge fallback.
- English README with banner, screenshots and architecture diagram.

### Changed
- Renamed to Voxlate.
- Cloned lines fit their slot: pauses trimmed, tempo raised up to 1.3x, then a shorter line from the model.

### Fixed
- English uppercase labels were Turkish-cased in the popup.
- LIVE badge contrast now meets WCAG AA.

## [2.0.0] - 2026-12-24

First public release.

[2.6.0]: https://github.com/sefermavi4243-droid/linvo/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/sefermavi4243-droid/linvo/compare/v2.4.0...v2.5.0
[2.4.0]: https://github.com/sefermavi4243-droid/linvo/compare/v2.3.1...v2.4.0
[2.3.1]: https://github.com/sefermavi4243-droid/linvo/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/sefermavi4243-droid/linvo/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/sefermavi4243-droid/linvo/compare/v2.0.0...v2.2.0
[2.0.0]: https://github.com/sefermavi4243-droid/linvo/releases/tag/v2.0.0
