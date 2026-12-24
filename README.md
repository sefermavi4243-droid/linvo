<p align="center"><img src="extension/icons/icon128.png" width="88" alt=""></p>

<h1 align="center">Tercüman</h1>

<p align="center">Her sitedeki videoları kendi dilinde izle: 40+ dilde anında çift dilli altyazı, videoyla senkron sesli dublaj,<br>
istersen konuşmacının kendi sesiyle. Terim paneli ve özet de var. Bilgisayarında çalışır, abonelik gerekmez.</p>

<p align="center"><a href="#english">English below</a></p>

---

## Özellikler

- **Her sitede:** YouTube, TED, Coursera ve HTML5 video oynatan diğer siteler. YouTube oynatıcıya yerleşir, diğer sitelerde videonun üstünde bir düğme çıkar.
- **40+ hedef dil:** Türkçe, İngilizce, Almanca, İspanyolca, Arapça, Japonca, Çince, Rusça ve diğerleri. Arayüz Türkçe ve İngilizce.
- **Anında altyazı:** videonun tamamı birkaç saniyede çevrilir.
- **Kelime düzeyinde senkron:** YouTube otomatik altyazılarındaki ve Whisper'ın kelime zaman damgaları kullanılır.
- **Saniye saniye dublaj:** ses videonun saatine kilitlidir. Duraklatma, ileri sarma ve hız değişikliğini izler, kayma olursa kendini düzeltir.
- **İki ses motoru:**
  - *Doğal yapay ses (Edge):* her dil için nöral sesler, çok dilli sesler dahil. Hızlıdır, cümle süresine göre yeniden üretilir.
  - *Konuşmacının kendi sesi (Chatterbox Multilingual, MIT):* videodan alınan 10 saniyelik örnekle konuşmacının sesini kopyalar ve 23 dilde konuşturur. NVIDIA ekran kartı gerekir.
- **Kaynak sırası:** sitenin kendi altyazısı, sonra yt-dlp (1000+ site), sonra Whisper large-v3-turbo.
- **Kelimeye tıkla ve açıklamasını gör**, transkript, terim listesi, özet, SRT indir, kısayollar (`Shift+T`, `Shift+D`).

## Kurulum (Windows)

**Gerekenler:** Python 3.11+ ve Google Chrome. İsteğe bağlı: [Ollama](https://ollama.com/download), NVIDIA ekran kartı, ffmpeg (`winget install Gyan.FFmpeg`).

1. Depoyu indir: `git clone https://github.com/sefermavi4243-droid/yt-tercuman.git`
2. `backend\setup.bat` dosyasını çalıştır. Bu tek seferlik kurulumdur.
3. İsteğe bağlı: konuşmacının kendi sesiyle dublaj için `backend\setup-voice.bat` dosyasını çalıştır (~5 GB).
4. `backend\start.bat` dosyasını çalıştır. Sunucu `127.0.0.1:8765` adresinde, ses sunucusu kuruluysa `8766` adresinde açılır.
5. Chrome'da `chrome://extensions` sayfasını aç, **Geliştirici modu**nu aç, **Paketlenmemiş öğe yükle** düğmesine bas ve `extension` klasörünü seç.
6. Bir video aç:
   - YouTube'da çeviri kendiliğinden başlar.
   - Diğer sitelerde fareyi videonun üstüne getir ve sağ üstteki çeviri düğmesine bas. Ya da `Shift+T` kısayolunu kullan.

## Modeller

| Mod | Hız | Kalite | Ücret |
|---|---|---|---|
| Anında çeviri (varsayılan) | Videonun tamamı birkaç saniyede | İyi | Ücretsiz |
| + Claude ile iyileştirme | Arka planda, izlenen yerden başlar | En iyi, terimler tutarlı | Ücretli |
| + Yerel model (Ollama) ile iyileştirme | 20 cümle ≈ 20 sn (RTX 4060) | 8B modellerde taslaktan zayıf | Ücretsiz |

## Gizlilik

- Sunucu yalnızca kendi bilgisayarında (`127.0.0.1`) çalışır.
  - Ona yalnızca eklenti erişebilir: `X-Tercuman` başlığı ve yalnızca `chrome-extension://` kaynaklarına izin veren CORS bunu sağlar.
  - Eklenti her sitede çalışır, ama siz başlatmadıkça hiçbir veri göndermez. YouTube'da otomatik başlatma ayarlardan kapatılabilir.
- Anında çeviri için altyazı metni Google Translate'e gönderilir.
- Claude modeli seçilirse altyazı metni Anthropic API'ye gönderilir.
- Edge sesi seçilirse çevrilmiş metin Microsoft Edge TTS'e gönderilir.
- Ses klonlama tamamen yerelde çalışır.

## Bilinen sınırlar

- Giriş gerektiren ve kendi altyazısını sayfada sunmayan sitelerde (örneğin bazı Vimeo videoları) altyazı alınamaz.
- Ses klonlamanın üretim hızı ekran kartına bağlıdır. Yavaş kartlarda bazı cümleler Edge sesine düşebilir.
- Anında çeviri Google'ın resmi olmayan uç noktasını kullanır.

---

## English

**Tercüman** translates videos on any website:
- **Subtitles:** instant bilingual subtitles in 40+ languages.
- **Dubbing:** synced to the video clock, either with neural Edge voices or with the speaker's own cloned voice (Chatterbox Multilingual, local GPU).
- **Extras:** click-to-explain, transcript, terms, summary and SRT export.

**Setup:** run `backend\setup.bat` (optionally `backend\setup-voice.bat`), then `backend\start.bat`. Load the `extension` folder as an unpacked extension in Chrome.

**Caption sources:** the page's own text tracks first, then yt-dlp (1000+ sites), then local Whisper.

**Privacy:**
- **Google Translate:** caption text is sent for the instant translation.
- **Anthropic:** caption text is sent only if you pick a Claude model.
- **Microsoft Edge TTS:** translated text is sent only if you pick Edge voices.
- **Local server:** everything else stays on your machine (`127.0.0.1`).

## Lisans / License

[MIT](LICENSE). Chatterbox modeli MIT lisanslıdır. Edge TTS ve Google Translate üçüncü taraf hizmetleridir.
