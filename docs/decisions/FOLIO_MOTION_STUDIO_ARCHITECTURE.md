# ADR: Arsitektur Motion Studio FOLIO
## Unified Typed Signal Bus, Single-Source Motion Kernel, dan Peta Teknologi 4+4

- **Status:** Accepted — arah arsitektur disepakati; implementasi tetap bertahap dan benchmark-gated.
- **Tanggal:** 30 Desember 2026.
- **Historical audit baseline:** `budapesservices-dotcom/folio-studio`, branch `main`, commit `5a7adb3b64c77d0c8a62ffe52d7a1b26fcc6e8f0` (29 Desember 2026).
- **Current main reference:** commit `06b297f383cc4c701eacc21f39828d312e110d0b` (30 Desember 2026; post-merge verification #3659 and deploy #2029 passed).
- **Lokasi:** `docs/decisions/FOLIO_MOTION_STUDIO_ARCHITECTURE.md`.
- **Cakupan:** Motion Runtime, Rig FK/IK, Path Skinning, Shape Morph, Secondary Motion, Animation State Machine, Prototype/Node Logic bridge, export runtime, serta Motion Studio UX.
- **Prinsip pengikat:** tidak ada Preact render yang dipicu pada setiap animation tick; tidak ada dependensi produksi langsung baru; canonical `.flop` AST tidak menyimpan state runtime sementara.

> **Three Autonomous Domain ASTs · One Unified Typed Signal Bus · One Pose Composer · One Single-Source Kernel · Multiple Motion Outputs.**

---

## 1. Ringkasan keputusan

FOLIO mempertahankan tiga AST domain yang mandiri, karena tiap domain memiliki model dan kebutuhan authoring berbeda:

1. **Prototype State AST** untuk state visual, property override, dan interaksi UI.
2. **Animation State Machine AST** untuk clip, transition, Blend Space, layer, parameter, dan rig constraint.
3. **Node Logic AST** untuk event, flow, data, kondisi, action, dan network.

Ketiganya berkomunikasi melalui **Unified Typed Signal Bus**. Hasil pose dari producer yang berbeda diselesaikan oleh **Unified Pose Composer**, yang menjadi satu-satunya pemilik keputusan pose final. Matematika runtime dipindahkan secara bertahap ke **Single-Source TypeScript Kernel**, lalu dipaketkan sesuai fitur yang digunakan oleh target output.

Empat teknologi produk yang disetujui untuk dikembangkan adalah Semantic Layout Anchor, Motion Forensics, Velocity-Continuity Pose Space, dan Inverse Pose Fitting untuk Blend Space 2D. Empat eksperimen low-level adalah Coarse-Grained Rig/Binding Frontier, Error-Bounded Path Geometry Commit, Complex Rotor FK, serta Gauss–Legendre Arc-Length.

Seluruh optimasi low-level harus dibandingkan terhadap implementasi lama. **Tidak ada algoritma baru yang otomatis menggantikan baseline hanya karena lebih canggih secara matematis.**

Zero-String Selective Deformation Promotion ke Canvas2D ditetapkan sebagai *escalation escape hatch*, bukan renderer default atau pekerjaan langsung.

## 2. Konteks dan diagnosis

FOLIO telah memiliki fondasi Motion yang luas, antara lain Keyframe Animation, Multi-clip, Motion Path, Trim Path, Shape Morph, Bone FK, CCD IK, Secondary Motion dengan fixed timestep 120 Hz, Path Skinning, Animation State Machine, dan jalur ekspor berbasis HTML/CSS/SVG/React/raster.

Masalah arsitektur yang menjadi alasan ADR ini bukan sekadar kurangnya fitur, melainkan integrasi, konsistensi eksekusi, dan kompleksitas authoring.

### 2.1 Fragmentasi kepemilikan dan sinyal

Prototype State, Animation State Machine, dan Node Logic memiliki model AST masing-masing, tetapi jalur komunikasi serta kepemilikan properti harus dibuat eksplisit dan dapat diuji. Penggabungan seluruh model menjadi satu graph AST monolitik **ditolak**. Yang disatukan adalah kontrak komunikasi, komposisi pose, dan aturan kepemilikan—notasi AST domain tidak dilebur.

### 2.2 Risiko code-generation drift

Sebagian runtime ekspor masih membangun implementasi JavaScript dari emitter/template string, termasuk jalur State Machine, Bone Rig, dan Path Skinning. Memelihara beberapa salinan rumus matematika dalam generator yang berbeda meningkatkan risiko perbedaan perilaku antara Native, Preview, HTML5, dan React.

Compiler tetap diperlukan untuk serialisasi AST, konfigurasi, HTML/CSS, bootstrap, dan pemilihan fitur. Namun, compiler tidak boleh menjadi sumber kedua rumus inti FK, IK, Spring, Morph, atau komposisi pose.

### 2.3 Baseline performa produksi belum terbukti

Harness historis `pathSkinningCanvasScaleHarness.tsx` melaporkan sekitar **39,563 ms rata-rata** dan **63,100 ms p95** untuk skenario 48 PathNodes / 24.576 anchor. Namun harness tersebut memanggil `preact.render(<Canvas ...>)` setiap frame. Angka itu mencampur evaluasi geometri dengan render Preact dan **bukan baseline murni jalur produksi direct-DOM**.

Jalur produksi yang harus diukur secara terpisah adalah publikasi frame imperatif, subscription Canvas, dan mutasi DOM/SVG melalui adapter animasi—tanpa memaksa Preact render per tick.

### 2.4 Fragmentasi permukaan authoring

Motion Timeline, Bone Animation Timeline, State Machine Panel, Prototype State Graph, Node Logic Workspace, dan Graph Editor menyajikan konteks kerja yang terpisah. Sasaran UX adalah satu Motion Studio Workspace dengan editor domain yang kontekstual dan progressive disclosure, bukan menghapus kapabilitas tingkat lanjut.

### 2.5 Batas klaim

Audit baseline adalah pembacaan source pada commit historis `5a7adb3b64c77d0c8a62ffe52d7a1b26fcc6e8f0`, bukan klaim bahwa seluruh temuan masih berlaku pada `main` saat ini. `main` telah bergerak ke `06b297f383cc4c701eacc21f39828d312e110d0b` setelah PR #56 dan #62. Karena itu, Stage 0 wajib mengulang audit terhadap source terbaru, menandai setiap temuan sebagai masih berlaku / sudah terselesaikan / tidak lagi relevan, lalu merekam bukti reproduksi sebelum optimasi. Temuan historis bukan klaim bahwa setiap skenario penggunaan pasti gagal. Semua hasil performa dan kesetaraan lintas renderer harus dibuktikan dengan pengujian.

---

## 3. Stage 0 — Correctness dan benchmark direct-DOM sebelum optimasi

Tidak ada optimasi low-level baru yang boleh dipromosikan sebelum Stage 0 selesai. Prioritasnya adalah menyamakan perilaku yang sudah ada, memperjelas kontrak, dan merekam baseline produksi.

### 3.1 Temuan integrasi yang harus ditutup

| Temuan audit pada baseline | Lokasi utama | Pekerjaan Stage 0 |
|---|---|---|
| Breakpoint aktif belum diteruskan pada pemanggilan layout Motion yang diaudit; jalur tersebut memanggil `computeAutoLayoutNodes(document.nodes)`. | `src/app/workspace/useMotionPlayback.ts` | Tentukan satu sumber breakpoint aktif dan teruskan ke layout solver. Pastikan evaluasi Motion konsisten dengan Desktop/Tablet/Mobile preview. |
| Resolusi override tidak sepenuhnya selaras dengan kontrak prioritas tertulis. Node Logic disisipkan sebelum merge Prototype override pada frame bridge. | `src/engines/animation/runtimeContracts.ts`, `src/engines/canvas/animationFrameBridge.ts` | Tetapkan aturan kepemilikan per channel/property dan urutan komposisi eksplisit. Bila ada pengecualian Prototype yang memang harus menang, dokumentasikan sebagai aturan, bukan efek samping urutan object spread. |
| Adapter snapshot workspace hanya mempertahankan `nodeOverrides` dan `explicitNodeOverrides`; ia tidak mempertahankan `stateMachineCommands` yang ada pada runtime snapshot. Snapshot tanpa node override juga dapat dikosongkan lebih awal. | `src/app/workspace/useWorkspaceLogicRuntimeSnapshot.ts`, `src/engines/prototype/runtimeTypes.ts` | Buat typed command handoff ke playback State Machine. Verifikasi apakah ada consumer alternatif; bila tidak ada, sambungkan melalui event queue bertipe, per-scope sequence ID, dan acknowledgement agar command tidak hilang atau diproses berulang. |

**Catatan implementasi penting:** `stateMachineCommands` adalah event/command, bukan state UI yang boleh di-coalesce seperti snapshot inspector. Pisahkan antrean command dari snapshot visual. Command harus memiliki scope, sequence ID, urutan deterministik, aturan konsumsi, dan perilaku saat target machine tidak tersedia.

Untuk resolusi properti, jangan menganggap satu angka prioritas global cocok untuk semua jenis channel. Pose transform, state override diskret, rig pose, dan command imperative dapat memiliki semantik berbeda. Unified Pose Composer harus menentukan kepemilikan per channel, mode blend, priority class, dan aturan tie-break deterministik.

### 3.2 Benchmark direct-DOM produksi

Bangun browser benchmark yang menjalankan jalur produksi dari publication/subscription frame menuju adapter DOM/SVG imperatif, termasuk jalur lazy apply yang digunakan Canvas. Harness tidak boleh memanggil `preact.render()` pada setiap animation tick.

Gunakan skala anchor:

- 1.500 anchor.
- 5.000 anchor.
- 24.576 anchor.

Setiap skenario juga harus mencatat jumlah PathNode, subpath, influence per anchor, jumlah tulang, jumlah binding, ukuran path, serta target browser/perangkat.

Pisahkan metrik berikut:

1. **Math Kernel:** FK, IK, Secondary Motion, Morph, dan Path Skinning.
2. **String Serialization:** pembuatan string SVG `d` dan formatting numerik.
3. **DOM Commit:** jumlah serta durasi mutasi atribut/DOM.
4. **Browser Rendering:** style/layout/paint/raster/composite menggunakan browser trace atau instrumentasi yang sesuai.
5. **Workspace UI:** jumlah Preact render, update snapshot UI, dan long task sepanjang playback.

Browser paint/raster tidak boleh diklaim terukur hanya dari durasi fungsi JavaScript. Gunakan trace/profiling browser untuk membedakan kerja main thread, paint, dan presentasi frame. Catat p50/p95, dropped frames, frame interval, memory, dan GC bila tersedia.

Target 16,67 ms adalah referensi frame budget pada 60 FPS untuk keseluruhan pipeline, bukan jatah Path Skinning. Target refresh rate lain harus memakai budget yang sesuai.

**Exit Gate Stage 0:** seluruh unit/browser test yang relevan PASS; benchmark direct-DOM tercatat dan dapat direproduksi; biaya tiap tahap dipisahkan; jumlah render Preact seluruh workspace diukur; ketiga temuan integrasi telah diperbaiki atau diselesaikan dengan keputusan perilaku yang terdokumentasi.

---

## 4. Arsitektur inti

### 4.1 Tiga AST mandiri

**Prototype State AST**
- Base/modifier state.
- Property overrides per node.
- Trigger dan transition interaksi.
- Navigasi dan overlay.

**Animation State Machine AST**
- State, parameter, clip, Blend Space 1D/2D.
- Exit time, interruption policy, transition.
- Layer, bone mask, IK/Aim/Follow, character physics.

**Node Logic AST**
- Event, flow, data, variable, condition.
- Action, state command, media animation, network.
- Project/page/component scope.

AST tersebut tidak disatukan menjadi satu schema graph. Domain dapat berkembang sendiri dan tetap mempertahankan migrasi/validasi yang sesuai.

### 4.2 Unified Typed Signal Bus

Signal Bus menjadi jalur komunikasi runtime bertipe untuk:
- Pointer, focus, click, resize/layout invalidation, dan event sistem.
- Perubahan parameter Boolean/Number/Trigger.
- Perintah `set-param`, `fire-trigger`, dan `reset`.
- Scope page/component/instance dan instance path.
- Logical timestamp, sequence ID, producer ID, target ID, serta cancellation/acknowledgement bila diperlukan.

Signal Bus harus menetapkan:
- Urutan dispatch dan aturan antrean.
- Perbedaan event sekali-kirim dengan state yang terus berlaku.
- Coalescing yang diperbolehkan (misalnya snapshot nilai parameter tertentu) dan yang dilarang (command yang harus dieksekusi).
- Kebijakan stale scope, target hilang, duplikasi, dan re-entrancy.
- Batas jumlah event/step untuk menghindari loop dan starvation.

Signal Bus tidak menjadi AST baru dan tidak menyimpan state transient ke `.flop`.

### 4.3 Unified Pose Composer

Unified Pose Composer menjadi satu-satunya penyelesai pose final. Semua producer mengirim channel bertipe, bukan menulis properti secara tidak sengaja melalui urutan spread object.

Setiap kontribusi minimal memiliki:
- Source/domain dan stable source ID.
- Scope dan target node/bone/channel.
- Coordinate space (absolute, delta, atau base-relative).
- Blend mode dan weight.
- Priority class serta ownership rule.
- Waktu/simulation epoch dan validity.

Composer menetapkan urutan stage, kepemilikan properti, aturan additive/override, tie-break deterministik, dan diagnostik konflik. Property policy tidak boleh hanya berupa angka prioritas universal jika semantik channel berbeda.

Node Logic dapat menjadi penulis akhir untuk channel yang secara eksplisit dimilikinya; Prototype State dapat memiliki channel state visual tertentu. Pengecualian harus eksplisit dan teruji. **Tidak ada domain yang boleh menang hanya karena kebetulan digabung terakhir oleh object spread.**

### 4.4 Single-Source TypeScript Kernel dan Compiled Motion Micro-Runtime

Bangun modul TypeScript murni yang menjadi satu-satunya sumber implementasi matematika runtime.

**Shared core**
- Clock/timebase dan easing.
- Typed channel composition.
- State/event dispatch primitives.
- Numeric utility dan deterministic stepping.

**Feature modules**
- Transform.
- Path/Motion Path.
- Shape Morph/Trim Path.
- Rig FK.
- IK/constraint.
- Secondary Motion/Spring.
- Animation State Machine.
- Logic signal adapters.

**Build-time specialization**
- Compiler mengidentifikasi fitur yang benar-benar dipakai.
- Build pipeline membundel dan tree-shake kernel module terkait.
- Native/Preview/HTML5/React memakai implementasi kernel yang sama melalui adapter masing-masing.
- SVG SMIL dipakai untuk kasus yang dapat direpresentasikan secara deklaratif; jangan memaksa JavaScript kernel masuk ke export yang tidak membutuhkannya.
- Raster export tetap memanggil evaluator kanonis per frame.

**Batas tanggung jawab compiler**
- Boleh mengeluarkan AST payload, konfigurasi, HTML, CSS, bootstrap, dan target-specific adapter.
- Tidak boleh memelihara salinan rumus FK/IK/Spring/Morph/pose composition dalam beberapa emitter.

Migrasi dilakukan per kernel/module. Jangan menghapus emitter lama sebelum target penggantinya lolos conformance test. Single-source menghilangkan duplikasi logika matematika, tetapi tidak menghilangkan perbedaan DOM, clock, precision, font, rasterisasi, maupun browser; conformance test lintas target tetap wajib.

FOLIO tidak menambahkan dependensi produksi langsung baru. Tool build yang sudah tersedia boleh digunakan; jangan menambah dependency hanya untuk mengemas runtime. React export merupakan target adapter dan mengikuti lingkungan host React; itu bukan alasan menambah React sebagai dependency runtime pada editor FOLIO yang tetap menggunakan Preact.

---

## 5. Empat teknologi baru — diferensiasi produk

### 5.1 Layout-Aware Reactive Rigging: Semantic Layout Anchor

Rig target tidak hanya berupa koordinat piksel statis. Target dapat merujuk node UI dan makna jangkar semantik.

Contoh kontrak desain (bukan schema final yang harus langsung diadopsi):

```ts
type SemanticAnchor =
  | { kind: 'center' }
  | { kind: 'corner'; corner: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' }
  | { kind: 'edge'; edge: 'top' | 'right' | 'bottom' | 'left'; t?: number }
  | { kind: 'baseline' };

interface RigTargetAnchor {
  nodeId: string;
  instancePath?: string;
  anchor: SemanticAnchor;
  offsetX?: number;
  offsetY?: number;
  coordinateSpace: 'layout-local';
}
```

Canonical anchor definition boleh disimpan di AST. Hasil pengukuran/resolusi anchor, layout epoch, matriks sementara, dan target IK hasil konversi tetap transient runtime state.

**Pipeline target:**

Responsive AST → Breakpoint Resolution → Auto Layout Solver → Layout Anchor Snapshot → Coordinate Conversion → Pose Composition → IK/Aim/Follow → FK → Render.

**Pagar anti-feedback-loop**
- Anchor di-resolve saat layout epoch berubah, bukan dengan membaca DOM setiap RAF.
- ResizeObserver/MutationObserver hanya menginvalidasi atau menjadwalkan pengukuran; pembacaan geometri dilakukan dalam read phase yang dibatch.
- Seluruh pembacaan geometri selesai sebelum write/pose commit.
- Target menggunakan snapshot layout sebelum rig yang bergantung padanya mengubah tampilan target itu sendiri.
- Validator memeriksa dependency cycle antara target node, rig, dan output binding.
- Perubahan breakpoint, font metrics, konten, ukuran, visibility, atau layout invalidation memperbarui epoch.
- Anchor yang tersembunyi, zero-size, hilang, atau tidak sesuai tipe (misalnya baseline pada non-text) menghasilkan fallback deterministik dan diagnostic.

Untuk Native Canvas, gunakan layout geometry hasil solver bila tersedia. DOM measurement merupakan adapter khusus ketika geometri browser memang menjadi sumber kebenaran; bukan sumber koordinat canonical untuk semua target.

### 5.2 Motion Forensics System

Motion Forensics merupakan payung untuk dua alat yang berbeda. Keduanya opt-in dan tidak boleh menambah alokasi pada playback normal ketika tidak aktif.

#### A. Temporal Pose Causality + Ghost Stage Overlay

Menjelaskan mengapa pose final berada pada posisi tertentu, termasuk kontribusi solver non-linear. Jangan menggambarkan CCD IK atau Secondary Motion sebagai penjumlahan kontribusi aditif sederhana.

Ketika pengguna memilih objek/rig untuk diperiksa, diagnostic recorder dapat menyimpan snapshot selektif pada batas stage yang tersedia:
- Timeline/clip sampling dan pose blend.
- Facial animation.
- Secondary Motion.
- IK/Follow/Aim constraint.
- Final FK/world matrices.
- Path Skinning output.

Ghost overlay membandingkan siluet atau pose pada stage yang berbeda. UI dapat menunjukkan sumber, ID constraint, parameter, serta perubahan stage; tidak boleh mengarang angka kontribusi linear untuk solver non-linear.

Snapshot memakai typed-array/capacity yang dibatasi dan hanya untuk objek terpilih. Runtime normal tidak merekam histori.

#### B. Event-Sourced Interaction Replay Tape

Replay dibangun setelah Virtual Clock dan Event-Sourced IO Boundary tersedia.

Komponen:
1. **Virtual Clock:** logical time, timer, Delay, fixed simulation timestep, dan advancement deterministik.
2. **Event Tape:** event input dengan timestamp, sequence ID, scope, dan urutan dispatch.
3. **IO Recorder:** hasil Network, status/error, ResizeObserver/layout measurement, external event, clock reads, dan random seed yang relevan.
4. **Replay Adapter:** mengganti IO eksternal dengan hasil rekaman tanpa mengirim request nyata.
5. **Bounded Checkpoints:** snapshot berkala untuk menghindari replay dari awal, dengan batas memori dan eviction policy.

Replay harus merekam hasil serta urutan penyelesaian asynchronous event, bukan hanya waktu request dimulai. Selama replay, Network tidak dieksekusi ulang; hasil yang direkam dimasukkan kembali pada logical event sequence yang sama. Resize measurement, Delay, clock source, dan randomness harus mengikuti tape.

Data rahasia, auth token, dan payload sensitif harus disensor atau dikecualikan. Replay adalah alat debugging yang dimulai secara eksplisit, bukan pencatat aktivitas pengguna permanen.

Klaim deterministik dibatasi pada input/IO yang direkam dan runtime adapter yang dikendalikan. Perbedaan browser, GPU, font, dan raster output tetap dapat menyebabkan perbedaan visual; bandingkan state numerik terpisah dari screenshot.

### 5.3 Unified Velocity-Continuity Pose Space

Sistem menyimpan posisi dan turunan kecepatan per-channel dalam transient runtime memory untuk menjaga kontinuitas saat target berubah atau transition terinterupsi. Velocity tidak masuk ke canonical `.flop` AST.

Pisahkan dua mekanisme:
- **Cubic Hermite:** transisi dengan durasi terbatas dan kondisi posisi/kecepatan awal serta akhir yang ditentukan.
- **Critically damped spring:** respons target yang meluruh asimtotik dan dapat diinterupsi.

Keduanya adalah pilihan dinamika berbeda, bukan satu rumus gabungan. Pada retarget, ambil posisi dan velocity saat ini sebagai initial condition transisi baru. Hindari menjalankan dua integrator untuk channel yang sama secara bersamaan.

| Channel | Kebijakan |
|---|---|
| Transform/posisi | Pertahankan posisi dan velocity linear. |
| Bone rotation | Pertahankan angular velocity dengan angle unwrapping dan aturan jalur rotasi. |
| Secondary Motion | Pertahankan simulation state/velocity yang sudah dimiliki kernel fixed-step; hindari reset tanpa alasan. |
| IK target | Bridge posisi/velocity target sebelum solver constraint berjalan. Constraint final tetap menjadi pemilik hasil pose yang valid. |
| Shape Morph | Pertahankan velocity anchor/handle hanya bila topology dan point correspondence tetap cocok. |
| Responsive reflow | Gunakan retarget atau transisi terkontrol; perubahan struktur yang tidak punya korespondensi valid memakai fallback eksplisit. |

Jangan menyuntikkan residual setelah IK jika residual tersebut membuat pose melanggar constraint. Untuk perubahan topologi morph, reset/transition fallback yang deterministik lebih aman daripada memaksakan interpolasi velocity lintas titik yang tidak berkorespondensi.

### 5.4 Inverse Pose Fitting — Blend Space 2D

MVP authoring-only: desainer memahat pose reaksi pada posisi input tertentu di kanvas. Solver mencari perubahan parameter/sample yang menghasilkan pose yang diinginkan sambil menjaga batas joint, regularisasi, dan sampel lain.

**Koreksi kompatibilitas dengan runtime sekarang:** `resolveBlend2DWeights()` saat ini menghitung inverse-distance weights dari posisi parameter dan entry; ia tidak menerima sembarang kumpulan bobot yang dapat langsung disimpan ke AST. Karena itu, inverse fitter tidak boleh mengasumsikan bahwa hasil least-squares weights bisa langsung dipersistenkan.

MVP harus menggunakan evaluator runtime FOLIO sebagai objective-in-the-loop: cari posisi parameter atau perubahan clip/sample data yang, ketika dievaluasi melalui algoritma Blend Space yang benar-benar digunakan saat runtime, menghasilkan pose target dalam toleransi yang ditetapkan. Alternatif skema bobot eksplisit memerlukan ADR/schema change tersendiri.

Hasil akhir harus tetap berupa clip, parameter, dan entry Blend Space standar di `.flop`. Solver hanya hidup di authoring; runtime export tidak membawa solver inverse fitting. Jika solusi tidak unik atau target tidak dapat dicapai, UI menampilkan residual/error dan tidak menulis hasil seolah-olah sukses.

---

## 6. Empat teknologi low-level — seluruhnya benchmark-gated

Tidak satu pun teknologi di bagian ini mengganti implementasi lama tanpa bukti akurasi, performa, memori, alokasi/GC, dan visual regression.

### 6.1 Coarse-Grained Rig / Binding Frontier

Sparse scheduling mikro per tulang **bukan strategi default**. Mulai dari invalidasi kasar dengan epoch/version counters:

1. **Rig frontier:** pakai kembali hasil rig jika seluruh input relevan tidak berubah—pose source, parameter, target constraint, ancestor, layout epoch, konfigurasi, serta simulation state. Clip, breathing, root sway, spring, atau time-dependent input aktif selalu menginvalidasi sesuai dependensinya.
2. **Path Binding frontier:** lewati binding bila semua matriks tulang yang digunakan, PathNode geometry/topology, node world transform, binding weights, dan dependency version tetap sama sejak hasil terakhir.
3. **Path geometry frontier:** dikelola oleh Error-Bounded Path Commit pada §6.2; bukan dirty bit yang mengabaikan akumulasi perubahan visual.

Bangun dependency table ketika rig/binding berubah. Hindari menghitung hash seluruh geometri setiap frame; gunakan version/epoch yang diubah oleh jalur mutasi canonical/transient terkait.

Full evaluation tetap menjadi fallback. Output sparse harus lolos perbandingan numerik dengan full evaluation pada skenario unchanged, partial dirty, ancestor dirty, constraint dirty, dan fully dirty. Jika scheduler overhead lebih besar daripada pekerjaan yang dilewati, gunakan full path.

### 6.2 DPR-Aware Error-Bounded Path Geometry Commit

MVP dibatasi pada mutasi geometri SVG `d` yang mahal, dimulai dari Path Skinning dengan source geometry dan topology stabil. Jangan gunakan teknik ini untuk transform/opacity CSS yang sudah ditangani compositor browser.

Untuk Linear Blend Skinning (LBS), perpindahan geometri terhadap matriks deformation yang terakhir di-commit dapat dinyatakan:

\[
\Delta p = \sum_i w_i \Delta D_i \tilde p
\]

Jika weights non-negatif dan ternormalisasi, hasilnya merupakan convex combination sehingga:

\[
\|\Delta p\| \leq \max_i \|\Delta D_i \tilde p\|
\]

Untuk generalisasi bobot yang belum ternormalisasi atau negatif, batas konservatif memakai:

\[
\|\Delta p\| \leq \left(\sum_i |w_i|\right)\max_i \|\Delta D_i \tilde p\|
\]

Namun, implementasi boleh memilih fail-safe yang lebih sederhana: bila bobot tidak finite, invalid, negatif, atau gagal validasi kontrak LBS, batalkan skip dan pakai jalur evaluasi penuh/diagnostic yang aman. Baseline FOLIO saat ini memvalidasi influence positif, finite, maksimal empat per point, dan total weight mendekati satu; syarat tersebut harus tetap dijaga.

**Upper-bound tanpa iterasi semua anchor**
- Simpan matriks bone deformation pada saat PathNode terakhir di-commit.
- Untuk setiap bone yang memengaruhi binding, hitung delta matrix dari committed matrix.
- Buat bounding box yang mencakup semua anchor dan seluruh control handle Bézier pada main contour serta setiap subpath.
- Karena displacement oleh delta affine matrix adalah affine terhadap posisi point, batas pada empat sudut bounding box memberi batas konservatif untuk seluruh isi kotak. Gunakan margin numerik yang aman.
- Transformasikan batas tersebut melalui node/world/view transform dan DPR ke physical screen pixels.
- Kompleksitas awal menjadi proporsional jumlah bone influence per binding dan empat corner evaluation, bukan jumlah anchor.

Pemeriksaan harus membandingkan terhadap **last committed matrices**, bukan frame sebelumnya, agar perubahan kecil tidak hilang. Topology, source geometry, node transform, binding, weights, camera/zoom, viewport, atau DPR yang berubah harus menginvalidasi cache sesuai dependensi.

**Temporal/visual safety**
- Ambang pixel adalah parameter eksperimen, bukan konstanta arsitektur; nilai 0,15 physical pixel tidak dikunci tanpa validasi.
- Ukur pada beberapa DPR, zoom, frame rate, kecepatan, easing, stroke width, kontras, dan bentuk kurva.
- Batasi waktu maksimum geometri boleh tertahan; error budget spasial saja tidak cukup menjamin temporal smoothness.
- Jika terlihat micro-stepping/judder, turunkan ambang atau nonaktifkan skip untuk binding tersebut.
- Disable skip untuk path terpilih, target interaksi presisi, atau saat hit testing membutuhkan geometri terbaru.
- Flush geometri presisi pada akhir playback, perubahan mode, dan export/final render.
- Bila topologi/source berubah atau bound tidak dapat dibuktikan, evaluasi dan commit penuh.

Penerapan harus membuktikan bahwa penghematan serialisasi/DOM lebih besar dari biaya menghitung bound. Geometric error bound bukan bukti tunggal kesetaraan persepsi atau rasterisasi.

### 6.3 2D Complex Rotor + Prepared Rest Rotor FK

Eksperimen ini dibangun di atas SoA scratch buffer `Float64Array` yang **sudah ada** pada `createRigFkScratchBuffer()`. Tujuannya bukan menemukan SoA dari nol, tetapi mengurangi konversi sudut world/parent berulang pada FK.

Representasikan orientasi 2D sebagai unit complex rotor:

\[
r=(\cos\theta,\sin\theta)
\]

Komposisi parent-child menjadi perkalian complex. Prepared rest rotor dapat dihitung sekali saat rig preparation; rotor untuk pose delta dinamis dihitung ketika input pose relevan berubah. Propagasi world orientation dapat menggunakan rotor tanpa mengubah world angle kembali menjadi sin/cos pada setiap parent-child step.

Batasan:
- Rotor menggantikan representasi rotasi saja, bukan translasi, scale, stretch, squash, atau affine world matrix.
- Non-uniform scale dan transformasi affine/shear yang diperlukan Path Skinning tetap dipertahankan.
- Nlerp tidak menjamin angular velocity konstan; SLERP/angle-based interpolation atau kebijakan lain dipilih sesuai kebutuhan.
- Antipodal dan rotasi tepat 180° membutuhkan tie-break jalur yang deterministik.
- Rotor tidak otomatis menghilangkan candy-wrapper collapse.

Bandingkan baseline dan prototipe pada 100, 500, dan 1.000 bone: jumlah trig function, waktu kernel, numeric error, memory allocation, GC, dan parity output world matrix/skin geometry. Jangan mengasumsikan semua trig bisa hilang pada pose dinamis.

### 6.4 5-Point Gauss–Legendre + Monotonic Inverse Arc-Length LUT

Target pertama adalah `cubicSegmentArcLength()` yang saat audit menggunakan polyline delapan langkah. Panjang cubic Bézier dihitung sebagai:

\[
L = \int_0^1 \|B'(t)\|\,dt
\]

Gunakan Gauss–Legendre 5 titik sebagai kandidat integrasi cepat pada segmen yang sesuai. Ini adalah pendekatan numerik, **bukan rumus eksak universal**. Cusp, derivative mendekati nol, degenerate segment, dan kurva ekstrem dapat membutuhkan subdivision/error check adaptif.

Untuk inverse arc-length:
1. Bangun cumulative length table yang monoton ketika curve/topology version berubah.
2. Cari interval dengan binary search.
3. Lakukan satu atau dua langkah Newton yang dibatasi interval.
4. Gunakan bisection jika turunan kecil, langkah keluar interval, atau residual tidak membaik.

Topology-Locked Subdivision dapat memakai exact de Casteljau splitting yang telah ada, tetapi tidak menyelesaikan semua contour correspondence. Titik awal, arah kontur, jumlah contour, segment matching, dan self-intersection tetap memerlukan aturan tersendiri.

Uji constant-speed Motion Path, Trim Path, dan Shape Morph; sertakan cusp/near-cusp, straight segment, closed contour, degenerate segment, serta toleransi panjang/inversi. Cache LUT berdasarkan versi geometry; jangan membangun tabel berat setiap frame.

---

## 7. Escalation escape hatch — Zero-String Selective Deformation Promotion

Selective promotion dari SVG path geometry ke Canvas2D menggunakan typed-array geometry merupakan **pintu eskalasi resmi**, bukan renderer default.

Gerbang aktivasi harus dipenuhi berurutan:

1. Stage 0 direct-DOM benchmark telah valid.
2. Coarse-Grained Rig/Binding Frontier telah diuji dan diterapkan bila terbukti menguntungkan.
3. Error-Bounded Path Commit telah diuji dan diterapkan hanya bila aman secara visual.
4. Profil ulang menunjukkan total frame budget masih gagal pada perangkat target dan Path Skinning/SVG geometry serialization tetap menjadi penyebab dominan.
5. Prototipe Canvas2D selektif meningkatkan total frame performance pada data representatif tanpa merusak fidelity yang disepakati, seleksi, hit testing, overlay editor, dan interaksi.

**Batas cakupan**
- Hanya PathNode deformasi berat yang sedang aktif dan memenuhi capability gate yang dipromosikan.
- DOM/SVG tetap menjadi sumber identitas, struktur interaksi, accessibility, serta overlay editor yang diperlukan.
- Canvas2D adapter harus menyediakan hit-test/selection proxy atau jalur fallback yang diuji.
- Fitur yang tidak didukung secara visual/semantik (misalnya marker, filter, blend, atau kebutuhan SVG khusus) tetap memakai SVG.
- Float32Array hanya dipilih bila error numerik terhadap baseline Float64Array berada dalam toleransi yang disetujui.
- Tidak ada penggantian seluruh Canvas Editor atau UI DOM.

16,67 ms adalah total frame budget pada 60 FPS, bukan jatah untuk Path Skinning. Keputusan tetap berbasis total frame time, dropped frames, dan perangkat target.

---

## 8. Motion Studio UX — satu workspace, editor kontekstual

Sasaran UX adalah satu Motion Studio Workspace dengan satu artboard, satu playhead, timeline kontekstual, dan inspector progresif. Ini **tidak** berarti seluruh AST atau editor domain dilebur.

1. **Satu timeline kontekstual:** transform/path/morph/rig/behavior tampil sebagai track groups; Bone Timeline muncul saat rig relevan dipilih.
2. **State chips sebelum graph:** Base/Hover/Pressed/Focus untuk kasus UI sederhana; graph lanjutan dibuka melalui Advanced Behavior.
3. **Rigging di kanvas:** penempatan joint/bone dan manipulasi handle dilakukan pada artboard; channel terkait muncul otomatis di timeline.
4. **Progressive inspector:** Duration, Easing, Delay, Spring, Loop menjadi kontrol awal; Blend Mode, IK, damping, Bone Mask, Blend Space, dan Secondary Motion berada di advanced section.
5. **Graph editor kontekstual:** Value Graph dan Speed Graph dibuka sesuai kebutuhan, bukan sebagai prasyarat setiap animasi.
6. **Node Logic tetap advanced:** visual authoring sederhana tidak dipaksa memahami flow/data graph, tetapi pengguna lanjutan tetap memiliki akses penuh.
7. **Satu pola interaksi:** state UI dan rig karakter memakai mental model yang konsisten tanpa menghilangkan kebutuhan kontrol domain masing-masing.

---

## 9. Invariants, non-goals, dan batas klaim

### 9.1 Invariants

1. **No per-tick Preact render:** animation clock tick tidak boleh memicu Preact render pada setiap frame. Snapshot timeline/inspector dapat diperbarui pada frekuensi lebih rendah (sekitar 100 ms sebagai titik awal), dan seluruh workspace harus diprofilkan. Ini bukan janji bahwa tidak pernah ada render Preact selama playback; render UI yang ter-throttle tetap diperbolehkan.
2. **No new direct production dependency:** pertahankan kebijakan satu direct production dependency Preact. Kernel menggunakan TypeScript murni, typed arrays, dan Web API standar.
3. **Canonical AST stays clean:** velocity buffers, scratch arrays, layout snapshots, frame caches, replay tape, dan diagnostic snapshots adalah transient runtime/debug state, bukan isi canonical `.flop`.
4. **Full-evaluation fallback:** setiap optimasi sparse/skip harus mempunyai fallback aman ke jalur kanonis.
5. **Deterministic conflict policy:** pose/property conflict diselesaikan secara eksplisit dan dapat diuji, bukan akibat urutan mutasi object.
6. **Export specialization:** exported artifact hanya membawa modul yang dibutuhkan; editor runtime dan Preact tidak ikut dibundel tanpa kebutuhan target.
7. **Low-spec first:** kompleksitas scheduler/cache harus dibuktikan lebih murah daripada pekerjaan yang dihemat pada perangkat target.

### 9.2 Non-goals

- Tidak membangun ulang semua fitur Motion sekaligus.
- Tidak menyatukan tiga domain AST menjadi graph monolitik.
- Tidak mewajibkan Canvas2D, WebGL, WASM, Rust, atau dependency produksi baru.
- Tidak menjadikan Replay Tape sebagai analytics/perekam permanen aktivitas pengguna.
- Tidak menjanjikan kompatibilitas semua fitur Motion pada semua export target tanpa capability report.
- Tidak membuat klaim “belum pernah ada di dunia” atau “mengalahkan Rive/Framer” tanpa audit kompetitor dan benchmark komparatif.

### 9.3 Klaim yang belum boleh dibuat

ADR ini belum membuktikan:
- FPS meningkat atau milidetik tertentu dihemat.
- Error visual selalu tidak terlihat pada seluruh display/browser.
- Paritas raster 100% lintas browser dan target output.
- Semua dependency frontier lebih cepat dari full evaluation.
- Rotor lebih cepat daripada affine baseline pada semua rig.
- Gauss–Legendre 5 titik selalu cukup untuk seluruh kurva.
- Keunggulan absolut terhadap Rive, Motion (Framer Motion), Spine, atau Lottie.

Keunggulan FOLIO harus dibuktikan melalui kualitas integrasi responsive layout + rig + morph + interaction, authoring UX, ukuran runtime ekspor, konsumsi memori, dan benchmark pada perangkat rendah.

---

## 10. Roadmap implementasi dan exit gates

| Stage | Fokus | Exit Gate |
|---|---|---|
| **0 — Forensic Baseline & Correctness** | Perbaiki/konfirmasi breakpoint, property ownership, command handoff; buat benchmark direct-DOM murni 1.500/5.000/24.576 anchor. | Unit/browser tests terkait PASS; baseline Math/Serialization/DOM/Browser Rendering/Workspace UI tersimpan dan dapat direproduksi. |
| **1 — Contracts & Kernel Foundation** | Tiga AST mandiri; Typed Signal Bus; Pose Composer; skema Semantic Layout Anchor; migrasi Single-Source Kernel secara bertahap. | Command ordering/lifecycle dan property ownership teruji; anchor validator anti-cycle; sekurangnya satu kernel pilot dipakai bersama oleh Native dan satu export target; tidak ada duplikasi baru untuk kernel yang telah dimigrasikan. |
| **2A — Coarse-Grained Frontier** | Rig-level dan Path-Binding-level version/epoch invalidation. | Kesetaraan numerik dengan full evaluation pada unchanged/partial/ancestor/constraint/full dirty; benchmark menunjukkan manfaat bersih pada perangkat target. |
| **2B — Error-Bounded Path Commit** | Path geometry upper bound dan commit gate khusus atribut SVG `d`. | Bound konservatif lolos property-based tests; no stale selection/hit testing; temporal visual tests tidak menunjukkan micro-judder; final flush selalu presisi. |
| **3 — Numerical Kernel Experiments** | Rotor FK dan Gauss–Legendre/inverse LUT diuji terpisah. | Kandidat baru mengungguli baseline tanpa melewati toleransi numerik, memory/GC, dan visual regression; jika tidak, baseline dipertahankan. |
| **4 — Responsive Rigging & Velocity Continuity** | Runtime Semantic Anchor dan velocity continuity per channel. | Tidak ada DOM geometry read tiap RAF; tidak ada layout feedback; IK constraint tetap valid; morph hanya menjembatani topology yang cocok; fallback reflow deterministik. |
| **5 — Motion Studio UX, Authoring & Forensics** | Workspace unified; Inverse Pose Fitting; Ghost Stage; Replay Tape setelah Virtual Clock dan IO Boundary. | No per-tick Preact render terjaga; authoring/forensics tidak masuk export runtime normal; replay async Network/Delay/Resize lolos determinism tests; UX menjaga akses advanced editing. |

Stage dapat dipecah menjadi pull request kecil. Setiap PR harus mempunyai scope jelas, baseline test, benchmark relevan, rollback path, dan CI hijau sebelum merge. Tidak ada kewajiban mengaktifkan semua eksperimen hanya karena sudah tercantum di ADR.

---

## 11. Rollback dan keputusan penghentian

- Jika Coarse-Grained Frontier tidak mengurangi total biaya, pertahankan full evaluation dan hapus scheduler yang tidak memberi manfaat.
- Jika Path Commit menghasilkan micro-judder, mismatch hit testing, atau penghematan tidak sebanding dengan bound calculation, nonaktifkan skip untuk binding terkait.
- Jika Rotor atau Gauss–Legendre tidak lebih cepat dalam workload representatif atau gagal toleransi akurasi, pertahankan kernel lama.
- Jika Single-Source Kernel menyebabkan bundle membesar, kemampuan CSP hilang, atau export parity mundur, pecah modul/adapter dan perbaiki bundling tanpa mengembalikan duplikasi rumus.
- Jika Inverse Pose Fitting tidak dapat menghasilkan solusi yang stabil/unik, tampilkan residual dan batasi ke workflow bantuan authoring, bukan auto-write AST.
- Jika replay tidak dapat mengendalikan sumber async tertentu, tandai sumber tersebut sebagai nondeterministic/external dan jangan mengklaim replay deterministik untuk skenario itu.
- Canvas2D escape hatch hanya dibuka jika seluruh gerbang §7 terpenuhi.

---

## 12. Referensi implementasi pada baseline audit

Path berikut adalah titik awal audit, bukan pernyataan bahwa fitur yang dijelaskan sudah sepenuhnya sesuai arsitektur target:

- `src/app/workspace/useMotionPlayback.ts`
- `src/app/workspace/useWorkspaceLogicRuntimeSnapshot.ts`
- `src/app/workspace/useStateMachinePlayback.ts`
- `src/engines/animation/runtimeContracts.ts`
- `src/engines/animation/stateMachineEvaluator.ts`
- `src/engines/animation/blendSpace2D.ts`
- `src/engines/animation/boneAnimation.ts`
- `src/engines/animation/secondaryMotion.ts`
- `src/engines/rig/fkEvaluator.ts`
- `src/engines/rig/secondaryMotionKernel.ts`
- `src/engines/rig/pathSkinningKernel.ts`
- `src/engines/rig/pathSkinningRuntime.ts`
- `src/core/document/pathMorph/contourMath.ts`
- `src/engines/animation/boneRigCodegen.ts`
- `src/engines/animation/stateMachineCodegen.ts`
- `src/engines/animation/pathSkinningCodegen.ts`
- `src/engines/animation/stateMachineCodegen/reactHookEmitter.ts`
- `src/engines/canvas/animationFrameBridge.ts`
- `src/app/workspace/MotionTimelinePanel.tsx`
- `src/app/workspace/BoneAnimationTimeline.tsx`
- `src/app/workspace/StateMachinePanel.tsx`
- `src/app/workspace/PrototypeStateGraph.tsx`
- `src/app/workspace/NodeLogicWorkspace.tsx`
- `src/app/workspace/MotionGraphEditor.tsx`

**Keputusan akhir:** FOLIO mengutamakan satu model komunikasi, satu penyelesai pose final, dan satu sumber matematika runtime—dengan AST domain tetap mandiri, optimasi berbasis bukti, fallback yang aman, serta pengalaman Motion Studio yang ringan bagi perangkat pengguna.
