# FOLIO Copilot Instructions

Follow `AGENTS.md` at the repository root as the canonical operating, git, validation, and context-hygiene rulebook.

## Context & Efficiency Rules

- Do **NOT** preload `docs/` files (`FOLIO_MANIFESTO.md`, `FOLIO_VISION.md`, `FOLIO_ARCHITECTURE_BLUEPRINT.md`, `NATIVE_AST_*`, etc.) before routine bug fixes or scoped edits. Read them **on-demand only** when modifying AST contracts, `.flop` schemas, or target architecture.
- Never read entire large files (1,000+ lines such as `htmlCssCompiler.ts`, `reactCompiler.ts`, `prototype/codegen.ts`, `Canvas.tsx`) or re-read overlapping ranges. Use targeted search (`rg`) and inspect narrow slices.
- Run relevant existing tests early to verify behavior instead of scanning across multiple engines blindly.

## Core Folio Invariants

- Preserve **Native Engine First**, **Unified Project Model**, framework-independent `src/core`, stable native AST IDs, validated Native Commands, and backward-compatible `.flop` files.
- Preserve custom/unmapped code and Component Definition / Instance / Override relationships.
- Never invent verification results; run relevant checks and report exact commands, changed paths, and actual output.
- Keep user-facing UI labels, tooltips, errors, and notifications in English.
