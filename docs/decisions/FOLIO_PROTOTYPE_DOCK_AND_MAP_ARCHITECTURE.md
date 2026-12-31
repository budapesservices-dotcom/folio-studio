# ADR: Arsitektur Prototype Canvas — Apple Frosted Glass Dock & Full-Screen Map

- **Status:** Disetujui; implementasi berjalan pada branch `feat/prototype-dock-map-adr-execution-20261230`.
- **Tanggal keputusan:** 29 Desember 2026.
- **Cakupan:** `PrototypeScopeAST`, `NativeCommandEngine`, `PrototypeCanvasWorkspace`, `PrototypeFloatingStateDock`, `PrototypeStateGraph`, `PrototypeDockSnapshotCapture`, dan `prototypeScopeUiMemory`.
- **Prasyarat:** PR #56 telah di-merge ke `main`, tetapi full CI setelah merge belum seluruhnya hijau pada pemeriksaan awal branch ini. Perbaikan blocker tersebut dilacak terpisah pada execution note.

## 1. Konteks dan prinsip inti

Prototype Canvas memakai model **Satu Panggung Edit + Dua Proyeksi Navigasi**. Hanya satu state yang menggunakan renderer penuh (`live`); state lain diwakili snapshot SVG statis. Dock memproyeksikan hierarki organisasi dan navigasi; Map memproyeksikan posisi spasial dan graf transisi. Keduanya membaca sumber data yang sama.

Prinsip non-negosiabel:

1. **Satu sumber kebenaran:** state, organisasi cabang, transisi, posisi Map, dan binding tetap ada di `PrototypeScopeAST` di dalam `.flop`.
2. **Satu renderer aktif:** hanya state aktif yang diedit yang memakai renderer penuh; state nonaktif memakai snapshot.
3. **Dua proyeksi UI:** Dock hierarkis untuk navigasi cepat; Map spasial untuk relasi dan penyuntingan edge.
4. **Tanpa dependensi produksi baru:** pertahankan Preact sebagai satu-satunya direct production dependency. Engine/controller tetap terpisah dari presentasi.

## 2. Model semantik `PrototypeScopeAST` schema v2

| Entitas | Representasi | Kontrak |
|---|---|---|
| Scope owner | Page atau ComponentMaster | Satu scope kanonis per owner. |
| Visual state | `PrototypeStateDef` (`base` atau `modifier`) | ID tampilan, property overrides, dan node tambahan. |
| Organisasi cabang | `parentStateId: string \| null` | Pohon single-parent, tanpa siklus. `null` berarti root. Hanya memengaruhi Dock dan klaster Map. |
| Transisi perilaku | `PrototypeTransitionDef[]` | Graf bebas: boleh multi-sumber, lintas cabang, dan bersiklus. Tidak pernah menentukan parent. |
| Posisi spasial | `graphPosition: { x, y }` | Posisi kartu Map. Tidak berubah ketika reparent; tidak mengubah hierarki. |
| Fokus preview | `previewAnchor` (opsional, belum diaktifkan) | Calon semantik crop halaman panjang; bukan bagian wajib migrasi saat ini. |

Validator menerima schema v1 dan v2 selama transisi kompatibilitas. Untuk v2, setiap state wajib memiliki `parentStateId`; nilainya harus `null` atau ID state di scope yang sama. Self-parent dan seluruh siklus ditolak. State awal harus menjadi root. `formatVersion: 2` global `.flop` tidak berubah.

## 3. Migrasi ringan v1 → v2

Migrasi dilakukan pada saat scope dibaca melalui fungsi murni. Transisi `setState` masuk hanya boleh menjadi kandidat parent jika satu state sumber valid dan tidak ambigu. Jika kandidat lebih dari satu, tidak ada kandidat, atau terlibat siklus, state dijadikan root. State awal selalu root.

Membuka file lama tidak boleh menulis ulang file secara diam-diam. AST v2 baru disimpan ketika pengguna melakukan mutasi atau penyimpanan proyek. Tidak dibuat UI resolusi konflik khusus karena format masih pra-rilis.

## 4. Memori UI dan breadcrumb turunan

Memori Dock/Map adalah editor-only; tidak pernah diserialisasi ke `.flop`. Array `dockPathStateIds` diganti dengan:

```ts
activeBranchParentId: string | null; // null = root
```

