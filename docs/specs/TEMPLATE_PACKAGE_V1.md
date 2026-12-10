# Universal Template Package V1

**Status:** Foundation, Extraction Layer V1, Apply Engine V1, Native Visual Preview, and Local Admin Template Studio UI implemented and locally verified (data model, native extraction + dangling-logic pruning, collision-free atomic apply with Undo/Redo, live native SVG/Motion/Rig/Logic preview, Save as Template form, Private Admin Library, same-ID editing, version history, Official publishing, and IndexedDB persistence)  
**Scope:** Local authoring data model, package metadata, content manifest, draft/version rules, native extraction adapters (`page`, `component`, `node`, `animation`/State Machine/Rig, `bundle`), collision-free Native Command Apply Engine (`page`, `component-rack`, `component-with-instance`, `nodes`, `animation`, `bundle`), live Native Visual Preview, local Save as Template & Admin Template Library UI, and IndexedDB persistence  
**Not included yet:** Server-side admin authentication/RBAC, cloud distribution, untrusted package sandboxing, FOLIO Shop moderation UI, payment, or sales reporting

## Product contract

FOLIO templates represent reusable native FOLIO work, not screenshots. A package can hold one or more kinds of native content:

- `page`: one or more Page records and their document content
- `component`: one or more reusable Component definitions
- `node`: selected visual nodes and/or Node Logic graphs
- `animation`: Animation clips, State Machines, and/or Rig definitions
- `bundle`: a deliberate combination of supported content types

The selected kind is the primary category supplied by the author. The content manifest is derived from the package payload. A Component package that contains animations remains a `component` template; its card may additionally show the detected animation, State Machine, node, and logic counts. Empty content indicators are omitted.

## Required author metadata

Each draft contains:

- `name`: 1–120 characters
- `author`: public author label, 1–80 characters
- `releaseDate`: author-selected calendar date in `YYYY-MM-DD` format
- `kind`: one of `page`, `component`, `node`, `animation`, or `bundle`
- `description`: optional, up to 600 characters

The authoring form should use a calendar date picker for release date and a dropdown for kind. In a signed-in experience, the author label can default from the user's profile while remaining explicitly editable. The underlying account/owner identity must remain separate from this display label.

## Content manifest

The manifest is derived by FOLIO and is not author-editable:

- Page count
- Component count
- Visual node count
- Node Logic graph and node counts
- Animation clip count
- State Machine count
- Rig count
- Asset count

The package payload uses existing FOLIO document types so the saved work remains editable. Dependency resolution, deep AST validation, and safe import adapters are follow-on requirements before packages can be accepted from untrusted Shop submissions.

## Identity, drafts, and versions

A template has one permanent `id`.

- **Save Changes** increments the draft revision under the same ID. It does not add a published version or duplicate the template.
- **Publish Update** snapshots the current draft into immutable version history, increments the patch version, and keeps the same ID.
- **Save as New Template** is a separate intentional action that must create a new ID (not part of this foundation commit).

The package stores the current draft separately from published snapshots. Admin edits after publication therefore cannot silently replace the version currently visible to users. A later publish creates the next version of that same template.

Version numbering starts at `1.0.0` and increments the patch component for each published revision in V1. More advanced major/minor release controls can be added later without changing the permanent identity rule.

## Publication paths

Publication state is independent from content kind:

| Owner | State | Meaning |
|---|---|---|
| Admin | `private` | Draft/working library, not public |
| Admin | `official` | Published directly into the official FOLIO template collection |
| Community | `shop-draft` | Author's unsubmitted Shop draft |
| Community | `shop-pending` | Submitted for marketplace moderation |
| Community | `shop-published` | Approved and published in FOLIO Shop |

Admin-owned templates never need to pass through FOLIO Shop. Community-owned templates cannot mark themselves as official. A Shop submission enters a pending state and is published only after a moderation/approval workflow.

The current `ownerType` and publication state are local data-model constraints, **not authentication or authorization**. A future hosted marketplace must enforce admin roles, ownership, moderation, and publication on a trusted server. Client-side flags are never a security boundary.

## Local persistence

Template records live in a dedicated `templates` IndexedDB object store in database version 3. The existing `projects` and `app-state` stores are retained. Opening an existing version-2 FOLIO database upgrades it by adding the new store; it does not rewrite or delete project records.

Storage API surface:

- `saveTemplatePackageRecord`
- `loadTemplatePackageRecord`
- `listTemplatePackageRecords`
- `deleteTemplatePackageRecord`

Only unpublished local drafts can be hard-deleted. Published Official and Shop templates must use a future archive/unpublish workflow so publication history is not silently erased.

## Rollout sequence

1. **Foundation (this phase):** stable package contract, metadata/content manifest, draft/version lifecycle, and IndexedDB storage.
2. **Admin authoring:** Save as Template from current Page, Component, Node selection, and Animation/State Machine contexts; metadata form and preview.
3. **Official collection:** private admin library, direct official publishing, same-ID edits, version history, and update review.
4. **Community Shop:** account ownership, upload validation, moderation, package delivery, licensing, payments, and seller reporting.

Do not build the Shop/payment system before package extraction, dependency validation, version compatibility, and trusted server-side permissions are ready.
