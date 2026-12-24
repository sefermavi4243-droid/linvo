<p align="center"><img src="extension/icons/icon128.png" width="88" alt=""></p>

<h1 align="center">YT Tercüman</h1>

<p align="center">YouTube videolarını Türkçe izle: anında çift dilli altyazı, videoyla senkron sesli dublaj, terim paneli ve özet.<br>
Mühendislik ve yapay zeka videoları için ayarlandı. Bilgisayarında çalışır, abonelik gerekmez.</p>

---

## Özellikler

- **Anında altyazı:** videonun tamamı 2-7 saniyede Türkçeye çevrilir. 2 saatlik bir video da dahil.
- **Kelime düzeyinde senkron:** YouTube'un otomatik altyazılarındaki kelime zaman damgaları kullanılır. Cümleler gerçek konuşma sınırlarından bölünür.
- **Saniye saniye dublaj:** her cümle Türkçe seslendirilir (Edge TTS, Ahmet veya Emel). Ses, cümlenin süresine sığacak şekilde doğal biçimde hızlandırılır ve videonun saatine kilitlenir. Duraklatma, ileri sarma ve hız değişikliğini izler. Orijinal ses kısılır.
- **Çift dilli görünüm:** İngilizce üstte, Türkçe altta. Sürükleyerek taşı, yazı boyutunu değiştir.
- **Kelimeye tıkla:** İngilizce bir kelimeye tıkla, video durur ve kelime o cümlenin bağlamında Türkçe açıklanır.
- **Panel:** YouTube'un sağ sütununda transkript (satıra tıkla, oraya git), terim listesi ve bölümlere ayrılmış özet.
- **Terim kontrolü:** üç terim politikası (karma, Türkçe, İngilizce) ve kişisel sözlük.
- **Altyazısız videolar:** ses indirilir ve Whisper large-v3-turbo ile yazıya dökülür. Ekran kartı varsa onu kullanır.
- **SRT indir**, önbellek (açtığın video tekrar anında yüklenir), kısayollar: `Shift+T` altyazı modu, `Shift+D` dublaj.

## Nasıl çalışır

```
YouTube sayfası ── content.js (altyazı, dublaj, menü)
      │
background.js ── http://127.0.0.1:8765  (yerel FastAPI sunucusu)
                    ├─ altyazı: youtube-transcript-api → yt-dlp json3 (kelime zamanları) → Whisper
                    ├─ anında çeviri: Google Translate
                    ├─ isteğe bağlı iyileştirme: Ollama (yerel) veya Claude API
                    └─ dublaj: Edge TTS, cümle süresine göre hızlandırılır
```

Dublaj senkronu şöyle sağlanır:
1. Sunucu her cümlenin sesini üretir ve süresini ölçer.
2. Ses cümlenin süresine sığmıyorsa, sunucu sesi TTS tarafında daha hızlı yeniden üretir. Bu yöntemde perde değişmez ve bozulma olmaz.
3. Eklenti her klibi cümle başladığında çalar.
4. İleri sarınca klip, cümlenin içinde doğru yerden başlar.
5. 0,25 saniyeden fazla kayma olursa eklenti sesi düzeltir.

## Kurulum (Windows)

**Gerekenler:** Python 3.11+, Google Chrome. İsteğe bağlı olanlar: [Ollama](https://ollama.com/download) (yerel yapay zeka için) ve bir NVIDIA ekran kartı (Whisper için).

1. Depoyu indir:
   ```
   git clone https://github.com/sefermavi4243-droid/yt-tercuman.git
   ```
2. `backend\setup.bat` dosyasını çalıştır. Bu dosya yalnızca bir kez çalıştırılır. Sanal ortamı ve bağımlılıkları kurar, Ollama yüklüyse `qwen3:8b` modelini indirir.
3. `backend\start.bat` dosyasını çalıştır. Sunucu `127.0.0.1:8765` adresinde açılır. Pencere açık kaldığı sürece çalışır.
4. Chrome'da `chrome://extensions` sayfasını aç ve **Geliştirici modu**nu aç. **Paketlenmemiş öğe yükle**'ye tıkla ve `extension` klasörünü seç.
5. Bir YouTube videosu aç. Altyazılar kendiliğinden gelir. Oynatıcı çubuğundaki çeviri simgesi menüyü açar.

## Modeller

| Mod | Hız | Kalite | Ücret |
|---|---|---|---|
| Anında çeviri (varsayılan) | Videonun tamamı birkaç saniyede | İyi | Ücretsiz |
| + Claude ile iyileştirme | Arka planda, izlediğin yerden başlar | En iyi, terimler tutarlı | Ücretli (1 saatlik video ≈ Sonnet $0,65) |
| + Yerel model ile iyileştirme | 20 cümle ≈ 20 sn (RTX 4060) | 8B modellerde taslaktan zayıf çıktı | Ücretsiz |

Claude API anahtarı eklenti penceresinden girilir. Anahtar yalnızca `backend/.env` dosyasına yazılır.

## Gizlilik

- Sunucu yalnızca kendi bilgisayarında (`127.0.0.1`) çalışır. Yalnızca eklenti erişebilir: her istek `X-Tercuman` başlığı ister ve CORS ayarı yalnızca `chrome-extension://` kaynaklarına izin verir.
- Anında çeviri için videonun altyazı metni Google Translate'e gönderilir. Bu, YouTube'daki herkese açık altyazı metnidir.
- Claude modelini seçersen altyazı metni Anthropic API'ye gönderilir. Dublaj için Türkçe metin Microsoft Edge TTS'e gider.

## Proje yapısı

```
backend/
  app.py          FastAPI sunucusu: iş yöneticisi, dublaj, özet, SRT
  translator.py   anında çeviri, cümle bölme, Ollama ve Claude istemleri
  transcript.py   altyazı kaynakları ve kelime zamanları, Whisper
  setup.bat       tek seferlik kurulum
  start.bat       sunucuyu (ve varsa Ollama'yı) başlatır
extension/
  manifest.json   Chrome MV3
  content.js      altyazı, dublaj motoru, menü, panel
  background.js   sunucuya giden tüm istekler buradan geçer
  popup.html/js   ayarlar penceresi
```

## Bilinen sınırlar

- Anında çeviri Google'ın resmi olmayan uç noktasını kullanır. Erişim kısıtlanırsa sistem yerel modele veya Claude'a geçer.
- Elle yazılmış altyazılarda kelime zamanı yoktur. Bu durumda zamanlama cümle içinde eşit dağıtılarak tahmin edilir.
- Çok hızlı konuşulan bölümlerde dublaj sesi en fazla %60 hızlandırılır. Bu yetmezse cümlenin sonu bir sonraki cümleyle örtüşebilir.

## Lisans

[MIT](LICENSE)
