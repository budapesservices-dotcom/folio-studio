## Modular Development Rules (Mandatory)

All features, bugfixes, and changes in FOLIO Studio must be modular from the start. Preserve FOLIO's core architecture: **Native Engine First**, **Unified Project Model**, and **framework-independent core**.

### 1. Before Writing Code
1. Inspect the relevant folder structure first.
2. Identify the owning module and classify the task (bugfix vs. new feature).
3. Plan new files vs. minimal integration points in existing files before editing.

### 2. File & Module Placement
- **New features:** Create a dedicated folder/module separating UI, logic, evaluator, compiler, service, and types by responsibility. Add `index.ts` for public exports when appropriate, colocate/match tests, and wire into existing code via the smallest possible integration point.
- **Bugfixes:** Fix the true root cause in the owning module. Do NOT create new files for 1–2 lines. If the owning file is bloated/multi-purpose, extract only the relevant cohesive piece without mass refactoring.
- **Keep orchestrators thin:** `App.tsx`, `Canvas.tsx`, `Workspace`, `Inspector`, and large engine files are orchestrators/entry points—never dumping grounds for new feature logic.

### 3. Module Boundaries & Prohibitions
- Enforce single responsibility, zero circular dependencies, zero duplicated logic, and no reaching into another module's internals without cause.
- Preserve backward-compatible imports/re-exports unless all callers are verified and updated.
- **Never:** dump code into `App.tsx`/`Canvas.tsx`, build giant single-file engines, run unproven mass refactors, create pointless/empty abstractions, delete tests to pass checks, add dependencies without technical justification, leave integration manual, or claim completion before verification.

### 4. Definition of Done
Complete structure, logic, UI, wiring into FOLIO, tests, public exports, dependency/duplication check, and run verification (`npx tsc --noEmit`, `npm run lint`, targeted tests, and build as supported by the environment).

### 5. Required Final Report Format
Always finish with sections **A–E**:
- **A. New Files:** Path + responsibility.
- **B. Modified Existing Files:** Why changed and whether it serves only as an integration point.
- **C. Final Structure:** Folder tree of the touched module.
- **D. Quality Check:** Confirm status on duplication, circular dependencies, and mixed responsibilities.
- **E. Verification:** Report `tsc`, lint, test, and build results—explicitly separating **passed**, **failed**, and **not run**.
