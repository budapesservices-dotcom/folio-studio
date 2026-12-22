# Technical Specification: FOLIO Prototype Canvas (`PROTOTYPE_CANVAS_BLUEPRINT.md`)

- **Status:** Accepted (Locked Architectural Specification)
- **Date:** 2026-12-22
- **Baseline:** `main` (`a55b90e`+)
- **Scope:** Workspace 3-Canvas Architecture, Edit/Interact Modes, Unified Interaction AST (Bidirectional Dual Projection), Scoped Prototype Memory, Advanced Interaction Mechanics, Runtime/Export Parity, Security & Performance Gates.

---

## 1. Filosofi & Tujuan Arsitektur

**Prototype Canvas** menyatukan desain visual, sistem komponen, interaksi prototipe, animasi karakter, dan Node Logic dalam satu alur kerja familier ala Figma yang jauh lebih *advanced* di balik layar:

> **Satu Master Component -> Satu Unified Interaction AST -> Satu Jalur Mutasi (`Native Command Engine`) -> Dua Kacamata 2 Arah (Prototype Canvas <-> Node Logic) -> Satu Unified Runtime.**

Prinsip ini tidak hanya menyelesaikan pembuatan interaksi komponen dan halaman, tetapi juga menjadi fondasi pola **Bidirectional Canonical AST** untuk visi jangka panjang sinkronisasi 2 arah **Desainer <-> Developer** di FOLIO.

### Non-Goals & Hard Constraints
1. **Dilarang menambah dependency produksi npm baru** (pertahankan 1 dependency: `Preact`).
2. **Dilarang menduplikasi Master Component untuk setiap state.** State wajib disimpan sebagai *delta override*.
3. **Dilarang membuat timeline animasi atau mesin scroll kedua.** Semua animasi dan scroll terhubung ke `Unified Motion Runtime` dan `Scroll Experience Engine`.
4. **Dilarang mengakali peringatan ukuran bundle** (jangan menaikkan `chunkSizeWarningLimit` di `vite.config.ts`). Chunk Prototype Canvas wajib di-*lazy-load*.
5. **Dilarang mengorbankan performa perangkat target kelas rendah** (Windows 10, Intel Celeron, RAM 8 GB).

---

## 2. Arsitektur Ruang Kerja: 3 Kanvas, 2 Mode, & Scoped Memory

### 2.1 Tata Letak 3 Kanvas Berdampingan & Render Gate
| Kanvas | Peran Utama | Mode Kerja | Kebijakan Hide & Render Gate |
| :--- | :--- | :--- | :--- |
| **Main Canvas** *(Utama)* | Layout halaman responsif, section scrollytelling, penempatan *Component Instances*, dan tata letak akhir. | `Edit Mode` & `Interact Mode` | Menjeda animasi latar saat pengguna fokus penuh pada kanvas lain. |
| **Component Canvas** *(Samping)* | Merancang **Master Component** (layer dasar, hierarki tulang/rig, slot, properti default). | `Edit Mode` & `Interact Mode` | Dapat di-*hide*. Perubahan master mengalir otomatis ke seluruh state yang tidak meng-override properti terkait. |
| **Prototype Canvas** *(Samping — Hideable)* | Merancang kartu *State* (*delta override*) dan menghubungkan kabel transisi (*Visual State Graph*). | Context-Aware Graph & State Edit | Dapat di-*hide* penuh. Saat tersembunyi, *render loop*, *DOM observer*, dan frame subscription berhenti total (0 CPU cost). Saat terbuka, hanya 1 kartu state aktif yang *live-editable*; kartu lain tampil sebagai *snapshot* ringan. |

### 2.2 Dua Mode Kanvas (`Edit Mode` <-> `Interact Mode`) & Akses Jeroan Tersembunyi
Berlaku pada **Main Canvas** dan **Component Canvas** (Prototype Canvas tetap berada pada mode graph/state):

1. **Edit Mode:** Klik memilih, menggeser, dan mengubah layer secara statis. Tidak ada trigger interaksi berjalan liar saat mendesain.
2. **Interact Mode:** Klik, *hover*, *double-click*, *scroll*, dan *Global Mouse Tracking* berjalan hidup langsung di atas kanvas menggunakan runtime evaluasi yang sama dengan Live Preview.
3. **Jembatan *Freeze State*:** Ketika pengguna memicu perubahan state di `Interact Mode` (mis. membuka *Hamburger Drawer*, *Dropdown*, atau menggeser *Toggle Pill*) lalu berpindah ke `Edit Mode`, state terakhir **ditahan membeku** (`Edit Preview State`) dengan indikator toolbar ringan (`Editing State: <Name> · Reset`). Pengguna dapat langsung mengedit jeroan di tempat.
4. **Pemisahan `Initial State` vs `Edit Preview State`:**
   - `Initial State` adalah kondisi bawaan proyek saat dibuka pengunjung, di-preview, atau diekspor.
   - `Edit Preview State` bersifat sementara untuk keperluan desain di editor dan tidak pernah mengubah `Initial State` secara diam-diam.
