# HookRelay - Öğrenme Rehberi

Bu doküman, projeyi sadece çalıştırmanız için değil, **neden böyle tasarlandığını** anlatıp
mülakatta savunabilmeniz için yazıldı.

## 1. Projedeki temel kavramlar

### Webhook mimarisi ve at-least-once teslimat
Webhook, bir sistemin başka bir sisteme HTTP isteğiyle "olay oldu" haberi vermesidir. Ağ güvenilmez
olduğu için iki seçenek vardır: *at-most-once* (kaybolabilir) veya *at-least-once* (birden fazla
gelebilir). Webhook servisleri neredeyse her zaman **at-least-once** seçer; çünkü olay kaybetmek,
tekrar almaktan daha pahalıdır. Bedeli: alıcı **idempotent** olmalıdır. Bu yüzden her istekte
`x-hookrelay-delivery-id` başlığı gönderilir ve tüm denemelerde aynı kalır.

### HMAC imzalama ve replay saldırısı
Alıcı, isteği gerçekten bizim gönderdiğimizi nasıl bilir? Ortak bir gizli anahtarla
`HMAC-SHA256(secret, "<timestamp>.<body>")` hesaplanır. Zaman damgası imzalanan metnin **içindedir**;
saldırgan eski bir isteği yakalayıp yeni zaman damgasıyla tekrar gönderemez. Alıcı ayrıca zaman
damgasının belirli bir pencerede (varsayılan 5 dk) olduğunu kontrol eder.
Karşılaştırma `timingSafeEqual` ile yapılır: `===` ilk farklı baytta durduğu için yanıt süresinden
imza tahmin edilebilir (timing attack).

### Üstel geri çekilme ve jitter
Çöken bir alıcıya her saniye istek yağdırmak onu daha da zora sokar. Bekleme süresi her başarısızlıkta
katlanır (`1s, 2s, 4s...`), `maxMs` ile sınırlanır. **Jitter** ise binlerce teslimatın aynı anda
yeniden denemesini (thundering herd) engeller. Burada "equal jitter" kullanıldı:
`gecikme = tavan/2 + rastgele * tavan/2`. Yarısı deterministik olduğu için gerçekten geri çekilir.

### Idempotency anahtarları
Ağ hatası yüzünden istemci `POST /events` isteğini tekrar gönderebilir. `Idempotency-Key` başlığı
sayesinde aynı olay ikinci kez oluşturulmaz. Anahtar farklı bir gövdeyle tekrar kullanılırsa
(muhtemelen istemci hatası) `409` döneriz; bunun için gövdenin SHA-256 "parmak izi" saklanır.

### Dead-letter queue (DLQ)
Sonsuza dek denemek kaynak israfıdır. Deneme sınırı aşılınca (veya kalıcı hata alınınca) teslimat
`dead` durumuna alınır; silinmez. Operatör sorunu çözdükten sonra `replay` ile yeniden kuyruğa alır.
Deneme geçmişi korunur, sadece o döngünün sayacı sıfırlanır.

### Katmanlı mimari ve bağımlılık enjeksiyonu
`route -> service -> repository -> collection`. Her katman yalnızca bir alttakini bilir.
`src/runtime.js` "composition root"tur: somut sınıflar yalnızca orada birbirine bağlanır. Saat,
zamanlayıcı, HTTP istemcisi, rastgelelik ve logger **dışarıdan verilir**; bu sayede testlerde sahte
sürümleri takılır.

### İstemci hatası ile sunucu hatasını ayırmak
Hata zarfı yalnızca `AppError` türevlerini (4xx) anlamlı kodlarla döner; bunun dışındaki her istisna
`500` sayılır ve loga "unhandled error" olarak düşer. Bu ayrım kritiktir: istemcinin yaptığı bir
hata (ör. bozuk URL) yanlışlıkla `500` dönerse alarmlar yanlış çalar ve gerçek hatalar gürültüde
kaybolur. Örnek gerçek hata: `decodeURIComponent('%E0%A4%A')` bir `URIError` fırlatır. Bunu yakalamayan
yönlendirici, `GET /subscribers/%FF` isteğine `500` dönüyordu. Artık `decodePathParam` bunu
`400 bad_request`'e çevirir (`test/routing.test.js`). Ders: **dış dünyadan gelen her girdinin
dönüştürme adımı (parse, decode, JSON.parse...) fırlatabilir; hangi hata türünü hangi HTTP koduna
çevirdiğinizi bilinçli seçin.**

