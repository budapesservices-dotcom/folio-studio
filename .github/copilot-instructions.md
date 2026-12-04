## Modular Development Rules
Follow `AGENTS.md` → **Modular Development Rules** on every task:
- Inspect folder structure and plan module ownership before editing.
- Keep `App.tsx`, `Canvas.tsx`, `Workspace`, `Inspector`, and large engine files as thin orchestrators—put new feature UI/logic/compiler/types/tests in dedicated modules wired via minimal integration points.
- For bugfixes, fix the owning module (or extract only the relevant cohesive part if bloated); no mass refactors and no new files for 1–2 lines.
- Zero circular imports, zero logic duplication, preserve backward-compatible exports, respect **Native Engine First**, **Unified Project Model**, and **framework-independent core**.
- Never delete tests, leave integration unfinished, or claim done without running `tsc`, lint, targeted tests, and build.
- End every task with the **A–E Report** (New Files, Modified Files, Final Structure, Quality Check, Verification pass/fail/not-run).