5. **Layer Tree Auto-Reveal:** Mengklik layer tersembunyi (seperti `DrawerPanel` atau `DropdownList`) di *Layer Tree* otomatis membukanya sementara di kanvas untuk diedit, lalu melipatnya kembali saat fokus berpindah.
6. **Layer `Overlay / Floating` (Portal Semantics):** Layer bertipe overlay (*Drawer*, *Dropdown*, *Modal*, *Popover*) dirender di *top layer* kanvas dan ekspor sehingga tidak terpotong `overflow: hidden` milik parent (mis. `Navbar`) dan tidak menggeser aliran layout halaman.

### 2.3 Dua Peran Konteks Otomatis
Prototype Canvas otomatis berganti peran mengikuti kanvas aktif:
- **Konteks Component Canvas (Perilaku Internal Komponen):** State variants (`Default`, `Hover`, `Pressed`, `Active`, `Disabled`, `Idle`, `Walk`, `Greeting`), *delta override*, *reversible hover*, *click/double-click*, `Follow Active Target`, *Global Mouse Tracking*, serta tautan ke *Bone Rig / Facial / State Machine*.
- **Konteks Main Canvas (Alur Halaman, Gerak, Scroll, & Alamat Tombol):** Navigasi (`Navigate To Page`, `Open/Close Overlay`, `Scroll To Section`, `External URL`), orkestrasi *Scrollytelling* (*vertical/horizontal parallax*, *section pin & zoom* yang memetakan langsung ke `Scroll Experience Engine`), serta pemicu `setState` dari halaman ke *Component Instance* tertentu.

### 2.4 Scoped Memory ("Ingatan" per Komponen & per Halaman)
Setiap **Component Master** dan setiap **Page** menyimpan ruang prototipe terisolasi berdasarkan `scopeId` unik (`component:<componentId>` atau `page:<pageId>`):
- **Ingatan Logika (Persisted di `.flop` & Delta History):** Daftar state, *delta overrides*, *added nodes*, kabel transisi, target navigasi, dan graf Node Logic milik scope tersebut.
- **Ingatan Workspace UI (Editor Session/User State):** Posisi koordinat kartu di graph, *pan/zoom* viewport terakhir, state terakhir yang dipilih, dan status *hide/show* panel per scope.

---

## 3. Otak 2 Arah: Unified Interaction AST & Dual Projection

Prototype Canvas dan Node Logic **tidak menyimpan dua sumber data terpisah**. Keduanya adalah **Dual Projection** terhadap satu `PrototypeScopeAST` tunggal.

### 3.1 Skema Kanonik `PrototypeScopeAST`
```ts
export type PrototypeScopeKind = "component" | "page";
export type StateLayerKind = "base" | "modifier";

export interface PrototypeStateDef {
  id: string;
  name: string;
  layer: StateLayerKind; // "base" (eksklusif) vs "modifier" (reversibel, menumpuk di atas base)
  /** Delta perubahan properti. Kunci wajib menggunakan nodeId stabil (bukan index array). */
  propertyOverrides: Record<string, Record<string, unknown>>;
  /** Layer tambahan yang hanya muncul pada state ini tanpa menggandakan Master. */
  addedNodeIds: string[];
  /** Tautan opsional ke AnimationClip / State Machine pada Unified Motion Runtime. */
  linkedClipId?: string;
  /** Metadata posisi kartu pada Prototype Canvas (tidak memengaruhi runtime/ekspor). */
  graphPosition: { x: number; y: number };
}

export type PrototypeTrigger =
  | { type: "hover"; reversible: true }
  | { type: "focus"; reversible: true }
  | { type: "pointerDown"; reversible: boolean }
  | { type: "click" }
  | { type: "doubleClick" }
  | { type: "idle"; delayMs: number }
  | { type: "pointerTrack"; axis: "x" | "y" | "radial"; hysteresisPx: number; idleMs?: number }
  | { type: "scrollTrigger"; sectionId: string; start: number; end: number };

export type PrototypeAction =
  | { type: "setState"; targetStateId: string; targetInstanceId?: string }
  | { type: "toggleState"; stateAId: string; stateBId: string }
  | { type: "navigatePage"; targetPageId: string }
  | { type: "openOverlay"; overlayNodeId: string }
  | { type: "closeOverlay"; overlayNodeId?: string }
  | { type: "scrollToSection"; sectionId: string; behavior: "smooth" | "instant" }
  | { type: "externalUrl"; url: string; newTab: boolean };

export interface PrototypeTransitionEdge {
  id: string;
  sourceStateId: string;
  sourceNodeId?: string; // Misal: tombol spesifik di dalam komponen atau halaman
  targetStateId?: string;
  trigger: PrototypeTrigger;
  action: PrototypeAction;
  motion: {
    easing: string;
    durationMs: number;
    spring?: { stiffness: number; damping: number; mass?: number };
  };
  /**
   * Jembatan 2 Arah Lossless:
   * Modifikasi manual pada Node Logic menempel langsung ke edge ini tanpa memutus proyeksi visual.
   */
  customLogicPatch?: {
    guardNodeIds: string[];      // Kondisi tambahan sebelum transisi dijalankan
    sideEffectNodeIds: string[]; // Aksi tambahan paralel/lanjutan di Node Logic
    preservedRawGraph: boolean;  // Menandai edge memiliki editan manual di Node Logic
  };
}

export interface PrototypeScopeAST {
  schemaVersion: 1;
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  initialStateId: string;
  states: Record<string, PrototypeStateDef>;
  transitions: Record<string, PrototypeTransitionEdge>;
}
```