## 2. Mimari kararlar ve nedenleri

| Karar | Neden |
|---|---|
| Sıfır bağımlılık | Kurulum yok, güvenlik yüzeyi küçük; `node:http`, `fetch`, `node:test` yeterli. |
| `Collection` arayüzü (get/put/delete/list/close) | Depolama değiştirilebilir (bellek, JSONL, SQLite). Repository'ler arayüzü `assertCollection` ile doğrular. |
| JSONL = ekleme-yalnız (append-only) log + açılışta compaction | Yazma basit ve hızlı; log büyümez; `rename` atomik olduğu için compaction sırasında çökme veriyi bozmaz. |
| Son satırdaki bozuk JSON tolere edilir, ortadaki edilmez | Yarım yazılmış son satır çökme belirtisidir (normal); ortadaki bozulma gerçek veri bozulmasıdır, sessiz geçilmemeli. |
| Teslimat "claim" işlemi senkron | `await` öncesi `in_flight` yapılınca iki `processDue` çağrısı aynı teslimatı alamaz (JS tek iş parçacıklı). |
| Açılışta `in_flight` -> `pending` | İşlem çökerse teslimat kaybolmaz (at-least-once). |
| Yazma sırası: event -> deliveries -> idempotency kaydı | Çökme olursa en kötü ihtimalle *tekrar* olur, *kayıp* olmaz. |
| 408/429 yeniden denenir, diğer 4xx kalıcı | 4xx genelde "isteğin yanlış" demektir; ama 408/429 geçici durumu anlatır. |
| `redirect: 'manual'` | İmzalı isteğin başka bir hosta yönlendirilmesini engeller. |
| Gövde limiti aşılınca akışı boşaltıp 413 dönmek | Soketi yok etmek istemcinin yanıtı görmesini engeller (connection reset). |
| Yol parametresi çözme tek yardımcıda (`decodePathParam`), bozuk kodlama -> 400 | `decodeURIComponent` fırlatır; yakalanmazsa istemci hatası `500` olarak görünür. |
| `stop()` uçuştaki istekleri bekler | Graceful shutdown: yarım kayıt ve kayıp teslimat olmaz. |
| Sırrı yalnızca oluşturma yanıtında göstermek | Listeleme/GET ile sızmasın; sırlar parola gibi ele alınır. |

## 3. Kodda nereye bakılmalı?

- İmza ve doğrulama: `src/signature.js` (`computeSignature`, `verifySignature`)
- Backoff matematiği: `src/backoff.js`
- Deneme sonucu -> durum kararı: `src/services/delivery-worker.js`, `#recordResult`
- Worker döngüsü ve graceful stop: `delivery-worker.js`, `start`, `#tick`, `stop`
- HTTP sınıflandırma ve timeout: `src/http-client.js`, `classifyStatus`, `sendWebhook`
- Idempotency: `src/services/event-service.js`, `ingest`
- Depolama: `src/storage/jsonl-collection.js` (`#load`, `#compact`, `put`)
- Bileşenleri bağlama: `src/runtime.js`
- Router, yol parametresi çözme ve hata zarfı: `src/app.js` (`resolveRoute`, `decodePathParam`, `toErrorResponse`)
- Sahte saat/zamanlayıcı: `testkit/fake-clock.js`; sahte alıcı: `testkit/receiver.js`
- Entegrasyon testleri: `test/api.test.js` (retry, DLQ, replay, shutdown); yönlendirme uç durumları: `test/routing.test.js`

