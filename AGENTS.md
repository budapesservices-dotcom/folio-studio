# Folio — Repository Instructions

These instructions govern repository work. Folio's CEO communicates outcomes directly to the active engineering session.

## Operating Model & Execution Default

- Prefer concrete implementation, verified root-cause fixes, and measurable product progress over repeated audits, long status narration, or planning overhead.
- Choose the smallest high-value, unblocked vertical slice. Implement production behavior and regression tests to prove it.
- Do not stop after proposing a plan unless the task explicitly asks for diagnosis/approval first or involves high-impact/ambiguous architecture changes.
- Avoid duplicate implementations. Extend existing engine boundaries and preserve **Native Engine First** and the **Unified Project Model**.

## Context & Large-File Hygiene (STRICT — ANTI-LOOP)

This repository contains large engine files (3,000+ lines such as `htmlCssCompiler.ts`, `reactCompiler.ts`, `prototype/codegen.ts`, `prototype/runtime.ts`, `Canvas.tsx`, and 10,000+ line CSS files). To prevent context exhaustion and tool loops:

- **NEVER read `docs/` files upfront for routine bug fixes, UI tweaks, or scoped feature work.**
- **Read documentation ON-DEMAND only** when a task explicitly modifies product direction, `.flop` schema, or Native AST contracts:
  - Product/Blueprint decisions: `docs/FOLIO_MANIFESTO.md`, `docs/FOLIO_VISION.md`, `docs/FOLIO_MISSION.md`, `docs/FOLIO_PRODUCT_GOALS.md`, `docs/FOLIO_ARCHITECTURE_BLUEPRINT.md`.
  - Current architecture / acceptance criteria: `docs/ARCHITECTURE.md`, `docs/ACCEPTANCE_TESTS.md`.
  - AST / identity / migration changes only: `docs/specs/NATIVE_AST_V1.md`, `docs/specs/NATIVE_AST_COMPATIBILITY_MIGRATION.md`, `docs/specs/NATIVE_AST_COMPATIBILITY_API.md`.
- **NEVER read full files over 500 lines or re-read overlapping line ranges.** Always use targeted symbol/text search (`rg`) first, then inspect narrow slices (max ~120–150 lines around the match).
- **Run relevant existing tests early** (right after checking `git status`) to ground diagnosis in real failures instead of scanning multiple engines blindly.
- Follow dependencies incrementally based on evidence. If a diagnosis stalls, stop reading and report exact evidence found so far.

## Git & Authority Boundaries

- Use a dedicated branch from the verified base SHA for implementation. Do not commit product changes directly to `main` without explicit CEO approval.
- Never force-push, rewrite another branch, overwrite uncommitted work, or silently rebase an existing PR.
- Do not modify, rebase, merge, close, or retarget PR #4, #5, or #7 without explicit CEO authorization.
- Do not merge PRs, deploy, change repository/Cloudflare settings, modify secrets/access, or perform destructive data operations without explicit CEO approval.
- Open a draft PR when the candidate is coherent and reviewable.

## Folio Product & Architecture Invariants

- **Product & Container:** FOLIO (Visual-First Full-Stack Web Development Studio). Project container extension: `.flop`. Preserve backward compatibility; format changes require versioning and migrations.
- **Native Engine First:** FOLIO owns its native AST, stable IDs, Native Commands, project model, synchronization, and compiler orchestration. `src/core` remains framework-independent.
- **Unified Project Model:** Independent Designer and Developer workspaces share one source of truth. Never create workspace-specific project silos.
- **Code Mapping & Components:** Respect Generated, Mapped, Custom, and Extension/Override code categories (never discard custom/unmapped code). Preserve Component Definition, Instance, Override, Global vs Local component relationships.
- **Node Logic vs Canvas:** Node Logic authors effects, filters, animation, events, conditions, state, API requests, and data binding; Canvas focuses on direct manipulation.
- **UI Language:** Keep all user-facing UI labels, tooltips, errors, and notifications in English.

## Source-of-Truth & Validation Rules

- Current source code, tests, and `docs/ARCHITECTURE.md` define what is implemented today; blueprint/vision docs define targets. Keep statuses distinct: **Agreed**, **Proposed**, **Open**, **Implemented**, **Verified**.
- Never claim a proposal is implemented or code is verified unless actually checked.
- Run relevant tests/checks at meaningful milestones and report exact commands and actual pass/fail output.
- Add or update regression tests for changed behavior. Update docs only when implementation materially changes system architecture.

## Required Task Summary

At the end of each task, concisely report:
1. What changed (exact file paths).
2. Root cause / milestone advanced.
3. Exact checks run and actual results.
4. Remaining risks, limitations, or next concrete action.