### 3.2 Aturan Sinkronisasi 2 Arah (*Lossless Round-Trip*)
1. **Prototype -> Node Logic:** Membuat state, mengubah *delta override*, atau menarik kabel di Prototype Canvas mengeksekusi **Native Command** bertipe untuk memperbarui `PrototypeScopeAST`. Node Logic langsung memproyeksikan simpul event, guard, transisi, dan aksi dari AST yang sama.
2. **Node Logic -> Prototype:** Jika pengguna menambahkan kondisi, variabel, timer, atau efek samping manual pada kabel tersebut di Node Logic, perubahan menempel pada `customLogicPatch` milik `PrototypeTransitionEdge` yang bersangkutan.
3. **Kembali ke Prototype Canvas (Zero-Blindness):**
   - Kabel tetap tampil rapi ala Figma dengan lencana **`⚡ Custom Logic`** pada titik tengah kabel.
   - Mengklik lencana `⚡` membuka **Mode X-Ray** yang langsung menyorot simpul terkait di Node Logic.
   - Mengedit properti visual di kartu state atau mengubah *trigger/easing* pada kabel hanya melakukan **targeted patch** pada field terkait—`customLogicPatch` dipertahankan 100% tanpa tertimpa.
4. **Resiliensi Perubahan Master Component:**
   - Karena *override* dikunci pada `nodeId` stabil, perubahan urutan atau properti Master yang tidak di-override langsung diwariskan ke seluruh state.
   - Jika sebuah layer di Master dihapus, *override* yang merujuk `nodeId` hilang diabaikan aman saat runtime dan dicatat oleh Diagnostics sebagai *orphan override* dengan aksi pembersihan satu klik lewat Native Command.

---

## 4. Mekanisme Interaksi Lanjutan & Arbiter Konflik

### 4.1 Pill Geser Kostum & Desain Tanpa Pill
FOLIO tidak mengunci bentuk widget bawaan pabrik. Indikator pill adalah layer desain bebas milik pengguna:
- **Interpolasi Berbasis `nodeId` (Toggle Switch / Fixed Tabs):** Gunakan satu layer `Indicator/Pill` yang sama di Master Component dan geser posisi/ukurannya pada tiap state (`Off`/`On` atau `Tab 1..N`). Evaluator otomatis menginterpolasi geometri dengan kurva *Spring/Ease*.
- **Dinamis `Follow Active Target`:** Properti deklaratif `followActiveTarget` pada layer indikator membaca bounding rect item aktif di runtime dan men-tween posisi/ukuran indikator secara otomatis tanpa perlu state terpisah per item baru.
- **Mode Tanpa Pill:** Menghapus atau menyembunyikan layer indikator mempertahankan 100% logika klik, *active state*, dan perubahan gaya teks/ikon.

### 4.2 Base State vs Reversible Modifier & Prioritas Konflik Deterministik
Untuk mencegah ledakan kombinasi state dan konflik event berdekatan, evaluasi state berjalan dengan tumpukan prioritas ketat (tertinggi ke terendah):

1. `Disabled` *(Hard Lock — memblokir input interaktif)*
2. `Pressed` / `Active Pointer Gesture` *(Reversible Modifier)*
3. `Hover` / `Focus` *(Reversible Modifier — satu perilaku reversibel penuh: masuk menerapkan delta, keluar melepas lapisan dan kembali utuh ke Base State terakhir)*
4. `One-Shot Trigger` (`Click`, `Double-Click`)
5. `External / Page Scroll Trigger`
6. `Base State` / `Idle` *(Eksklusif — selalu 1 state aktif di dasar)*

