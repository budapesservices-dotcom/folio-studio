# ADR: FOLIO Unified Canvas Workspace Architecture

- **Status:** Accepted
- **Date:** 2027-01-02
- **Baseline Commit:** \`9e5c35be6b126506803be82280693acf0a42e537\`
- **Supersedes:** Dual-canvas workspace (MainCanvasWindow + ComponentCanvasWindow) dan shadow-buffer editing Component Master sebagaimana dijelaskan pada WORKSPACE_ARCHITECTURE_V1.md.
- **Preserves:**
  - FOLIO_PROTOTYPE_DOCK_AND_MAP_ARCHITECTURE.md: satu renderer editor utama, dua proyeksi Dock/Map, dan PrototypeScopeAST.
  - Kompatibilitas penuh skema .flop v2; tidak ada perubahan skema file yang breaking.
  - Pemisahan canonicalDocument (untuk edit AST/Direct Selection) dari resolved render document (untuk tampilan visual).
  - Local-first, Native Engine First, satu canonical Project AST, dan tanpa production dependency baru.

---

## 1. Prinsip Arsitektur Inti

> **One Project. One Canonical Store. One Editing Context. One History. One Primary Mounted Canvas Renderer.**

Page dan Component tetap merupakan dua jenis dokumen yang berbeda secara semantik dan kapabilitas. Keduanya bukan dua aplikasi editor paralel dengan dua project store dan dua command client yang saling disinkronkan.

Editor berpindah di antara dokumen-dokumen tersebut melalui satu konteks edit aktif yang diidentifikasi oleh DocumentAddress. Workspace UI state tetap terpisah dari canonical Project AST: kamera, seleksi, anchor, tool preference, panel collapse, dan navigation stack tidak boleh tanpa sengaja menjadi bagian dari data desain atau skema .flop.

### 1.1 Identitas dan batas kepemilikan

- DocumentAddress adalah identitas dokumen yang otoritatif. Document ID saja tidak cukup karena ID node atau dokumen dapat berulang pada Page dan Component yang berbeda.
- DocumentAddress harus memuat projectId, owner.kind, owner.id, dan documentId. Seluruh pemeriksaan target, cache, history grouping, selection memory, dan scene switching menggunakan empat bagian tersebut.
- ActiveDocumentTarget dan EditorTarget lama hanya boleh menjadi adapter/selector kompatibilitas selama migrasi. Keduanya bukan sumber identitas dokumen kedua.
- Jika EditingContext tetap mengekspos projectId atau target untuk kemudahan UI, nilainya harus diturunkan dari documentAddress atau dijaga oleh invariant yang sama. Jangan biarkan dua representasi otoritatif dapat berbeda.
- Workspace UI memory bersifat runtime/UI state. EditingContextFrame, selectionByDocument, kamera, dan panel memory tidak ditulis ke .flop, tidak mengubah AST, dan tidak ikut diekspor sebagai konten desain.

---

## 2. Keputusan Arsitektur Terkunci

### D1. Live-Commit ke Satu Canonical Store (Tanpa Shadow Buffer)

- Edit Component Master dikirim langsung melalui Native Command ke satu CanonicalEditorStore yang memegang canonical Project.
- Setelah jalur pengganti terbukti aman, hapus secara bertahap componentStore, componentCommandClient, componentCanvasSync.ts, project semu folio-component-canvas, autosave buffer, export overlay buffer, serta tombol manual Update Master. Tombol tersebut diganti dengan indikator status tersimpan yang jujur terhadap status persistensi.
- Tidak ada Discard lokal yang mengembalikan state dengan memotong indeks history seperti entryHistoryIndex. Cara tersebut dapat membatalkan transaksi lintas konteks yang terjadi setelah indeks itu dibuat, termasuk perubahan global seperti design token.
- Perlindungan berikut wajib dipertahankan:
  - Optimistic revision check expectedProjectRevision pada Native Command.
  - Revision-fenced autosave dan deteksi konflik multi-tab pada useProjectFileLifecycle.ts.
  - Durability rollback saat kegagalan penyimpanan IndexedDB pada componentDeletion.ts.
  - Tidak ada klaim tersimpan sebelum persistensi benar-benar berhasil.
- Jangan menghapus shadow buffer hanya karena satu jalur command sudah berhasil. Penghapusan menunggu seluruh gate Phase B1, B2, C, dan F yang relevan.

### D2. Addressed Command Engine dan Pemisahan Otorisasi Store

- DocumentAddress (projectId, owner: { kind: 'page' | 'component', id }, documentId) wajib mengalir utuh dari NativeCommandTarget melalui nativeCommandExecutor.ts, nativeCommandRegistry.ts, sampai ke editorReducer dan helper updateDocumentByAddress().
- Dilarang melakukan fallback implisit ke activePageId, getActiveDocument(), atau dokumen aktif ketika sebuah command sudah menyatakan target address.
- Command lama yang secara semantik Page-only harus diubah menjadi target Page eksplisit pada boundary adapter. Tidak boleh menyamarkan target yang hilang dengan membaca Page aktif.
- Routing mencakup operasi generik node.create, node.transform, node.delete, node.update, layer.move, path/vector, serta resource milik Component seperti animation dan State Machine. Resource milik Component harus dimutasi pada Component Master yang dituju, bukan disimpan tersembunyi di Page atau buffer lain.
- Identitas Store tunggal dipisahkan dari asal command (source.workspace) dan otorisasi resource. Workspace/source menyatakan asal interaksi atau jalur pemanggil; DocumentAddress menentukan resource target; permission/capability menentukan apakah operasi itu diizinkan.
- Permission diperiksa berdasarkan aksi dan resource yang dituju. Memiliki satu Store tidak berarti semua command otomatis boleh mengubah semua resource.
- Address yang menunjuk project, owner, atau document yang tidak ada harus ditolak secara deterministik. Jangan mengalihkan mutasi ke dokumen lain.
- Semua operasi yang dapat menambah atau mengubah relasi Component Instance harus tetap melewati validasi graph dan cycle guard yang berlaku.

### D3. Validasi Incremental Component, Trusted Transaction Marking, dan Delta History

- Tambahkan fast-path validasi incremental untuk mutasi node lokal di dalam satu Component pada validateProjectIncremental() di src/core/document/validation.ts.
- Fast-path hanya boleh dipakai jika perubahan terbukti lokal dan tidak mengubah struktur graph lintas Component. Perubahan create/delete/relink Component Instance, componentId, variants, slots, ownership, atau relasi graph harus menjalankan pemeriksaan graph/validasi struktural yang sesuai, termasuk validateComponentGraphAcyclic().
- Hasil incremental harus setara dengan validateProject() untuk seluruh invariant yang relevan. Bila classifier tidak dapat membuktikan perubahan aman, gunakan jalur validasi penuh.
- Tutup celah validasi ulang pada final candidate executeTransaction() dengan menggunakan mekanisme tepercaya markValidatedFrozenProject() setelah kandidat Project akhir yang tepat telah melewati validasi yang diwajibkan. Tandai object Project immutable yang persis sama dengan object yang akan di-commit; jangan menandai object lama, object hasil clone lain, atau kandidat sebelum validasi selesai.
- Pertahankan mekanisme trusted marker yang sudah digunakan oleh jalur single-command. Jalur single-command saat ini sudah menghindari pengulangan validasi AST Project melalui marker bersama; jangan merusaknya atau menambah jalur bypass baru.
- Dilarang menambahkan boolean publik skipValidation. Store tetap memeriksa integritas EditorState, history, revision, ownership, authorization, dan invariant lain. Trusted marker hanya menghindari pengulangan validasi Project AST atas object immutable yang telah divalidasi oleh executor.
- Tambahkan delta node-level untuk Component pada deltaHistory.ts. Hindari menyimpan snapshot penuh beforeComponent/afterComponent untuk setiap perubahan node frekuensi tinggi seperti drag, nudge, atau direct manipulation. Metadata Component yang memang berubah tetap harus direkam secara benar.
- historyGroupKey dan coalesceKey wajib menyertakan DocumentAddress empat bagian secara collision-safe. Burst edit Page dan Component tidak boleh tergabung meski nodeId, operationId, atau tool sama.
- Setiap transaksi history menyimpan primaryFocusAddress: DocumentAddress | null dan affectedDocumentAddresses: readonly DocumentAddress[].
  - primaryFocusAddress menunjuk dokumen utama yang harus difokuskan setelah Undo/Redo.
  - affectedDocumentAddresses mencatat seluruh dokumen yang benar-benar dimutasi oleh transaksi, termasuk transaksi lintas dokumen.
  - null pada primaryFocusAddress hanya untuk transaksi yang benar-benar project-global dan tidak mempunyai dokumen AST utama yang harus difokuskan, misalnya perubahan design token global.
- Larangan silent undo: Undo/Redo atas transaksi yang mengubah AST dokumen wajib mengembalikan primaryFocusAddress kepada UI. Jika address tersebut masih valid, editor fokus ke dokumen itu dan memberi notifikasi ketika berbeda dari konteks aktif. Jika dokumen sudah tidak ada, resolver menjalankan fallback deterministik. Transaksi global murni dengan primaryFocusAddress null tetap berada pada konteks aktif.

### D4. Context Navigation Stack, Deterministic Back, dan Workspace UI Memory

EditorTarget = 'main' | 'component' tidak lagi menjadi identitas dokumen. Model konteks yang dituju:

    export type DocumentAddressKey = string; // serialized tuple [projectId, owner.kind, owner.id, documentId]

    export type ActiveDocumentTarget =
      | { kind: 'page'; pageId: string; documentId: string }
      | { kind: 'component'; componentId: string; documentId: string };

    export interface EditingContextFrame {
      address: DocumentAddress;
      via?: NativeNodeRef; // instance pada dokumen induk yang membuka dokumen ini
      returnSelection: readonly string[];
    }

    export interface EditorCapabilities {
      canEditVectorAndDrawingTools: true;
      canEditRigAndAnimation: true;
      canEditPageRouteAndSeo: boolean;
      canEditPageSettings: boolean;
      canEditComponentVariants: boolean;
      canEditComponentSlots: boolean;
      canEditComponentContract: boolean;
      canEditComponentArtboard: boolean;
      canEditResponsiveBreakpoints: boolean;
      supportedTools: ReadonlySet<CanvasToolId>;
    }

    export interface EditingContext {
      projectId: string; // harus sama dengan documentAddress.projectId
      target: ActiveDocumentTarget; // projection dari documentAddress, bukan sumber identitas kedua
      documentAddress: DocumentAddress;
      capabilities: EditorCapabilities;
      stack: readonly EditingContextFrame[];
    }

    export interface DocumentWorkspaceMemory {
      address: DocumentAddress;
      camera: CanvasViewState | null;
      selectedNodeIds: readonly string[];
      selectedAnchors: readonly AnchorRef[];
      activeAnchor: {
        nodeId: string;
        pointIndex: number;
        contourId?: string;
        pointId?: string;
      } | null;
      collapsedLayerIds: readonly string[];
    }

- DocumentAddressKey menggunakan serialisasi tuple empat elemen yang collision-safe, misalnya JSON encoding dari array tuple bertipe. Jangan menggabungkan ID mentah dengan separator yang dapat muncul di dalam ID.
- ActiveDocumentTarget adalah projection untuk UI dan kompatibilitas; documentAddress adalah sumber kebenaran.
- EditingContextFrame bersifat ephemeral dan tidak diserialisasi ke .flop. Frame root tidak memiliki via. Frame child menyimpan via yang menunjuk Component Instance pada parent document.
- Validasi tiga syarat via pada Back (isValidNavigationVia):
  1. via.document sama persis dengan parent.address.
  2. via.nodeId masih ada pada dokumen induk dan node tersebut bertipe component-instance.
  3. componentId pada instance masih sama dengan child.address.owner.id.
- Aturan Back dan reconcile deterministik melalui pure resolver, bukan rangkaian efek UI:
  1. Parent masih ada dan via valid: pulihkan selection ke [via.nodeId].
  2. Parent masih ada tetapi via tidak valid: pulihkan returnSelection yang masih eksis pada parent document.
  3. Parent sudah dihapus atau tidak lagi dapat di-resolve: pop berantai hingga ditemukan frame valid.
  4. Tidak ada frame valid tersisa: fallback ke project.activePageId jika Page tersebut masih ada; jika tidak, pilih Page pertama yang valid.
  5. Navigasi UI tidak boleh mengubah canonical activePageId hanya untuk merepresentasikan dokumen yang sedang dibuka di editor.
- Stack harus direconcile terhadap perubahan Project/Undo/Redo sebelum konteks stale dirender sebagai aktif. Jangan mengandalkan useEffect bertingkat yang baru membersihkan konteks setelah satu frame UI menampilkan target yang tidak valid.
- Jika parent masih ada tetapi via stale, returnSelection difilter berdasarkan keberadaan node pada parent document. Pemeriksaan selection selalu dilakukan dalam address parent tersebut, bukan dengan mencari nodeId secara global.
- Workspace UI state disimpan per DocumentAddressKey: camera, selectedNodeIds, selectedAnchors, activeAnchor, collapsedLayerIds, serta state dokumen lain yang memang perlu dipulihkan.
- Ekspos selector terderivasi selectedNodeIds sebagai jembatan migrasi untuk panel dan test lama. Selector tersebut membaca memory berdasarkan active address; jangan menjadikan satu array selection global sebagai sumber kebenaran.
- activeTool tidak disimpan per dokumen. Simpan preferredToolByMode (design | animation) secara global di workspace, lalu hitung effectiveTool = resolveEffectiveTool(preferred, capabilities). Fallback sementara ke select tidak boleh menghapus preferensi asli user.
- Pruning memory menghapus atau menandai state address yang sudah tidak valid. Jangan memindahkan selection, camera, atau anchor ke dokumen lain hanya karena documentId atau nodeId kebetulan sama.

### D5. Universal Tool Rail dan Contextual Capabilities

- Katalog tool gambar, layout, seleksi, vektor, dan rig yang semantik operasinya valid harus tersedia pada Page maupun Component: Select, Direct Selection, Lasso, Magic Wand, Frame, Shape, Text, Pen, Anchor Point, Smooth, Scissors, Rotate, Scale, serta tool Rig/Animation yang didukung runtime.
- Ketersediaan tool tidak berarti semua panel atau properti level dokumen harus identik. EditorCapabilities membedakan Route/SEO/Page Settings dari Variants/Slots/Master Contract/Component Artboard Controls.
- Responsive/breakpoint tidak boleh dikunci permanen sebagai Page-only tanpa keputusan domain dan model layout yang eksplisit. Component Artboard dapat memperoleh capability terkait bila model dan renderer memang mendukungnya.
- Tool rail universal tidak boleh memaksa command yang tidak didukung dokumen. resolveEffectiveTool harus memilih fallback yang valid tanpa menghancurkan preferredToolByMode.
- Registry tetap menjadi sumber deklarasi tool dan capability. Jangan membuat daftar tool kedua yang drift dari studioRegistry.ts.

### D6. One Primary Mounted Canvas dan Lazy Instance Propagation

- Workspace editor utama mempertahankan tepat satu instance primary editing <Canvas /> tetap mounted selama sesi editing dan selama perpindahan konteks Page/Component. Jangan melakukan remount dengan key={documentKey} sebagai mekanisme normal perpindahan dokumen.
- Ketentuan satu Canvas berlaku untuk renderer editing utama. Thumbnail, preview read-only, export renderer, Prototype snapshot, dan visualisasi terisolasi yang bukan editor aktif tidak otomatis dilarang; semuanya harus dibedakan secara eksplisit agar acceptance test tidak salah menghitung renderer non-editing sebagai editor kedua.
- Pergantian dokumen menggunakan prosedur sinkron switchDocumentContext(nextAddress):
  1. Hentikan penerimaan input pointer baru pada canvas lama.
  2. Jalankan Abort-First gesture cancellation untuk sesi input aktif.
  3. Jalankan flushPendingNudge() pada command client yang terikat ke dokumen lama, lalu tutup coalesced edit/history group lama dengan address lama.
  4. Lepaskan pointer capture dan batalkan seluruh RAF, freehand queue, pan/viewport queue, serta pekerjaan interaksi yang masih tertunda.
  5. Simpan camera, selection, anchor, dan layer workspace memory dokumen lama.
  6. Ganti scene menggunakan empat bagian DocumentAddress; bukan hanya document.id.
  7. Rebuild atau invalidate spatial index/cache yang address-scoped.
  8. Bersihkan hover, preview, inline text edit, ephemeral anchor, custom pivot, dan state interaksi lain yang tidak boleh bocor.
  9. Pulihkan camera dan selection tervalidasi untuk dokumen tujuan; hitung effectiveTool dari preferred tool dan capabilities tujuan.
- Nudge/command yang di-flush harus menggunakan callback lama yang terikat pada address lama. Tidak boleh mengirim sisa gesture ke command client dokumen tujuan.
- Kegagalan atau pembatalan switch tidak boleh meninggalkan pointer capture, gesture session, RAF, preview, atau history group setengah terbuka.
- Pertahankan perbedaan canonicalDocument (AST sumber yang boleh diedit, khususnya untuk Direct Selection) dan resolved render document (hasil resolver/Auto Layout/animation untuk visual). Jangan pernah mengirim resolved render output ke jalur mutasi canonical AST.
- Resolusi perubahan Component Master ke instance bersifat lazy on-read pada seluruh jalur: Canvas, thumbnail, Prototype, preview, dan export. Jangan melakukan eager fan-out ke Page non-aktif.
- Pertahankan validateComponentGraphAcyclic(), batas kedalaman graph 16, dan recursion/visited guard pada jalur rendering/resolution. Instance override tetap mempertahankan override-nya ketika master berubah; instance tanpa override membaca master terbaru melalui resolver.
- Existing Prototype Dock/Map architecture tetap berlaku: satu primary renderer untuk scope aktif, proyeksi Dock/Map, serta PrototypeScopeAST untuk page:<id> dan component:<id>.

---

## 3. Larangan Keras (Hard Guardrails)

1. **JANGAN** mengaktifkan Live-Commit atau menghapus componentStore/componentCanvasSync sebelum seluruh Phase B1 dan B2 lulus.
2. **JANGAN** menghapus buffer autosave, export overlay, recovery, atau durability rollback sebelum Phase C dan F.1/F.2 lulus sesuai tanggung jawab masing-masing.
3. **JANGAN** mengubah skema .flop v2 atau membuat migration file format hanya untuk menyimpan EditingContext/workspace UI memory.
4. **JANGAN** menambahkan production dependency baru. Gunakan Native Engine First dan dependency yang sudah ada.
5. **JANGAN** mengerjakan lebih dari satu Micro-Step dalam satu iterasi/commit.
6. **JANGAN** membungkam test gagal, menurunkan coverage secara manipulatif, atau menambah public skipValidation flag.
7. **JANGAN** menggunakan fallback ke activePageId untuk command yang sudah memiliki DocumentAddress eksplisit.
8. **JANGAN** menghapus proteksi revision fencing, multi-tab conflict, transaction ownership, graph validation, atau persistence rollback demi menyederhanakan arsitektur.
9. **JANGAN** menjadikan renderer thumbnail/preview sebagai editor kedua. Hanya satu primary editing Canvas yang menerima command mutasi untuk konteks aktif.
10. **JANGAN** mengklaim benchmark, browser test, atau CI lulus sebelum hasil aktual tersedia.

---

## 4. Rencana Eksekusi Bertahap (20 Micro-Steps — Alon-Alon Asal Kelakon)

> **Aturan kerja per step:** Setiap Micro-Step selesai dengan (1) diff terbatas pada file target step tersebut, (2) npm run check lulus tanpa error, (3) test spesifik step lulus, dan (4) satu commit kecil yang bersih sebelum lanjut. Jika step membutuhkan perubahan kontrak lintas-file yang tidak dapat dipisahkan tanpa membuat intermediate state tidak valid, pecah lagi menjadi sub-step aditif; jangan menyelundupkan scope step berikutnya.

### Phase A — Context Foundation (100% Aditif, Zero-Breaking)

- **Step A.1 — Address Key, Capabilities, dan Preferred/Effective Tool**
  - **Target:** src/app/unifiedEditingContext.ts (baru), tests/unifiedEditingContextA.test.ts (baru).
  - **Kerja:** Implementasi serializeDocumentAddress (tuple empat bagian collision-safe), areDocumentAddressesEqual, createPageDocumentAddress, createComponentDocumentAddress, resolveDocumentByAddress, resolveEditorCapabilities, dan resolveEffectiveTool. preferredToolByMode tidak destruktif dan dipisahkan dari effectiveTool.
  - **Gate:** Uji Page/Component dengan documentId sama, ownerId berbeda, projectId berbeda, ID dengan karakter separator, address tidak valid, capability fallback, dan preferensi tool yang dipulihkan. Jalankan npm run check dan npx vitest run tests/unifiedEditingContextA.test.ts.

- **Step A.2 — EditingContextFrame Stack, 3-Check via, dan WorkspaceUiMemoryState**
  - **Target:** src/app/unifiedEditingContext.ts, tests/unifiedEditingContextA.test.ts.
  - **Kerja:** Implementasi isValidNavigationVia (tiga syarat ketat), pushContextFrame, popContextFrame, reconcileContextStack, getDocumentWorkspaceMemory, setDocumentWorkspaceMemory, resolveActiveDocumentSelection, dan pruneStaleDocumentMemory.
  - **Gate:** Uji navigasi nested Home / Card / Button, via node hilang, via bukan component-instance, componentId berubah, parent dihapus, cascade pop, duplicate nodeId isolation, selection filtering, dan memory pruning. Jalankan npm run check dan test spesifik Phase A.

---

### Phase B1 — Addressed Command Engine

- **Step B1.1 — updateDocumentByAddress() pada editorReducer**
  - **Target:** src/app/editorReducer.ts (atau modul reducer dokumen terkait), tests/addressedCommandEngineB1.test.ts (baru).
  - **Kerja:** Tambahkan helper murni updateDocumentByAddress(project, address, updater) dan dukung targetAddress eksplisit pada aksi mutasi dokumen. Jika targetAddress diberikan tetapi tidak valid, reject/no-op secara eksplisit. Tidak ada fallback ke activePageId. Aksi Page-only lama harus resolve menjadi Page address eksplisit di boundary adapter.
  - **Gate:** Uji mutasi Page dan Component dengan nodeId kembar agar tidak saling memengaruhi; uji address lintas project dan address yang sudah dihapus.

- **Step B1.2 — Alirkan DocumentAddress melalui nativeCommandRegistry (Node dan Component Resources)**
  - **Target:** src/app/nativeCommandRegistry.ts, tests/addressedCommandEngineB1.test.ts.
  - **Kerja:** Pastikan adapter command node.create, node.transform, node.delete, node.update, layer.move, path/vector, animation, dan State Machine meneruskan DocumentAddress target eksplisit ke reducer. Resource Component harus diubah pada owner Component yang benar.
  - **Gate:** Uji command generik, animation, dan State Machine pada Component Master benar-benar mengubah Component yang dituju, bukan Page aktif. Uji juga Page command tidak menyentuh Component.

- **Step B1.3 — Buka Routing Umum dan Pisahkan Otorisasi di nativeCommandExecutor**
  - **Target:** src/app/nativeCommandExecutor.ts, tests/addressedCommandEngineB1.test.ts.
  - **Kerja:** Ganti whitelist sempit allowComponentDocument yang saat ini hanya membuka operasi tertentu dengan resolusi DocumentAddress plus permission/capability resource. Pisahkan identitas Store dari source.workspace dan otorisasi target. Semua insert/paste/relink Component Instance tetap menjalankan graph validation dan cycle guard.
  - **Gate:** Jalankan npm run check, test addressed command, dan seluruh test Native Command yang relevan. Tidak boleh ada command Component yang jatuh ke active Page.

---

### Phase B2 — Incremental Validation dan Delta History Component

- **Step B2.1 — Fast-Path Validasi Component dan Trusted Transaction Marking**
  - **Target:** src/core/document/validation.ts, src/app/nativeCommandExecutor.ts, tests/componentValidationHistoryB2.test.ts (baru).
  - **Kerja:** Tambahkan fast-path incremental untuk mutasi node lokal dalam satu Component; lakukan full/graph validation untuk perubahan struktural atau hubungan lintas Component. Pada executeTransaction(), tandai exact final immutable Project candidate menggunakan markValidatedFrozenProject() hanya setelah kandidat itu melewati validasi yang diwajibkan. Pertahankan marker single-command yang sudah ada. Jangan membuat flag skipValidation.
  - **Gate:** Uji paritas hasil incremental vs validateProject() untuk kelas mutasi yang didukung; uji bahwa mutasi struktural mengambil full/graph validation; verifikasi commit transaction tidak mengulang validasi AST Project pada Store untuk object kandidat yang sama, sementara pemeriksaan EditorState/history/revision/ownership tetap berjalan.

- **Step B2.2 — Delta Node Component dan 4-Tuple historyGroupKey**
  - **Target:** src/engines/history/deltaHistory.ts, src/engines/history/opSignature.ts, tests/componentValidationHistoryB2.test.ts.
  - **Kerja:** Tambahkan representasi delta node-level untuk Component agar drag/edit frekuensi tinggi tidak menyimpan snapshot penuh Component. Sertakan DocumentAddress empat bagian pada coalesceKey/historyGroupKey.
  - **Gate:** Uji coalescing Page vs Component tetap terpisah meskipun nodeId dan operationId sama; undo/redo menghasilkan AST identik; ukur memory dan timing benchmark pada Component 1.000 node.

- **Step B2.3 — primaryFocusAddress dan Anti-Silent Undo/Redo Resolver**
  - **Target:** src/engines/history/deltaHistory.ts, src/app/editorReducer.ts, tests/componentValidationHistoryB2.test.ts.
  - **Kerja:** Simpan primaryFocusAddress dan affectedDocumentAddresses per transaksi history. Kembalikan target fokus deterministik saat undo/redo. Untuk transaksi lintas dokumen, catat semua address terdampak dan gunakan primaryFocusAddress yang eksplisit. null hanya untuk perubahan project-global tanpa dokumen AST utama.
  - **Gate:** Edit Component -> pindah Page -> Undo mengembalikan fokus Component dan memberi notifikasi. Transaksi global token -> Undo mengembalikan null dan tidak memindahkan fokus. Dokumen yang telah dihapus menggunakan fallback deterministik. Jalankan npm run check dan test history serta Direct Selection coalescer yang relevan.

---

### Phase C — Single Canonical Store dan Live-Commit

- **Step C.1 — Jembatan selectionByDocument dan Validasi Selection per Address**
  - **Target:** src/app/editorStore.ts, src/app/editorContext.ts, tests/unifiedCanonicalStoreC.test.ts (baru).
  - **Kerja:** Simpan selection aktif di WorkspaceUiMemoryState per DocumentAddressKey. Validasi selection terhadap activeAddress, bukan hanya getActiveDocument(project)/activePageId. Ekspos selector terderivasi selectedNodeIds untuk kompatibilitas panel lama; jangan menyimpan satu selection global sebagai sumber kebenaran.
  - **Gate:** Memilih layer di Component ketika activePageId tetap Home Page lolos validasi dan tidak mengubah activePageId. Page/Component dengan nodeId sama menyimpan selection berbeda.

- **Step C.2 — Satu CanonicalEditorStore dan Document-Aware WorkspaceCommandClient**
  - **Target:** src/app/mainCanvasCommandClient.ts, src/app/useWorkspaceStores.ts, tests/unifiedCanonicalStoreC.test.ts.
  - **Kerja:** Generalisasikan workspace command client agar membaca activeAddress dari EditingContext, bukan mengasumsikan getActivePage(project). Aktifkan Live-Commit Component langsung ke satu CanonicalEditorStore dengan expectedProjectRevision aktif.
  - **Gate:** Edit Component Master langsung masuk canonical Project; instance tanpa override merefleksikan perubahan melalui lazy on-read; instance dengan override tetap utuh; AST Page yang tidak dituju tidak termutasi.

- **Step C.3 — Hapus Shadow Store, componentCanvasSync, dan Tombol Update Master**
  - **Target:** src/app/useWorkspaceStores.ts, src/app/useComponentMasterLifecycle.ts, hapus src/app/componentCanvasSync.ts.
  - **Kerja:** Lepas componentStore, componentCommandClient, dan project buffer folio-component-canvas. Ganti tombol Update Master dengan indikator status tersimpan. Pertahankan componentDeletion.ts sebagai transaksi project dengan durability rollback.
  - **Gate:** rg "componentCanvasSync|folio-component-canvas" src/ menghasilkan nol hasil yang relevan. npm run check dan seluruh test Phase A-C lulus. Uji rollback dan stale revision sebelum buffer dihapus.

---

### Phase D — Unified Mounted Canvas dan Breadcrumb

- **Step D.1 — switchDocumentContext() Sinkron pada Mounted Canvas**
  - **Target:** src/engines/canvas/Canvas.tsx, src/app/canvasContextCoordinator.ts (baru), tests/unifiedCanvasSwitchD.test.tsx (baru).
  - **Kerja:** Implementasi switchDocumentContext(nextAddress) dengan urutan Abort-First, flush nudge melalui command client lama, penutupan coalesced group, release pointer capture, cancel RAF/queue, penyimpanan memory, lalu swap scene berdasar DocumentAddress empat bagian. Pertahankan canonicalDocument vs resolved render document.
  - **Gate:** Perpindahan Page <-> Component saat Select drag, Direct Selection drag, Lasso, freehand, nudge, dan rig interaction aktif tidak membocorkan gesture, command, pointer capture, atau history commit.

- **Step D.2 — Per-Address Camera/Selection Restoration dan Breadcrumb Bertingkat**
  - **Target:** src/app/workspace/WorkspaceApplicationView.tsx, komponen Breadcrumb UI, tests/unifiedCanvasSwitchD.test.tsx.
  - **Kerja:** Sambungkan EditingContextFrame stack ke breadcrumb Home / Card / Button dan tombol Back yang aksesibel keyboard. Simpan/pulihkan camera, selection, anchor, dan layer memory per DocumentAddressKey. Hubungkan notifikasi dan auto-focus Undo lintas dokumen.
  - **Gate:** Double-click instance -> edit master -> masuk nested Component -> Back memulihkan via selection dan kamera parent yang tepat. Undo/Redo lintas dokumen memfokuskan target yang benar.

- **Step D.3 — Hapus ComponentCanvasWindow dan Dual-Canvas Editor Host**
  - **Target:** src/app/workspace/CanvasWindows.tsx, src/app/workspace/WorkspaceSecondaryWindowsHost.tsx, src/app/workspace/WorkspaceApplicationView.tsx.
  - **Kerja:** Konsolidasikan ke satu CanvasWorkspace dengan satu primary editing Canvas mounted. Preview dan thumbnail read-only boleh tetap menggunakan renderer terpisah yang tidak menerima command mutasi editor.
  - **Gate:** npm run check dan seluruh test Canvas/Phase D lulus. Instrumentasi membuktikan hanya satu primary editing Canvas aktif, tanpa menganggap read-only preview sebagai editor kedua.

---

### Phase E — Universal Tool Rail dan Scoped Runtime

- **Step E.1 — Universal Tool Rail (studioRegistry dan useWorkspaceToolState)**
  - **Target:** src/engines/canvas/tools/studioRegistry.ts, src/app/useWorkspaceToolState.ts, src/app/ToolOptionsBar.tsx.
  - **Kerja:** Satukan katalog tool gambar/vektor/layout/rig pada Page dan Component sesuai dukungan semantik. Ganti Record<EditorTarget, CanvasToolId> dengan preferredToolByMode dan effectiveTool berbasis EditorCapabilities.
  - **Gate:** Pen, Direct Selection, Scissors, Smooth, serta tool lain yang didukung bertahan ketika pindah Page <-> Component. Fallback capability tidak menghapus preferensi tool.

- **Step E.2 — Migrasi Inspector dan Layers Panel ke EditingContext**
  - **Target:** src/app/useLayerPanelController.ts, Inspector dan Layers host bindings.
  - **Kerja:** Kurangi lalu hapus ketergantungan pada EditorTarget = 'main' | 'component'. Ikat Layers, collapsed state, selection, dan Inspector ke activeAddress serta capabilities.
  - **Gate:** Inspector dan Layers selalu menampilkan dokumen aktif tanpa data stale dari konteks sebelumnya; nodeId kembar tidak tertukar.

- **Step E.3 — Migrasi Scope Runtime (Rig, Animation, State Machine, Prototype, Node Logic)**
  - **Target:** src/app/useRigEditorController.ts, src/app/useWorkspaceMotionBridge.ts, src/app/usePrototypeCanvasWorkspaceBridge.ts, Node Logic bridge.
  - **Kerja:** Migrasikan pengenal scope dari 'main' | 'component' ke DocumentAddress atau owner address yang sesuai. Pertahankan PrototypeScopeAST page:<id>/component:<id> dan satu primary editing renderer. Pastikan animation dan State Machine Component benar-benar memiliki resource scope Component. Hapus tipe warisan EditorTarget hanya setelah referensi nyata menjadi nol.
  - **Gate:** Scope Rig/Animation/State Machine/Prototype/Node Logic tidak pernah tercampur antara Page dan Component; test nested Component serta undo/redo lulus.

---

### Phase F — Persistence Migration, Export, dan Final Validation

- **Step F.1 — Hapus Buffer Autosave dan Export Overlay**
  - **Target:** src/app/projectExport.ts, modul autosave Project, tests/unifiedPersistenceExportF.test.ts (baru).
  - **Kerja:** Hapus penggabungan Component buffer pada export .flop/SVG/PNG dan autosave khusus buffer setelah Live-Commit canonical terbukti. Export membaca canonical Project terbaru dengan resolusi lazy yang konsisten, termasuk ketika Component sedang aktif.
  - **Gate:** Export .flop dan SVG/PNG saat mengedit Component menghasilkan output yang cocok dengan canonical state terbaru; tidak ada data buffer yang tertinggal atau hilang.

- **Step F.2 — Migrasi Preferensi Kamera, Durability, dan Multi-Tab**
  - **Target:** modul preferensi workspace, src/app/useProjectFileLifecycle.ts, src/app/componentDeletion.ts, tests/unifiedPersistenceExportF.test.ts.
  - **Kerja:** Migrasikan folio.main-canvas-view dan folio.component-canvas-view ke storage per DocumentAddressKey. Verifikasi expectedProjectRevision, konflik multi-tab, IndexedDB persist failure rollback, dan penghapusan Component yang sedang dibuka melalui atomic delete plus deterministic Back.
  - **Gate:** Reload mengembalikan kamera per address; stale tab ditolak tanpa overwrite; persist failure tidak menghasilkan sukses palsu atau silent data loss; penghapusan active Component tidak meninggalkan stale frame.

- **Step F.3 — Acceptance Gates Penuh dan Benchmark**
  - **Target:** suite verifikasi penuh, benchmark tests/unifiedCanvasBenchmarkF.test.ts, dan browser test.
  - **Kerja:** Jalankan seluruh Acceptance Gates. Benchmark Page dan Component dengan 1.000 node, nested Component instance, dan beberapa Page. Ukur commit time, validation time, Undo/Redo time, memory/history footprint, serta context-switch lifecycle. Catat median dan p95, kondisi pengujian, baseline pembanding, dan hasil pada perangkat low-spec yang ditetapkan. Jangan menambahkan dependency produksi hanya untuk benchmark.
  - **Gate:** npm run check, npm run build, seluruh unit/integration/browser test, dan benchmark lulus tanpa regresi yang tidak dijelaskan. Pastikan satu primary editing Canvas aktif dan semua preview read-only diklasifikasikan terpisah.

---

## 5. Mandatory Acceptance Gates (Syarat Merge Final)

1. **Identitas Dokumen:** Page dan Component dengan nodeId atau documentId kembar tidak pernah salah seleksi, salah cache, salah mutasi, atau salah history grouping.
2. **Addressed Commands:** Semua operasi generik node.*, layer.*, path/vector, serta resource Component (animation, State Machine, rig) memutasi DocumentAddress target, bukan activePageId. Invalid address ditolak; tidak ada fallback diam-diam.
3. **Validation and History Integrity:** Fast-path Component setara dengan validasi penuh untuk kelas mutasi yang didukung; perubahan graph struktural menjalankan graph validation; trusted marker hanya melekat pada exact immutable Project yang telah divalidasi; undo/redo delta Component mengembalikan AST identik.
4. **Deterministic Cross-Document Undo:** Edit Component -> pindah Page -> Undo memfokuskan Component dan memberi notifikasi; transaksi global murni dengan primaryFocusAddress null tetap di konteks aktif. Transaksi multi-dokumen mencatat seluruh affectedDocumentAddresses.
5. **Nested Master Navigation:** Home / Card / Button mendukung Back bertingkat dan memulihkan instance via yang benar melalui tiga syarat validasi, stale-frame pruning, serta fallback deterministik.
6. **Non-Destructive Tool Continuity:** Tool vector universal yang didukung bertahan saat pindah Page <-> Component; fallback capability tidak menghapus preferredToolByMode.
7. **Zero-Leak Canvas Lifecycle:** Switch konteks ketika pointer drag, Direct Selection, Lasso, nudge, freehand, inline text edit, atau rig interaction aktif tidak meninggalkan gesture, pointer capture, RAF, preview, history group, maupun commit yang bocor ke dokumen tujuan.
8. **Performance and Primary Renderer:** Benchmark 1.000 node pada Page dan nested Component membuktikan validasi incremental dan delta history; satu primary editing Canvas aktif. Hasil preview/thumbnail renderer dilaporkan terpisah.
9. **Durability and Export:** Live-Commit tersimpan melalui satu jalur Project; konflik multi-tab, kegagalan persist IndexedDB, reload workspace memory, penghapusan Component aktif, dan export .flop/SVG/PNG saat edit Component tetap aman.
10. **File and Dependency Compatibility:** Skema .flop v2 tetap kompatibel, tanpa breaking migration dan tanpa production dependency baru.

---

## 6. Catatan Migrasi dan Dokumen Terkait

- WORKSPACE_ARCHITECTURE_V1.md memuat keputusan lama tentang Component Canvas sebagai isolation/recovery buffer. ADR ini secara eksplisit mengganti keputusan tersebut setelah staged gates terpenuhi; dokumen lama tetap berguna sebagai catatan historis, bukan otoritas arsitektur terbaru.
- NATIVE_COMMANDS_V1.md memiliki status/header historis yang perlu diaudit terpisah terhadap implementasi Native Command saat ini. Jangan menyalin status implementasi lama ke ADR ini atau menganggap dokumen tersebut sebagai bukti kondisi source terbaru.
- FOLIO_PROTOTYPE_DOCK_AND_MAP_ARCHITECTURE.md tetap berlaku dan tidak diganti oleh ADR ini. Implementasi unified workspace harus mempertahankan PrototypeScopeAST, Dock/Map projection, dan batas satu primary editor renderer.
- Dokumen ini menetapkan arsitektur target dan urutan migrasi. Dokumen ini bukan klaim bahwa seluruh phase telah diimplementasikan, seluruh test telah dijalankan, atau semua acceptance gate telah lulus.
- Setiap perubahan scope, urutan phase, atau pelonggaran hard guardrail memerlukan pembaruan ADR yang eksplisit sebelum implementasi melanjutkan ke phase yang terdampak.

