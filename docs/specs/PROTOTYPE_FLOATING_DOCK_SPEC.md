> **Target File Repositori:** `docs/specs/PROTOTYPE_FLOATING_DOCK_SPEC.md`
> **Status:** Spesifikasi Arsitektur UI/UX — Ekstensi resmi `docs/specs/PROTOTYPE_CANVAS_BLUEPRINT.md`
> **Cakupan:** Transformasi *shell* antarmuka Prototype Canvas menjadi *Floating Translucent State Dock* (PR #49–#50), setelah PR #47 (mesin Fase 3) dan PR #48 (stabilisasi interaksi dasar Prototype Canvas) diterima.

---

## 1. Visi & Prinsip Inti Antarmuka

1.1. **Satu Panggung Utama yang Lega.** Kanvas utama (halaman maupun komponen) tetap mengisi penuh *workspace* tanpa dibelah panel samping. Seluruh navigasi state, percabangan, dan pratinjau dipindahkan ke **Floating Translucent State Dock** di tepi bawah kanvas.  
1.2. **Tenang di Permukaan, Penuh Daya di Dalam.** Interaksi harian (`Hover`, `Click`, `Active`, `Focus`, `Toggle`) selesai dalam 1–2 klik langsung dari *dock* tanpa menarik kabel manual. Kekuatan penuh (*Visual State Graph* 2D, *Node Logic X-Ray*, *Bone Rig*, *Facial*, *State Machine*, *Global Mouse Tracking*) tetap dapat diakses dalam tepat 1 klik.  
1.3. **Satu Sumber Kebenaran (*Unified Interaction AST*).** Transformasi ini murni mengganti *shell* UI. Seluruh struktur state, transisi, dan logika tetap berjalan di atas `PrototypeScopeAST`, `customLogicPatch`, dan `prototypeScopeUiMemory.ts` tanpa membuat graf atau sumber data ganda.  
1.4. **Pemisahan Mutlak Dimensi Edit vs Dimensi Pratinjau.** Kanvas yang sedang diedit di panggung utama **selalu 100% mengikuti ukuran kanvas induknya**, sedangkan bingkai kotak pratinjau di dalam *dock* **selalu berukuran tetap (*fixed frame*)** agar tata letak *dock* rapi, seragam, dan tidak pernah melar atau bergeser tinggi.

---

## 2. Anatomi *Floating Translucent State Dock*

2.1. **Dua Kondisi Wadah (*Dock States*):**
* **2.1.1. Kondisi Terbuka (*Expanded Dock*):** Kapsul kaca melayang di tengah bawah viewport kanvas (lebar adaptif maksimal 72% lebar viewport dengan *horizontal scroll* halus bila kartu penuh, tinggi tetap `104 px`, jarak `16 px` dari tepi bawah). Memuat deretan mini-kartu state, tombol tambah cepat `+`, tombol `Flow / Graph`, saklar `Instant Stage`, dan ikon lipat `⌄`.
* **2.1.2. Kondisi Terlipat (*Resting Pill*):** Mengklik ikon `⌄` menciutkan *dock* secara vertikal menjadi kapsul transparan tipis (tinggi `32 px`) yang hanya menampilkan titik warna state aktif, nama state, dan jumlah state di scope tersebut (contoh: `● Hover · 3 states`). **Dilarang menggunakan tombol silang `X`** agar tidak menimbulkan kesan menutup permanen atau menghapus data.

2.2. **Aturan Perilaku Fokus & Keterbacaan:**
* **2.2.1. Tidak *Auto-Hide* Saat Edit:** Mengklik elemen desain di kanvas utama **tidak** melipat *dock*, sehingga desainer dapat berpindah antar-state di bawah sambil langsung mengedit properti visual di atas secara kontinu.
* **2.2.2. *Adaptive Glass Surface*:** Menggunakan `backdrop-filter: blur(16px)`, lapisan warna semi-gelap adaptif, garis tepi *hairline* `1 px` berkontras halus, dan bayangan lembut agar ikon serta teks tetap terbaca jelas di atas latar kanvas putih terang maupun gambar berkontras tinggi.

2.3. **Anatomi Mini-Kartu State (Bingkai *Fix*):**
* **2.3.1. Dimensi Kartu Terkunci:** Setiap kartu memiliki bingkai pratinjau tetap berukuran **`88 × 56 px`** (rasio bingkai `1,57 : 1`) ditambah strip label nama state `18 px` di bawahnya. Ukuran bingkai **tidak boleh berubah** mengikuti ukuran komponen/halaman induk.
* **2.3.2. Area Pratinjau *Snapshot*:** Menampilkan hasil *lazy snapshot* statis (bukan subtree DOM hidup) yang dipetakan sesuai aturan 3 kondisi rasio pada Bagian 3.
* **2.3.3. Lencana Pemicu Mikro:** Label mungil di pojok kiri atas bingkai (`Hover`, `Click`, `Scroll`, `Focus`, atau titik polos untuk *Initial State*).
* **2.3.4. Lencana Cabang (`⑂ N`):** Ikon percabangan beserta angka jumlah turunan di pojok kanan atas (hanya tampil bila kartu memiliki minimal 1 cabang).
* **2.3.5. Lencana Logika Kustom (`⚡`):** Ikon kilat emas di pojok kanan bawah bila transisi menuju state tersebut memiliki `customLogicPatch`.
* **2.3.6. Tooltip Dimensi Asli:** Menyorot nama kartu menampilkan informasi ukuran kanvas induk secara halus (contoh: `1440 × 900 px` atau `160 × 44 px`) tanpa mengotori permukaan kartu.

---

## 3. Kontrak Ukuran Kanvas Induk & Strategi Pemotretan *Snapshot*

3.1. **Kontrak 1:1 Kanvas Kerja Utama:**
* **3.1.1.** Saat mini-kartu mana pun diklik di *dock*, kanvas utama (atau kanvas komponen) langsung beralih menampilkan state tersebut dengan **dimensi asli 100% identik dengan kanvas induknya** (`width` dan `height` tetap terikat ke definisi induk di AST, mis. halaman `1440 × 4000`, mobile `390 × 844`, navbar `1440 × 64`, atau tombol `160 × 44`).
* **3.1.2.** Tidak ada properti ukuran khusus di AST untuk pratinjau *dock*; pemetaan ke bingkai `88 × 56 px` dilakukan sepenuhnya pada lapisan *renderer snapshot*.

3.2. **Strategi Pemotretan *Snapshot* 3 Kondisi Rasio (Anti-Distorsi):**

Seluruh gambar *snapshot* dilarang ditarik paksa (*no stretch* / tidak pernah mengubah rasio aspek elemen asli). Sistem membaca rasio aspek kanvas induk (`R = width / height`) dan menerapkan tepat satu dari tiga mode pemetaan berikut ke dalam bingkai *fix* `88 × 56 px`:

| Kondisi | Ambang Rasio Induk (`R = W / H`) | Contoh Kanvas Induk | Strategi Pemotretan ke Bingkai `88 × 56 px` | Indikator Visual Tambahan |
| :--- | :--- | :--- | :--- | :--- |
| **3.2.1. Proporsi Normal** | `0,5 ≤ R ≤ 3,2` dan tinggi `≤ 2×` viewport | Tombol (`160×44`), Kartu (`320×400`), Modal, Layar (`1440×900`) | Skala proporsional (*contain*) tepat di tengah bingkai dengan *padding* dalam `4 px`. Seluruh elemen terlihat utuh sesuai bentuk asli. | Latar bingkai netral redup mengisi margin kosong di sisi kiri/kanan atau atas/bawah. |
| **3.2.2. Halaman Sangat Tinggi (*Tall Page*)** | `R` kurang dari `0,5` atau tinggi induk lebih dari `2×` tinggi viewport | *Landing Page* panjang (`1440×4000`), Halaman Artikel (`390×3200`) | **Dilarang** memaksa seluruh tinggi masuk ke bingkai. Potret area seluas **1 viewport atas (*above-the-fold*)** secara *fit-to-width*, atau fokuskan jendela potret ke *bounding box* area yang berubah pada state turunan. | Gradien *fade-out* lembut pada `14%` tepi bawah bingkai sebagai penanda visual bahwa halaman masih berlanjut ke bawah. |
| **3.2.3. Strip Sangat Lebar & Tipis (*Wide Thin Strip*)** | `R` lebih dari `3,2` | Navbar penuh (`1440×64`), *Announcement Bar*, *Ticker* (`1200×48`) | Skala *fit-to-width* proporsional penuh ke tepi horizontal (*padding* kiri-kanan `4 px`), diposisikan tepat di tengah sumbu vertikal bingkai. | Latar *grid* mikro redup pada ruang kosong atas dan bawah agar siluet strip tipis langsung dikenali. |

3.3. **Pemotretan Fokus Perubahan (*Diff-Aware Crop* Opsional untuk *Tall Page*):**
* **3.3.1.** Pada state turunan dari halaman sangat tinggi (misal *scroll trigger* atau *drawer* di bagian tengah halaman), bila seluruh perubahan visual terjadi di luar *viewport* pertama, generator *snapshot* menggeser titik potret vertikal ke *bounding box* node yang dimodifikasi agar pratinjau kartu tetap memperlihatkan perbedaan antar-state secara jelas.

---

## 4. Alur Percabangan (*Drill-Down*) & Navigasi Tanpa Sampah UI

4.1. **Membuat Cabang Cepat:**
* **4.1.1. Via Tombol `+`:** Klik `+` di ujung kanan deretan kartu → pilih pemicu instan (`Saat Hover [Reversibel]`, `Saat Klik [Base State]`, `Saat Fokus`, `Saat Scroll`, atau `State Kosong`). Sistem menulis transisi ke `PrototypeScopeAST` melalui Native Command Engine (masuk *Undo/Redo*) dan langsung memindahkan kanvas utama ke state baru.
* **4.1.2. Via Menu Konteks Kartu (Klik Kanan):** Menampilkan aksi ringkas: **Cabangkan**, **Duplikat**, **Jadikan Initial State**, **Buka X-Ray Logic**, dan **Hapus**.

4.2. **Masuk ke Cabang (*Parent Anchor Pattern*):**
* **4.2.1. Animasi Masuk:** Mengklik lencana `⑂ N` pada suatu kartu (misal Kanvas 2) menggeser kartu selevel lain keluar secara horizontal.
* **4.2.2. Jangkar Induk di Kiri:** Kartu induk (Kanvas 2) tetap berada di dalam *dock*, bergeser ke posisi paling kiri dalam kondisi redup (opasitas `70%`) dilengkapi ikon panah `←` di sisi kiri bingkai, lalu dipisahkan garis vertikal `1 px` dari deretan cabang-cabangnya (`Hover`, `Klik`, `+`) di sebelah kanan.

4.3. **Navigasi Kembali Tanpa Tombol "Back":**
* **4.3.1. Klik Jangkar Induk:** Mengklik kartu redup paling kiri langsung menggeser isi *dock* kembali satu tingkat ke level induk.
* **4.3.2. *Breadcrumb* Mikro (Kedalaman Lebih dari 1 Tingkat):** Bila cabang memiliki sub-cabang, baris *breadcrumb* tipis (tinggi `18 px`, teks `11 px`) muncul tepat di tepi atas *dock* (contoh: `Default › Active › Hover`) agar pengguna dapat melompat langsung ke tingkat mana pun.
* **4.3.3. Pintasan Keyboard:** Tombol `Esc` menaikkan navigasi *dock* satu tingkat (atau keluar dari `Instant Stage` bila sedang aktif).

---

## 5. Enam Sentuhan UX Dewasa (Pengalaman Kerja Harian)

5.1. **Bayangan Induk Tipis (*Ghost Reference*):**
* **5.1.1.** Saat mengedit state turunan, menahan tombol `Alt` (atau mengaktifkan *toggle* ikon *ghost* di *dock*) menampilkan proyeksi bayangan induk beropasitas `15%` (`pointer-events: none`) tepat di belakang elemen yang sedang digeser/diubah pada kanvas utama.

5.2. **Intip Animasi Lewat Sorot Kursor (*Hover-to-Peek*):**
* **5.2.1.** Menahan kursor selama `350 ms` di atas mini-kartu state lain (tanpa klik) membuat kanvas utama memperagakan pratinjau transisi menuju state tersebut secara halus, lalu kembali otomatis saat kursor keluar dari kartu.

5.3. **Tes Hidup Langsung di Tempat (*Instant Stage*):**
* **5.3.1.** Mengklik saklar Play di ujung kanan *dock* atau menekan `P` meredupkan seluruh *chrome* pengeditan (garis seleksi, *bounding box*, panel samping) dalam `180 ms` dan mengaktifkan `Interact Mode` langsung pada posisi kamera kanvas saat itu.
* **5.3.2.** Menekan `P` atau `Esc` mengembalikan seluruh alat edit tanpa mengubah posisi kamera atau seleksi terakhir.

5.4. **Pengatur Rasa Gerakan Melayang (*Motion Feel Popover*):**
* **5.4.1.** Mengklik konektor/garis penghubung di antara jangkar induk dan kartu cabang membuka gelembung kaca kecil berisi *preset* kurva visual (`Snappy`, `Smooth`, `Bouncy`, `Linear`) serta pengatur durasi/pegas.
* **5.4.2.** Di sudut gelembung tersedia tombol `⚡ Lanjutan` untuk membuka konfigurasi binding *Bone Rig*, *Facial*, *State Machine*, atau langsung melompat ke *Node Logic X-Ray*.

5.5. **Bandingkan Berdampingan Sementara (*Temporary Split Compare*):**
* **5.5.1.** Menyeret mini-kartu dari *dock* ke tepi kanan viewport membelah panggung utama sementara menjadi tampilan berdampingan (*Induk* vs *Cabang*) untuk mengecek konsistensi warna dan tipografi. Mengklik tombol tutup belahan atau menyeret balik mengembalikan panggung ke satu kanvas penuh.

5.6. **Pemisahan Visual *Base State* vs *Reversible Modifier*:**
* **5.6.1.** Di dalam deretan kartu *dock*, kelompok *Base State* (`Default`, `Active`, `Open`) dan *Reversible Modifier* (`Hover`, `Pressed`, `Focus`) dipisahkan oleh spasi/pembatas visual halus sehingga pengguna langsung memahami mekanisme penumpukan tanpa harus membuat varian kombinasi tambahan.

---

## 6. Jembatan ke Kekuatan Penuh (*Flow Graph*, *X-Ray*, & Fitur Fase 3)

6.1. **Tombol `Flow / Graph` Satu Klik:**
* **6.1.1.** Berada di sisi kanan *dock*. Saat diklik, panggung utama beralih ke **Visual State Graph 2D penuh** (`PrototypeStateGraph.tsx` dengan *hit-target* kabel `16 px` dan dukungan keyboard) untuk memetakan kabel lintas-komponen yang kompleks.
* **6.1.2.** Saat ditutup, seluruh pohon SVG *graph* di-*unmount* penuh oleh *Render Gate*.

6.2. **Akses Mode X-Ray (`⚡ Custom Logic`):**
* **6.2.1.** Mengklik lencana `⚡` pada mini-kartu (atau tombol `⚡ Lanjutan` pada *Motion Popover*) langsung membuka `PrototypeEdgeNodeLogicProjection.tsx` dan menyorot `guardNodeIds` / `sideEffectNodeIds` secara *lossless* tanpa menduplikasi graf ke `project.logicGraphs`.

6.3. **Pintu Masuk Fitur Fase 3 dari *Dock*:**
* **6.3.1. `Follow Active Target`:** Tersedia kontrol cepat pada grup tab/navbar untuk mengikat elemen indikator/pill ke `nodeId` aktif maupun memilih mode tanpa pill (*pill-less*).
* **6.3.2. `Global Mouse Tracking` & Animasi Karakter:** Kanal numerik kursor (*hysteresis* + *auto-idle*), *Parent Scope Inheritance*, serta binding ke `prototypeAnimationBindingRuntime.ts` (*Bone Rig*, *Facial*, *State Machine*) dikelola lewat panel `⚡ Lanjutan` agar permukaan *dock* tetap bersih.

---

## 7. Spesifikasi Visual, Bahasa Gerak, & Aksesibilitas

7.1. **Kode Warna Tepi Kanvas (Pengganti Spanduk Peringatan Besar):**

| Kondisi Editing | Pendar Tepi Kanvas (`1,5 px`) | Titik Warna di *Dock* | Makna Bagi Desainer |
| :--- | :--- | :--- | :--- |
| **Initial / Default State** | Polos (tanpa pendar) | Abu-abu netral | Mengedit tampilan dasar asli |
| **Base State Turunan** (`Active`, `Open`) | Biru lembut | Biru | Perubahan permanen saat dipicu |
| **Reversible Modifier** (`Hover`, `Pressed`) | Ungu halus | Ungu | Perubahan sementara yang kembali otomatis |
| **Memiliki Custom Logic** | Aksen emas tipis di sudut | Kilau emas `⚡` | Transisi memiliki syarat/aksi di Node Logic |
| **Instant Stage Aktif** | Bingkai melayang redup | Hijau menyala `● Live` | Uji coba interaktif langsung di tempat |

7.2. **Bahasa Gerak (*Motion Grammar*):**
* **7.2.1. Masuk/Keluar Cabang:** Transisi geser horizontal (`200 ms`, *ease-out* tegas) menandakan perpindahan kedalaman hierarki.
* **7.2.2. Buka/Lipat *Dock*:** Transisi menciut/mengembang vertikal (`180 ms`) menandakan perubahan visibilitas panel.
* **7.2.3. Kepatuhan `prefers-reduced-motion`:** Seluruh animasi geser, *Hover-to-Peek*, dan *fade* otomatis diubah ke perpindahan instan saat preferensi sistem aktif.

7.3. **Aksesibilitas & Navigasi Keyboard:**
* **7.3.1.** Seluruh mini-kartu, jangkar induk, tombol tambah, saklar `Instant Stage`, dan tombol lipat `⌄` wajib memiliki `role`, `aria-label` deskriptif (termasuk nama state dan dimensi induk), fokus keyboard (`Tab` / `ArrowLeft` / `ArrowRight`), serta aktivasi `Enter` / `Space`.

---

## 8. Kontrak Arsitektur, Mesin *Snapshot*, & Pagar Performa

8.1. **Mesin *Lazy Snapshot* (Nol *Live Re-render* di *Dock*):**
* **8.1.1.** Mini-kartu di *dock* **dilarang keras** merender pohon DOM komponen aktif secara bersamaan.
* **8.1.2.** Gunakan layanan *lazy snapshot* (pola serupa `ComponentThumbnail` hasil PR #45) dengan kunci *cache* `(scopeId, stateId, astRevision, viewportMode)`.
* **8.1.3. Kebijakan Pembaruan:** *Snapshot* hanya diperbarui secara asinkron (*idle callback* / *debounced*) saat pengguna menyelesaikan perubahan (*on commit* atau saat berpindah state)—**tidak pernah** pada setiap frame *drag* atau `pointermove`.

8.2. **Render Gate & Anggaran Render Preact:**
* **8.2.1.** Saat *dock* terlipat ke *Resting Pill*, seluruh *subtree* daftar kartu, *Motion Popover*, *Ghost Reference*, *Split Compare*, dan `PrototypeStateGraph` wajib berada dalam kondisi *unmounted*.
* **8.2.2.** Anggaran performa tetap terkunci pada **tepat 1 Preact render** untuk seluruh *animation loop* (termasuk *Hover-to-Peek*, *Follow Active Target*, dan *Global Mouse Tracking* pada jalur imperatif RAF / `animationFrameBridge`).

8.3. **Disiplin Bundle & Kebijakan Dependensi:**
* **8.3.1.** Seluruh modul baru *Floating Dock*, generator *snapshot* 3 rasio, *Ghost Reference*, dan *Split Compare* wajib diimpor secara dinamis via `import()`.
* **8.3.2.** Menjaga baseline pasca-PR #45/#46: `Initial JS static module graph` tetap di kisaran `~730 KB gzip`, `0` pelanggaran *static import* modul rig/physics/facial/state-machine, **1 direct production dependency (`Preact`)**, dan dilarang menaikkan `chunkSizeWarningLimit`.

8.4. **Pemisahan Data AST (`.flop`) vs Memori UI Lokal:**
* **8.4.1. Masuk AST & `.flop` (Mendukung *Undo/Redo*):** Daftar state, relasi state/transisi, kurva *motion*, `graphPosition`, `customLogicPatch`, `followActiveTarget`, `mouseTracking`, `parentInheritance`, dan `animationBindings`.
* **8.4.2. Tetap di `prototypeScopeUiMemory.ts` (Tidak Mengotori `.flop`):** Status *dock* (`expanded` / `pill`), jejak kedalaman *drill-down* aktif, status *Ghost Reference*, dan status *Split Compare*.

---

## 9. Peta Jalan Eksekusi & Kriteria Penerimaan CI

9.1. **Tahap 1 — PR #47 (Penyelesaian Mesin Fase 3):**
* **9.1.1.** Bereskan Type-check (`observedIndicatorNodeId` & `defaultStateId`), sambungkan *Parent Scope Inheritance* dan `prototypeAnimationBindingRuntime.ts` ke `Interact Mode` nyata, tambahkan 5 tes Chromium baru (`tests/prototypeCanvasPhase3.browser.test.mjs`, total di atas `108` tes), serta pastikan 5 benchmark dan Bundle Audit hijau 100% sebelum *merge* ke `main`.

9.2. **Tahap 2 — PR #48 (Stabilisasi Baseline Interaksi Prototype Canvas):**
* **9.2.1.** Pulihkan hit-testing tombol tambah artboard dan judul artboard, pastikan Flow Graph toolbar dapat diklik, pertahankan target hover Main/Component Canvas dalam Interact Mode, serta benahi auto-fit awal untuk seluruh artboard yang sudah ada.
* **9.2.2.** Pastikan perpindahan Edit/Interact Mode, pembukaan/penutupan State dan Transition Inspector, serta keluar-masuk Logic X-Ray tidak kehilangan State/Edge selection. Selesaikan seluruh gerbang CI, browser E2E, benchmark, production build, dan bundle/dependency audit sebelum Dock mulai dibangun.
* **9.2.1.** Ganti *shell* panel samping dengan *Floating Translucent State Dock* (*Expanded* ↔ *Resting Pill* tanpa tombol `X`), pola *Parent Anchor* + *breadcrumb* mikro + `Esc`, tombol tambah cepat `+` & menu klik kanan, kode warna tepi kanvas, dan tombol `Flow / Graph` satu klik.
* **9.2.2.** Implementasikan bingkai pratinjau *fix* `88 × 56 px` beserta mesin *snapshot* 3 kondisi rasio (Proporsi Normal, *Tall Page* dengan *fade-out* bawah, dan *Wide Thin Strip*).

9.3. **Tahap 3 — PR #49 (*Floating Translucent State Dock* + *Fixed Frame Snapshot Engine*):**
* **9.3.1.** Ganti *shell* panel samping dengan *Floating Translucent State Dock* (*Expanded* ↔ *Resting Pill* tanpa tombol `X`), pola *Parent Anchor* + *breadcrumb* mikro + `Esc`, tombol tambah cepat `+` & menu klik kanan, kode warna tepi kanvas, dan tombol `Flow / Graph` satu klik.
* **9.3.2.** Implementasikan bingkai pratinjau *fixed* `88 × 56 px` beserta mesin *snapshot* 3 kondisi rasio (Proporsi Normal, *Tall Page* dengan *fade-out* bawah, dan *Wide Thin Strip*).

9.4. **Tahap 4 — PR #50 (Enam Sentuhan UX Dewasa):**
* **9.4.1.** Tambahkan *Ghost Reference* (`Alt`), *Hover-to-Peek* (`350 ms`), *Instant Stage* (`P`), *Motion Feel Popover* + pintu `⚡ Lanjutan`, serta *Temporary Split Compare`.

9.5. **Tahap 5 — PR #51 (Penutup Fase 4 — Paritas Ekspor & Uji *Low-Spec*):**
* **9.6.1.** Pastikan seluruh interaksi Fase 1–3 berjalan identik `100%` pada ekspor mandiri HTML/React dengan `folio-integrity.json`, diikuti uji siksa simulasi CPU/jaringan lambat dan uji pakai nyata membangun 1 situs web lengkap.

9.6. **Kriteria Penerimaan Uji Otomatis Khusus *Floating Dock* (PR #49–#50):**
* **9.6.1. Unit Tests:** Klasifikasi 3 kondisi rasio *snapshot* (`0,5 ≤ R ≤ 3,2`, *Tall Page*, *Wide Thin Strip*), *diff-aware crop*, siklus *cache* *snapshot* *on-commit*, serta tumpukan navigasi *drill-down* dan *Parent Anchor*.
* **9.6.2. Chromium Browser Tests:**
  1. Verifikasi tinggi & lebar seluruh bingkai kartu di *dock* tetap persis `88 × 56 px` pada 3 jenis kanvas induk berbeda (`160×44`, `1440×4000`, `1440×64`), sementara kanvas kerja utama tetap menjaga dimensi `1:1` induknya.
  2. Verifikasi alur klik kanan **Cabangkan** → klik `⑂` → *Parent Anchor* bergeser ke kiri → klik jangkar kiri / tekan `Esc` kembali ke level awal.
  3. Verifikasi klik `⌄` melipat ke *Resting Pill* dan memicu *Render Gate unmount*, serta klik elemen kanvas utama tidak menyebabkan *dock* menutup sendiri.
  4. Verifikasi tombol `Flow / Graph` dan lencana `⚡` tetap lulus penuh tanpa regresi terhadap seluruh 113+ tes Chromium Fase 1–3, 5 benchmark (1 Preact render), dan Bundle/Static-Import Audit.