### 4.3 Global Mouse Tracking (Bebas Preact Re-Render)
- Koordinat pointer disalurkan sebagai **kanal numerik runtime** (`pointer.nx`, `pointer.ny`, `pointer.distance`, `pointer.idleMs`) langsung menuju evaluator animasi / Blend Space / *direct DOM patching*.
- **Larangan keras:** Pergerakan pointer tidak boleh memicu mutasi state Preact maupun pencatatan `Delta History`.
- Transisi diskrit berbasis pointer (mis. maskot `Looking Left` <-> `Looking Right` -> `Idle`) wajib menggunakan parameter `hysteresisPx` (zona mati tengah) dan `idleMs` untuk mencegah osilasi cepat di batas tengah.

### 4.4 Pewarisan Scope & Isolasi Instance
- Alur interaksi yang didefinisikan pada *Parent Frame* dapat diwariskan ke turunan dalam batas `Component Scope`.
- Dua atau lebih *Component Instance* dari Master yang sama wajib memiliki state runtime, physics, spring, dan modifier yang **100% terisolasi**.

---

## 5. Keamanan, Parity Runtime, & Ekspor Deterministik

1. **Mutasi Tunggal & Undo/Redo:** Seluruh aksi Prototype Canvas wajib dieksekusi melalui **Native Command Engine** dan tercatat pada `deltaHistory.ts` (dengan *coalescing* untuk drag posisi kartu/slider).
2. **Validasi `.flop` & Safe Archive:** `validateProject()` wajib memvalidasi skema `PrototypeScopeAST`, batas kedalaman `MAX_AST_DEPTH`, keberadaan `initialStateId`, dan referensi *dangling* `nodeId`/`stateId`/`targetPageId`. Tidak ada `eval` atau eksekusi skrip arbitrer.
3. **Live Accessibility (`prefers-reduced-motion`):** Seluruh transisi Prototype Canvas wajib mematuhi respons *live* `prefers-reduced-motion` yang sudah aktif di `a55b90e`.
4. **Export Parity & Zero-Bloat:**
   - **Interact Mode, Live Preview, HTML/CSS/JS, dan React/TSX** wajib mengevaluasi kontrak AST yang identik.
   - Halaman statis tanpa Prototype Canvas tidak boleh ketambahan overhead JS.
   - Ekspor HTML/React wajib 100% deterministik (tercakup dalam `folio-integrity.json` SHA-256).

---

## 6. Peta Jalan 4 Fase

| Fase | Ruang Lingkup | Gerbang Lulus (Exit Criteria) |
| :--- | :--- | :--- |
| **Fase 1** | Kerangka 3 Kanvas (Prototype hideable + render gate), `Edit Mode` / `Interact Mode` + *Freeze State* + *Reset to Initial*, *Layer Tree Auto-Reveal*, `Overlay / Floating`, skema `PrototypeScopeAST`, *delta overrides*, dan *Scoped Memory* lewat Native Command Engine. | Desain jeroan hamburger & dropdown lancar tanpa duplikasi Master; *hide* memutus kerja CPU; semua mutasi lulus Undo/Redo & validasi `.flop`. |
| **Fase 2** | Visual State Graph ala Figma, *Reversible Hover*, `Click`/`Double-Click`, **Dual Projection 2 Arah** Prototype <-> Node Logic (termasuk lencana `⚡ Custom Logic` & *lossless round-trip*), dan Mode Main Canvas (navigasi alamat tombol + jembatan `Scroll Experience Engine`). | Edit visual -> tambah logika di Node Logic -> kembali edit visual tanpa kehilangan logika manual; navigasi tombol dan trigger scroll berjalan konsisten. |
| **Fase 3** | `Follow Active Target` (pill kostum & tanpa pill), *Global Mouse Tracking* kanal numerik + *hysteresis* + *auto-idle*, pewarisan parent scope, dan integrasi kartu state ke *Bone Rig / Facial / State Machine*. | Maskot satu komponen merespons mouse/klik tanpa kejang; pill geser mulus; dua instance kembar terisolasi penuh. |
| **Fase 4** | Suite parity lintas-renderer (Interact Mode vs Live Preview vs HTML vs React), *code-splitting* lazy chunk, determinisme ekspor + `folio-integrity.json`, dan uji proyek nyata di browser target (Windows 10, Celeron, RAM 8 GB). | Parity hijau di seluruh target; ukuran muat awal workspace tidak membengkak; frame time terukur halus di perangkat target. |