Breadcrumb diturunkan dengan menelusuri rantai `parentStateId` dari anchor. Jika anchor hilang setelah Delete/Undo/Redo, navigasi mundur ke parent terdekat yang masih ada atau root. Memori tetap mempertahankan `dockExpanded` (default `true`), `selectedStateId`, `selectedNodeId`, `selectedEdgeId`, `inspectorOpen`, `graphPanX`, `graphPanY`, dan `graphZoom`. Inspector selalu tertutup saat editor dibuka ulang.

## 5. Native Command, transaksi, Delete, Reparent, dan Auto-Layout

Semua perubahan proyek memakai `MainCanvasCommandClient` dan Native Command Engine. Operasi multi-mutan menggunakan `executeTransaction()`: satu commit store, satu snapshot Undo, dan rollback penuh saat satu command ditolak.

### 5.1 Pembuatan

| Aksi | Mutasi | Hasil |
|---|---|---|
| Tambah anak kosong | `state.create` dengan parent aktif | Menambah anak organisasi tanpa membuat edge. |
| Buat cabang interaktif | `executeTransaction([state.create, transition.create])` | State dan edge berhasil bersama atau batal bersama. Validasi sumber `scroll` tetap berlaku. |

### 5.2 Delete State dan Delete Branch

**Delete State** adalah tindakan default: anak langsung dipromosikan ke parent milik state yang dihapus; transisi masuk/keluar dan action yang merujuk state dibersihkan; binding target aktif, animation binding per-state, dan pemetaan `parentInheritance.stateMap` yang terkait dibersihkan; jika state awal dihapus, state pengganti valid dipromosikan menjadi Base/root; selection dan anchor memori UI direkonsiliasi.

**Delete Branch** merupakan aksi eksplisit terpisah: UI meminta konfirmasi dengan jumlah state pada subtree; seluruh subtree dihapus dalam satu mutasi Native Command.

**Guard 0-state wajib:** Delete State dan Delete Branch ditolak bila akan menyisakan nol state. Guard berada pada reducer/command path, bukan hanya pada tombol UI.

### 5.3 Reparenting

Payload: `{ type: 'state.reparent', stateId, parentStateId }`. Parent harus `null` atau state valid. Self-parent, perpindahan ke descendant sendiri, dan siklus ditolak. Reparent tidak mengubah transisi atau `graphPosition`, dan dilakukan dalam satu Undo. Akses dilakukan lewat menu konteks “Pindahkan ke…” atau “Pindahkan ke Root”, bukan drag kartu Map.

### 5.4 Map layout

State baru ditempatkan dekat parent tanpa memindahkan kartu lain. Drag kartu mengubah `graphPosition` saja. **Rapikan Peta** menghitung posisi dari pohon `parentStateId`, tidak dari transisi, dan menerapkan semua perubahan posisi dalam satu transaksi Undo.

## 6. Spesifikasi visual Dock dan Map

### 6.1 Frosted Glass Dock

Material kaca hanya pada satu kapsul luar: `rgba(22, 25, 33, 0.66)`, `backdrop-filter: blur(24px) saturate(165%)`, kilau atas `inset 0 1px 0 rgba(255, 255, 255, 0.16)`, dan border `1px solid rgba(255, 255, 255, 0.08)`. Gerak menggunakan `cubic-bezier(0.22, 1, 0.36, 1)` selama 220–240 ms dan menghormati `prefers-reduced-motion`.

Status dot 4×4 px: Default `#F1F5F9`, Active/Base `#60A5FA`, Modifier `#C084FC`, Custom Logic `#FBBF24`.

### 6.2 Dock terbuka dan terlipat

- Lebar mengikuti isi untuk 1–5 kartu. Kartu ke-6 dan seterusnya memakai horizontal scroll, edge-fade, tanpa scrollbar kasar, serta wheel mouse.
- Thumbnail tetap 88×56 px.
- Tombol `+` mempertahankan semua 7 aksi: lima preset pembuatan state, Flow/Graph, dan Ciutkan Dock.
- Pegangan `^` membuka Full-Screen Map.
- Hover pointer presisi memperbesar kartu 1.12× dan mengangkat 6–8 px; bayangan hover tidak dianimasikan.
- Badge cabang, badge logika, pengaturan kartu, context menu keyboard (`Shift+F10`), navigasi panah, Escape dua tahap, dan touch/non-hover harus dapat digunakan tanpa hover.
- Parent anchor muncul paling kiri, diikuti breadcrumb turunan dan empty-state “No child states yet”.
- Saat Dock dilipat, kartu, menu, Graph, dan Inspector harus unmount; `snapshotJob` dibersihkan dan `selectedEdgeId` dikosongkan. Auto-reveal tepi bawah harus terkunci ketika pointer sedang drag, pan, resize, atau menggambar.