## 4. Alıştırmalar (kolaydan zora)

1. **(Kolay)** `GET /subscribers` yanıtına `?active=true` filtresi ekleyin. Önce `validation.js`
   içinde sorgu doğrulamasını, sonra `api.test.js` içinde bir test yazın.
2. **(Kolay-Orta)** Yeni bir `X-HookRelay-Attempt` başlığı ekleyin (kaçıncı deneme olduğunu
   göstersin). `worker.test.js` içinde başlığın 1, 2, 3... arttığını doğrulayan bir test yazın.
3. **(Orta)** Deneme sayısı aşılan teslimatlar için `deadLetteredAt` alanını ekleyin ve
   `GET /dead-letters` sonuçlarını bu alana göre sıralayın. Replay'de alan ne olmalı? Tartışın.
4. **(Orta)** `test/routing.test.js` dosyasına, `?limit=%FF` gibi bozuk kodlanmış sorgu
   parametrelerinin nasıl davrandığını inceleyen bir test ekleyin (ipucu: `URLSearchParams` bozuk
   dizileri fırlatmadan nasıl işler?).
5. **(Zor)** Abone başına **devre kesici** (circuit breaker) ekleyin: art arda N başarısızlıktan sonra
   abone `open` olur, süre dolana kadar o aboneye istek atılmaz (teslimatlar `pending` kalır, deneme
   sayısı artmaz); süre dolunca tek bir deneme ("half-open") yapılır. Durumu `FakeClock` ile test edin.
6. **(Zor)** `Collection` arayüzünü `better-sqlite3` ile uygulayın (tek `records(collection, id, json)`
   tablosu yeterli) ve mevcut tüm testleri değiştirmeden yeni arkaya karşı çalıştırın. Event + delivery
   yazımını tek bir transaction içine alarak "atomik olmayan yazım" sınırlamasını kaldırın.

## 5. Mülakat soruları

1. **"Neden exactly-once değil de at-least-once teslimat?"**
   İpucu: İki general problemi; ağ üzerinden "alındı" onayı da kaybolabilir. Alıcıda idempotency ve
   sabit `delivery-id` ile pratikte "etkin olarak bir kez" elde edilir.
2. **"İmza doğrulamada neden `===` yerine `timingSafeEqual`? Zaman damgası neden imzaya dahil?"**
   İpucu: Zamanlama yan kanalı; replay saldırısı; ham gövde üzerinde doğrulama (JSON'u yeniden
   serileştirmek baytları değiştirir).
3. **"Jitter olmadan üstel backoff'un sorunu nedir?"**
   İpucu: Aynı anda başarısız olan çok sayıda istek aynı anda tekrar dener (thundering herd). Full
   jitter ile equal jitter arasındaki fark ve bu projedeki tercih.
4. **"Sunucu iki teslimat işçisiyle (çok süreç) çalışsa bu tasarımda ne bozulur, nasıl düzeltirsin?"**
   İpucu: Claim işlemi şu an tek süreçte senkron olduğu için güvenli. Çok süreçte atomik claim
   (SQL `UPDATE ... WHERE status='pending' RETURNING`), kilit/lease süreleri ve `in_flight`
   zaman aşımı gerekir.
5. **"Testlerde zamanı nasıl kontrol ettin? Neden `setTimeout` ile beklemedin?"**
   İpucu: `Clock` ve `Scheduler` enjeksiyonu, `processDue()` ile döngüyü elle sürmek, yavaş ve flaky
   testlerin önlenmesi; gerçek ağ gereken yerlerde (timeout, entegrasyon) ephemeral port ve küçük
   backoff değerleri.
6. **"Kullanıcı hatası bir `500` dönerse neden sorun?"**
   İpucu: 5xx alarmları ve SLO'lar sunucu hatalarını ölçer; 4xx'in 5xx görünmesi gürültü yaratır,
   istemcileri gereksiz yere yeniden denemeye iter. `decodeURIComponent` örneğini anlatın.