### 6.3 Full-Screen Map

Map dikembangkan dari `PrototypeStateGraph`, lazy-imported dan di-unmount saat tertutup. Gunakan scrim gelap ringan atau blur statis; jangan menjalankan `backdrop-filter` live pada layar penuh selama pan/zoom. Edge redup (opacity 22%) secara default dan menyala saat dipilih/disorot. Klik edge membuka pengaturan transisi dan pintu masuk X-Ray Node Logic.

Klik satu kali memilih state; tombol **Edit** memfokuskan state pada Active Canvas dan menutup Map. Double-click boleh menjadi pintasan tambahan. Saat jumlah state melebihi 20, Map menyediakan pencarian, filter cabang/jenis interaksi, dan isolasi edge masuk/keluar state terpilih.

## 7. Performa, layering, dan kontrak UI

- Cache snapshot hanya berubah saat commit/revisi AST, dengan identity `scopeId:stateId:revision:viewportHeight`; kamera `sharedViewport.x/y/zoom` tidak memicu capture ulang.
- LRU dibatasi serentak oleh jumlah entri dan estimasi byte string SVG. Snapshot lama tetap tampil selama revalidasi. Maksimal satu `snapshotJob` offscreen aktif; Map memprioritaskan kartu yang masuk viewport.
- Preact tidak boleh render setiap frame animasi. Animasi kontinu memakai CSS/native transform tanpa mempromosikan seluruh kartu menjadi compositor layer permanen.
- Layer: Prototype overlay host 319 < Layers/Inspector 320 < Prototype Dock 360 < Component Rack 400. Context menu berada di atas Dock dan tetap viewport-clamped.
- Permukaan dekoratif tidak menangkap pointer; hanya kontrol aktif menerima input. `flowGraphOpen` tidak disamakan dengan `interactionDisabled`; pada Interact Mode seluruh Dock termasuk Resting Pill tidak interaktif.
- Dock/Map tidak boleh mengubah dimensi `.app-shell`, `.canvas-scroll-area`, atau kamera `sharedViewport`.
- Pertahankan selector dan kontrak ARIA/data-testid yang telah dipakai tes, termasuk `prototype-floating-dock`, `prototype-dock-expand`, `prototype-dock-add`, `prototype-dock-collapse`, `prototype-flow-toggle`, `.prototype-dock-preview-frame`, `.prototype-dock-context-menu`, `.prototype-dock-add-menu`, `.prototype-dock-breadcrumb`, dan `.is-parent-anchor`.

## 8. Tahapan dan exit gates

| Tahap | Ruang lingkup | Exit gate |
|---|---|---|
| 0. Prasyarat | PR #56 merged dan seluruh CI baseline hijau. | Unit, browser Chromium, lint, type-check, build, bundle audit semuanya PASS. |
| 1. Model & Command | Schema v2, normalisasi, atomic create, reparent, Delete State/Branch. | Validator, migrasi, Undo/Redo, pembersihan referensi PASS. |
| 2. Memory & Cache | Single-anchor memory, derived breadcrumb, dual-budget LRU. | Migrasi memory, fallback pasca-delete/reparent, eviction PASS. |
| 3. Apple Glass Dock | Kaca, 5-card width, scroll/fade, aksesibilitas, context menu, resting gate. | Browser Phase 1/2, Active Target, geometry, keyboard/touch PASS. |
| 4. Full-Screen Map | Scrim, edge states, select/Edit, Auto-Layout. | Map interactions, pan/zoom, edge parity PASS. |
| 5. Benchmark & Export | 1–5, 10–20, 50, 100 state; FPS, RAM snapshot, DOM count, Preact renders; HTML/React parity. | Responsif pada perangkat sasaran dan tidak ada regresi memori. |

Detail progres aktual dan blocker CI dicatat terpisah di `docs/implementation/PROTOTYPE_DOCK_MAP_EXECUTION.md`.
