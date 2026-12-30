# ADR: Prototype Canvas — Frosted Glass State Dock & Full-Screen Map

- **Status:** Accepted — staged implementation in progress
- **Date:** 2026-12-30
- **Decision owners:** FOLIO Studio maintainers
- **Implementation gate:** each implementation stage must be based on the latest `main` and pass its current required CI checks before merge.
- **Scope:** Prototype Canvas state organization, navigation, graph visualization, persistence, and performance.

## 1. Context

FOLIO needs a Prototype Canvas workflow that remains understandable and responsive as a component or page accumulates interaction states. The interface should make common state editing immediate, while keeping complex relationship editing available without permanently occupying the canvas.

The direction is intentionally smaller than a general-purpose design collaboration tool:

- Keep the existing native FOLIO document model and Native Command Engine.
- Keep one canonical Prototype Scope in the .flop project.
- Keep one active, editable canvas renderer.
- Show inactive states as lightweight visual previews.
- Offer two views of the same state data: a compact hierarchical Dock and an optional full-screen spatial Map.
- Preserve the shared Main Canvas / Component Canvas workspace and its camera. Opening, closing, expanding, or navigating Prototype UI must not resize or shift the source canvas.
- Add no production runtime dependency. Preact remains the only direct production dependency.

This ADR records an architectural direction. It does not authorize implementation to bypass the repository's current stabilization and verification gates.

## 2. Current implementation baseline

The implementation baseline below was rechecked against `main` at commit `0c92afa635d9d9b27baaa6e84d728f34098afb5` on 2026-12-30. The relevant Prototype Scope model remains schema version 1: `PrototypeStateDef` has no `parentStateId`, and Dock navigation still stores its path in editor-only UI memory.

| Area | Current baseline | Direction in this ADR |
|---|---|---|
| Prototype data | PrototypeScopeAST uses schemaVersion: 1; states are stored in a record; transitions are a record of PrototypeTransitionEdge. | Introduce a versioned scope schema with explicit state-parent relationships. |
| State definition | PrototypeStateDef has stable IDs, delta overrides, added node IDs, and graphPosition; it has no explicit parent field. | Add parentStateId in scope schema v2; keep graphPosition independent. |
| Dock hierarchy | PrototypeFloatingStateDock currently derives children from setState transitions and stores a path of state IDs in editor UI memory. | Derive hierarchy from parentStateId, not behavior edges; store one branch anchor and derive its breadcrumb. |
| UI memory | prototypeScopeUiMemory.ts stores graph camera, selection, inspector visibility, Dock expansion, and dockPathStateIds outside .flop. | Keep UI state editor-only; replace the stored path with a validated active branch parent ID. |
| Snapshots | Dock snapshots are serialized SVG, with an 88×56 frame contract and reference-based cache identity. | Reuse SVG snapshots as state previews; bound cache work and payload; do not introduce bitmap renderings. |
| Transactions | MainCanvasCommandClient exposes executeTransaction. | Use one native transaction for multi-command state operations. |
| Project format | .flop project format is currently version 2; Prototype Scope has its own schema version. | Version Prototype Scope independently; do not bump the outer project format unless project-wide compatibility requires it. |

Relevant implementation files:

- src/core/document/types/prototype.ts
- src/core/document/validation/prototype.ts
- src/app/workspace/PrototypeCanvasWorkspace.tsx
- src/app/workspace/PrototypeFloatingStateDock.tsx
- src/app/workspace/prototypeScopeUiMemory.ts
- src/app/workspace/prototypeDockSnapshot.ts
- src/app/mainCanvasCommandClient.ts
- src/app/nativeCommandExecutor.ts
- src/core/document/types/project.ts

Stabilization history: PR #56 (`fix(prototype): stabilize artboard workspace and state editing`) was merged on 2026-12-30 at `2154d6714468b571acbed22c3973ec275b82f6dd`. The current `main` baseline is newer (PR #62 merge `06b297f383cc4c701eacc21f39828d312e110d0b`); post-merge FOLIO verification #3659 and Deploy FOLIO Studio #2029 both completed successfully. These results establish the baseline only; they do not mark the Dock/Map stages below as implemented.

## 3. Decision

Adopt one canonical Prototype Scope with two independent UI projections:

1. **State Dock:** a compact, hierarchical navigation and state-management surface.
2. **Full-Screen Map:** a spatial view for inspecting and editing transition relationships.

Both projections read and mutate the same Prototype Scope through the Native Command Engine. Neither projection owns a duplicate state model or a separate interaction runtime.

The Main / Component Canvas remains the single editing surface. Selecting a state changes the active state rendered on that canvas. Other states are represented by cached SVG previews in the Dock and Map; they are not mounted as additional editable canvases in the main workspace.

### 3.1 One canonical source of truth

PrototypeScopeAST remains the only persisted source of truth for:

- State identity and state-specific visual deltas.
- State hierarchy.
- Transition edges and their behavior.
- Active-target, mouse-tracking, parent-inheritance, and animation bindings.
- Spatial positions used by the Map.

The Dock, Map, selected card, breadcrumb, open menus, graph camera, inspector visibility, and snapshot cache are projections or editor UI state. They must not become competing persisted models.

State-specific visual data continues to use stable node IDs and delta overrides. A state must not clone the master component or page document merely to represent a visual variant.

### 3.2 One active editor renderer

At any time, only the selected state is mounted as the live editable Prototype Canvas renderer on the shared source canvas.

Inactive states use SVG snapshot previews. The Dock and Map may reuse those previews, but must not mount a second editable canvas for every state.

“Zero Preact renders per animation frame” means continuous motion must not schedule a Preact component render on every animation frame. It does not mean the browser performs no paint, compositing, or native animation work.

Use native CSS / DOM animation paths for continuous motion where appropriate. Do not introduce a second canvas engine or a permanent layer-promotion policy.

### 3.3 Two projections, two different jobs

**Dock View** answers:

- Which state am I editing?
- What states are grouped under this state?
- Where am I in the hierarchy?
- How do I add, duplicate, rename, set initial, or delete a state quickly?

**Full-Screen Map** answers:

- Which states and transitions exist across this scope?
- What is the spatial relationship between states?
- Which transition connects a source to a target?
- Where can I select and inspect a transition or state in detail?

The Dock hierarchy is not the transition graph. A transition may connect states across different Dock branches, may be cyclic, and may have more than one incoming edge without changing state ownership.

## 4. Prototype Scope schema v2

### 4.1 Explicit state parent

Add the following required field to every state in Prototype Scope schema v2:

~~~ts
interface PrototypeStateDefV2 {
  // Existing state fields remain unchanged.
  parentStateId: string | null;
}
~~~

The actual implementation should preserve the existing PrototypeStateDef fields and strict validation. This excerpt illustrates the new field only.

- null means the state is a root in the Dock hierarchy.
- A non-null value must identify another state in the same scope.
- A state may have at most one parent.
- A state cannot be its own parent.
- The parent relation must be acyclic.
- Multiple root states are allowed; the hierarchy is a forest.
- The scope's initialStateId must identify a root state.
- The initial state remains the scope's base state. Other state variants must preserve the existing base/modifier layer invariant.

parentStateId expresses organization and navigation only. It does not create, remove, or modify a transition.

### 4.2 Keep transition graph independent

Keep the existing transition representation:

- Type name: PrototypeTransitionEdge.
- Storage: Record<string, PrototypeTransitionEdge>.
- sourceStateId, optional targetStateId, trigger, action, motion, and custom logic remain transition data.

Do not replace the current record with an array or introduce a parallel PrototypeTransitionDef type solely for the Map.

The transition graph remains a directed behavioral graph. It may contain cycles and cross-branch edges. A transition's target must not be treated as the target state's parent.

### 4.3 Keep spatial position independent

graphPosition remains the Map's spatial coordinate. It must not be inferred from the state hierarchy at read time and must not be modified by a reparent operation.

The three relations therefore remain independent:

| Field / structure | Meaning | Used by |
|---|---|---|
| parentStateId | Organizational parent | Dock, breadcrumb, branch navigation |
| transitions | Behavioral edge graph | Interaction runtime, Map cables, transition inspector |
| graphPosition | Spatial coordinate | Map layout and manual positioning |

### 4.4 Validation requirements

The schema v2 validator must reject:

- Missing or malformed parentStateId.
- Unknown parent IDs.
- Self-parenting.
- Cycles in the parent hierarchy.
- A non-root initial state.
- A missing initial state.
- Invalid state or transition record keys.
- Invalid state references in transitions or bindings.
- Violations of the existing base/modifier layer invariant.

Validation must be strict about allowed keys, consistent with the current hasOnlyKeys pattern. The v1 and v2 validators must not accidentally accept malformed mixed-version records.

Cross-scope inheritance checks require project-level context. A scope-local validator cannot prove that a parent state belongs to the actual immediate parent scope. Add contextual validation where the owning component instance and parent scope are known.

## 5. Legacy schema v1 migration

Existing .flop projects contain Prototype Scope schema v1 data without parentStateId. They must continue to open.

### 5.1 Deterministic parent inference

For every legacy state childStateId:

1. Inspect all transition edges whose action type is setState and whose action.targetStateId equals childStateId.
2. Collect unique, valid sourceStateId values that refer to states in the same scope.
3. If exactly one unique source exists, use it as the candidate parent.
4. If no valid source exists, assign null.
5. If more than one unique source exists, assign null. Ambiguity must not be resolved by whichever edge happens to be enumerated first.
6. Force the legacy initialStateId to parentStateId: null.
7. Detect cycles in the resulting candidate-parent relation. Every state participating in a parent cycle must be made a root. Do not change the transition edges during this inference.

After inference, validate the resulting forest. The process must be deterministic for the same v1 input regardless of object key iteration or transition ordering.

The reason for rooting ambiguous states is important: legacy setState edges describe behavior. A target reachable from multiple source states cannot safely be assigned one organizational parent without inventing a relationship.

### 5.2 No silent file writes

Opening or viewing a v1 project must not rewrite its .flop file.

- Read/open may produce an in-memory normalized v2 projection for the editor.
- Passive viewing and background autosave must not silently upgrade the persisted Prototype Scope.
- The first explicit Prototype mutation may upgrade the affected scope to schema v2 in the same Native Command transaction as the user's requested change.
- Alternatively, an explicit user-visible “Upgrade Prototype Scope” action may perform the upgrade.
- A no-op interaction must not cause a persisted schema upgrade.
- Undo must treat the first mutation plus schema upgrade as one coherent history operation. Undoing that operation must restore the pre-mutation state, including its v1 persisted representation where the history boundary retains that snapshot.

Do not use the outer .flop Save or autosave mechanism as an implicit migration trigger. The user must have intentionally changed Prototype data or explicitly requested the upgrade.

### 5.3 Version boundary

Prototype Scope schema version is independent of the outer .flop project format version.

The current outer format is version 2. Do not bump it merely because a nested Prototype Scope advances from schema v1 to v2. If a future change makes the entire project envelope incompatible, handle that as a separate project-format migration.

### 5.4 Runtime type boundary

Keep the migration boundary explicit. The implementation may use separate v1/v2 persisted types and a normalized runtime type, or an equivalent discriminated loader. Avoid pretending a v1 value has the v2-required fields before normalization.

All writes must serialize a fully validated v2 scope after an explicit upgrade. All reads must continue to accept valid v1 scopes until their migration is complete.

## 6. State operations and Native Command transactions

Multi-step operations must use MainCanvasCommandClient.executeTransaction and the existing Native Command Engine. Do not use a sequence of individual writes plus compensating deletes as a substitute for atomicity.

A successful transaction should retain the engine's existing contract: one atomic store transition, one coherent undo history entry, and one published change event for the transaction. A rejected transaction must not leave partial state, transition, revision, or history changes.

### 6.1 Create a child state

The Dock's plain “Add child” action creates an organizational child only:

- Create the new state with parentStateId set to the chosen parent.
- Do not create a transition edge.
- Initialize its visual delta as an empty variant of the current master document.
- Position its Map card near its parent in an available slot.

This action is not an interaction trigger and must not invent a click or hover behavior.

### 6.2 Create an interactive branch

When the user explicitly chooses a trigger such as click, hover, focus, or scroll:

- Create the new state with parentStateId set to the chosen organizational parent.
- Create the matching transition edge.
- Submit both commands in one Native Command transaction.
- If either command is rejected, neither command may be committed.
- The transition's source and action target must be explicit and validated.

The triggerless “empty child” action and interactive branch action are distinct commands at the product level.

### 6.3 Reparent a state

Add a typed mutation equivalent to:

~~~ts
{ type: 'state.reparent'; stateId: string; parentStateId: string | null }
~~~

Rules:

- Reject self-parenting.
- Reject a parent that is the state itself or any descendant of that state.
- Reject unknown state IDs.
- Preserve all transition edges.
- Preserve graphPosition.
- Preserve state overrides and bindings.
- Do not allow the initial state to become a non-root state.

The first UI should expose reparenting through a state context menu (“Move to…” / “Move to Root”), not drag-and-drop. Dragging cards in the Map is a spatial operation and must not silently change the Dock hierarchy.

If a user wants to make a non-root state the initial state, require an explicit atomic operation that first moves it to a root and then sets it as initial, or reject the operation with a clear explanation. Never silently detach or reparent ancestors.

### 6.4 Delete one state

The default “Delete state” operation removes only the selected state and promotes its immediate children to the deleted state's parent.

The operation must be atomic and must:

1. Reparent each immediate child to the deleted state's previous parent.
2. Remove every transition edge that references the deleted state through its source, edge target, setState target, or toggleState endpoints. Do not leave a partially meaningful edge with a dangling state reference.
3. Remove activeTargetBindings entries whose target is the deleted state.
4. Remove animation bindings that explicitly reference the deleted state.
5. Remove or remap state mappings that reference the deleted state.
6. Repair initialStateId if the deleted state was initial.
7. Preserve a valid non-empty scope.
8. Repair selected state, active Dock branch anchor, selected edge, and inspector state in editor UI memory.

If the deleted state is the initial state, the replacement must be chosen from the resulting root states as part of the same transaction. The UI must make that choice explicit when more than one replacement is possible. The replacement must receive the base layer, and the previous base state must be converted to a modifier where required by the existing layer invariant.

Do not silently select an arbitrary descendant as initial.

### 6.5 Delete a branch / subtree

“Delete branch” is a separate destructive action:

- Resolve the complete descendant set through parentStateId.
- Show the number of states that will be removed before confirmation.
- Delete the subtree in one Native Command transaction and one undo step.
- Clean all transition and binding references for every removed state.
- Repair initial state and UI memory in the same transaction boundary.
- Reject the operation if it would leave the scope with zero states.

Do not overload the ordinary “Delete state” action with subtree deletion.

### 6.6 Cross-scope inheritance cleanup

parentInheritance.stateMap maps a parent state ID to a local child state ID.

When deleting a local child state, remove mapping entries whose value points to that local child state.

When deleting a parent state, update the immediate child scopes that actually inherit from that parent scope and remove or explicitly remap entries whose key points to the deleted parent state.

Do not globally delete matching string IDs across unrelated scopes. State IDs are scoped identifiers; identical strings in unrelated scopes are not proof of a relationship.

If the command context cannot enumerate and validate the affected immediate child scopes, reject the destructive operation with a clear error or require an explicit repair step. Never commit a deletion that knowingly leaves dangling cross-scope inheritance references.

## 7. Dock View — compact Frosted Glass State Dock

### 7.1 Layout and behavior

The Dock is a single floating surface attached to the shared canvas workspace. It must not create a separate bottom panel that reduces or shifts the canvas viewport.

Expanded view:

- Show the states at the current hierarchy level.
- Display a breadcrumb derived by walking parentStateId from the active branch anchor to the root.
- Keep the selected state visually distinct.
- Show a fixed 88×56 preview frame for each state where a valid snapshot is available.
- Keep the primary add action discoverable.
- Support a compact number of visible cards; after approximately five cards, use horizontal scrolling rather than continuously expanding the Dock width.
- Use edge fades or an equivalent cue to indicate additional cards off-screen.

Collapsed view:

- Show a small resting pill with the active state name and state count.
- Do not leave invisible cards, menus, graph content, inspectors, or snapshot jobs mounted behind the collapsed surface.
- Expand on intentional activation or the approved edge-reveal interaction.

The Dock must preserve the shared canvas camera and dimensions in both modes.

### 7.2 Visual language

Use a restrained Apple-inspired frosted-glass treatment, adapted for low-spec hardware:

- Dark translucent surface, initially around rgba(22, 25, 33, 0.66).
- Compact backdrop blur and moderate saturation rather than a full-screen blur.
- A subtle edge highlight and restrained shadow.
- Smooth transitions in the 220–240 ms range with a standard ease-out curve.
- Respect prefers-reduced-motion.
- Provide a legible opaque or low-blur fallback where backdrop filtering is unavailable or expensive.

Card hover treatment may use a modest scale/elevation effect (approximately 1.12 scale and 6–8 px lift) on hover-capable devices. Do not make hover the only way to reveal actions. Touch and keyboard users must have equivalent controls.

Avoid expensive full-surface filters, repeated layout measurement, and animation of large blur radii. Prefer opacity and transform for transient visual feedback.

### 7.3 Navigation and interaction

- Escape closes transient menus before moving up one breadcrumb level.
- Keyboard navigation must support selecting adjacent cards and entering/leaving a branch.
- Context menus must remain reachable by keyboard, including the platform's established context-menu key behavior.
- Touch must expose controls without hover.
- A short close delay may prevent accidental dismissal while moving between a card and its branch menu, but must not trap pointer focus.
- Lock automatic edge-reveal while drawing, transforming, dragging, panning, or resizing on the source canvas. Prototype UI must never steal an active canvas gesture.
- The inspector is closed by default. It opens only after an intentional state/transition inspection action (including the designated transition control), not simply because the Dock or Map became visible.

### 7.4 UI memory

Keep editor UI memory outside .flop.

Replace the stored dockPathStateIds path with a single activeBranchParentId anchor. Derive the breadcrumb from the validated parent chain each time.

The UI-memory migration must:

- Read existing v1 localStorage records.
- Validate the old path against the normalized parent tree.
- Retain the deepest valid ancestor as the active branch anchor.
- Fall back to the root level if no valid ancestor remains.
- Write the new memory shape to a versioned v2 localStorage key only after successful parsing.
- Keep graph pan/zoom, selected state/node/edge, inspector visibility, and Dock expansion as editor-only fields.
- Force inspector visibility closed on workspace reopen.
- Never block document editing if localStorage is unavailable or malformed.

If the selected state is deleted or reparented, repair the selected state and active branch anchor to a valid state in the same scope. A breadcrumb must never contain an unrelated sequence of existing IDs; each adjacent pair must be a real parent-child relationship.

## 8. Full-Screen Map

### 8.1 Role and presentation

The Map is an optional full-screen overlay for the same Prototype Scope. It is loaded lazily when opened.

It displays:

- State cards at their graphPosition.
- SVG previews where cached snapshots are available.
- Transition cables from the real transition graph.
- Selected state and transition details through the existing inspector model.

The Map must not become a second editing canvas. A state card selects the state; editing that state's visual content returns to the shared Main / Component Canvas.

### 8.2 Separate selection from editing

- Single click selects a state or transition.
- An explicit Edit action opens the relevant editor or inspector.
- Double-click may be provided as a shortcut, but must not be the only path to editing.
- Selection must not unexpectedly open an inspector.
- The inspector opens only after explicit activation.
- Escape closes the Map and returns focus to the control that opened it.

### 8.3 Graph rendering

- Render transition cables at low default opacity (approximately 22%); increase contrast for selected or hovered edges.
- Give edge hit targets a practical accessible interaction area without making cables visually heavy.
- Preserve source and target direction.
- Keep graph cycles and cross-branch edges visible.
- Use graphPosition only for spatial layout, not to infer hierarchy.
- Add search, filtering, and temporary isolation when graph size makes navigation difficult.

Do not introduce a second persisted graph structure for Map-only information. Map selection, camera, filters, and temporary isolation are editor UI state.

### 8.4 Overlay and stacking

The full-screen Map must render above workspace sidebars, Layers, Inspector, and Component Rack. A numeric z-index alone is insufficient when an ancestor stacking context traps the overlay.

Use centralized overlay-layer tokens and an appropriate top-level portal host. At minimum, define distinct layers for:

- Workspace content.
- Dock surface.
- Dock context menus and popovers.
- Full-screen Map.
- Global modal / confirmation dialogs above the Map.

Audit actual stacking contexts before assigning numeric values. Context menus must be portaled to a host that can escape the Dock's ancestor stacking context.

The Map must use appropriate modal behavior: focus management, Escape handling, return-focus behavior, and a backdrop that does not blur the whole application. Preserve the underlying shared canvas camera and panel geometry when opening and closing it.

## 9. Snapshot pipeline and performance

### 9.1 Snapshot format

Continue using serialized SVG snapshots. Current FOLIO snapshots are produced from SVG DOM serialization and URI encoding; do not estimate their storage as raw RGBA bitmap memory.

Do not introduce a canvas-to-bitmap snapshot pipeline unless a measured benchmark proves SVG snapshots are insufficient.

### 9.2 Cache policy

Use a bounded cache with both:

- A maximum entry count.
- A serialized-payload budget estimated from the actual stored SVG/data-URL representation.

Call the latter an estimated cache payload budget, not browser RAM usage. The browser's internal string and DOM memory cost is implementation-dependent and cannot be inferred exactly from SVG byte length.

Retain reference-based revision identity where it avoids serializing a complete project on each editor render. Snapshot identity must include all document, component, asset, token, scope, and state inputs that affect the rendered preview.

Camera pan and zoom must not invalidate a document-space snapshot unless the snapshot renderer actually depends on them. Viewport height or crop inputs must remain in the key when they affect tall-page preview geometry.

### 9.3 Scheduling

- Capture snapshots after a committed state/document change, not on pointer movement or every animation frame.
- Permit at most one offscreen snapshot capture job at a time.
- Prioritize the active Dock level and currently visible Map cards.
- Cancel or deprioritize obsolete work when scope/state changes.
- Use stale-while-revalidate only when the old snapshot is still valid for the visible state and its stale status is clear to the renderer.
- Do not recapture every snapshot simply because the shared canvas camera pans.
- Unmount or cancel snapshot work when the Dock is collapsed and no consumer requires the preview.

### 9.4 Map viewport culling

The Map must cull offscreen state-card DOM and transition-edge DOM, with a modest overscan region around the visible Map viewport.

Prioritizing snapshot generation alone is not enough. A Map with many states must not keep every offscreen card and cable mounted if they are outside the useful viewport.

Culling must preserve stable state IDs, selection, keyboard navigation, and accessibility. Do not remove the selected item from the accessibility/focus model without moving focus to a valid visible item.

### 9.5 Motion and compositor discipline

Use native DOM/CSS motion for continuous prototype playback where possible. Avoid Preact state updates per animation frame, unnecessary reactivity in pointer sampling, and permanent will-change promotion on every state card or canvas node.

A performance claim must distinguish scripting, layout, paint, compositing, and memory estimates. Do not report a synthetic SVG payload estimate as actual RAM usage.

## 10. previewAnchor — deferred schema extension

A per-state preview anchor may be useful for tall pages or states where the changed content is not represented well by the automatic crop.

Do not add a persisted previewAnchor field to schema v2 until there is a real user-facing way to set it and a test proving the behavior.

When justified, consider a state-level type such as:

~~~ts
type PrototypePreviewAnchor =
  | { kind: 'node'; nodeId: string }
  | { kind: 'region'; x: number; y: number; width: number; height: number };
~~~

A future crop precedence should be:

1. Explicit per-state preview anchor.
2. Union of effective bounds for changed nodes.
3. A safe above-the-fold fallback.

If no explicit anchor exists, the existing changed-node focus bounds and current snapshot mode remain the source of crop behavior. Do not add an unused AST field “just in case.”

## 11. Testing and acceptance criteria

The architecture is not complete when the Dock and Map merely look correct. It must be deterministic, accessible, transaction-safe, and measurably lightweight.

### 11.1 Schema and migration

- Valid v1 scopes open without write-back.
- The same v1 data always produces the same normalized hierarchy.
- Zero, one, and multiple incoming setState sources are tested.
- Self-parent and multi-state parent cycles are tested.
- Initial state is always a root after normalization.
- v2 round-trip preserves parent relationships, transition data, bindings, and graph positions.
- Strict validators reject missing, malformed, unknown, and mixed-version fields.
- Project-level validation checks immediate-parent inheritance mappings where context is available.

### 11.2 Native Command behavior

- Add-child creates a state without a transition.
- Interactive branch creates state and transition atomically.
- Failure of either branch command leaves no partial mutation.
- Reparent rejects self, descendant, and cycle cases.
- Reparent does not change transition edges or graph positions.
- Delete-state promotes direct children and cleans all references.
- Delete-subtree removes exactly the selected subtree and creates one undo step.
- Initial-state replacement preserves root and base/modifier invariants.
- A scope cannot be committed with zero states.
- Cross-scope inheritance cleanup affects only the actual owning and immediate child scopes.

### 11.3 Dock and workspace behavior

- The Dock does not resize or shift the shared Main / Component Canvas viewport.
- Collapsing the Dock unmounts expensive hidden UI and stops unnecessary snapshot work.
- Expanding, drilling into a branch, and returning to the root preserve the expected selection.
- Breadcrumb paths are derived from valid parent relationships.
- Touch and keyboard operation work without hover.
- Active canvas gestures cannot be stolen by automatic edge reveal.
- The inspector remains closed unless intentionally opened.
- No duplicate live renderer is mounted.

### 11.4 Full-Screen Map behavior

- The Map appears above workspace sidebars and the Component Rack.
- Opening and closing it preserve canvas camera and layout geometry.
- Single click selects; explicit Edit opens details.
- Escape returns focus to the opener.
- Transition cycles and cross-branch connections render correctly.
- Offscreen card/edge DOM is culled with overscan.
- Search/filter/isolation does not mutate persisted scope data unless a deliberate state/transition command is issued.

### 11.5 Performance and compatibility

Benchmark at least these scope sizes where supported by the model: 1–5, 10–20, 50, and 100 states.

Record:

- Snapshot payload size and cache hit/miss behavior.
- Snapshot capture count and maximum concurrent capture jobs.
- Mounted state-card and edge DOM counts in the Map.
- Scripting, layout, paint, and interaction latency.
- Canvas frame behavior during continuous animation.
- Memory only when a valid browser measurement is available; otherwise report payload and DOM metrics separately.

Run the benchmarks on a representative low-spec environment as well as the normal CI environment. Establish measured baselines before setting hard numeric performance budgets. New functionality must not regress the existing Main / Component Canvas interaction path.

### 11.6 Export and runtime parity

Dock, Map, graph camera, inspector state, selection, and local UI memory are editor-only and must not leak into exported HTML/CSS/JS.

State hierarchy and transition behavior that belong to the Prototype Scope must round-trip through .flop and remain deterministic in the native runtime. Add export/runtime parity tests for any behavior changed by the new schema or command contracts.

## 12. Implementation sequence

Implementation must remain split into reviewable stages. Do not combine the schema migration, Dock visual redesign, and Map overlay into one large UI change.

### Stage 0 — Stabilization baseline (completed)

The workspace stabilization prerequisite was completed by PR #56, merged on 2026-12-30 at `2154d6714468b571acbed22c3973ec275b82f6dd`. The current baseline is `main` at `06b297f383cc4c701eacc21f39828d312e110d0b`; post-merge FOLIO verification #3659 and Deploy FOLIO Studio #2029 completed successfully.

This closes the historical prerequisite. It does **not** implement the Dock/Map architecture in this ADR. Every new stage must still:
- Start from the latest `main`, not from the historical PR #56 branch.
- Use a focused implementation PR with the full current required CI suite.
- Pass type-check, lint, unit tests, build/bundle checks, and required Chromium browser tests on the final PR head.
- Resolve failures at their root cause; do not weaken assertions or substitute timing sleeps.
- Keep schema migration, Dock redesign, and Map overlay in separate reviewable stages.

### Stage 1 — Scope model and Native Command contracts

- Add explicit v1/v2 scope types or an equivalent safe version boundary.
- Implement deterministic v1 normalization and v2 serialization.
- Add strict hierarchy and initial-root validation.
- Add state.reparent.
- Make child creation and interactive branch creation atomic.
- Implement delete-state promotion, subtree deletion, initial replacement, and scoped reference cleanup.
- Add unit tests and native command transaction tests before UI redesign.

### Stage 2 — Editor UI memory and snapshot lifecycle

- Migrate Dock path memory to an active branch parent anchor.
- Derive breadcrumb from the validated hierarchy.
- Add bounded SVG snapshot cache accounting.
- Ensure snapshot capture scheduling is commit-driven and limited to one offscreen job.
- Add lifecycle tests for Dock collapse, workspace reopen, and scope changes.

### Stage 3 — Frosted Glass Dock

- Implement the expanded Dock and resting pill as one shared-workspace overlay.
- Add compact previews, breadcrumb navigation, accessible controls, context menus, and safe branch creation.
- Preserve viewport geometry and active canvas gestures.
- Keep the inspector hidden until explicit activation.
- Add Chromium coverage for keyboard, touch-relevant behavior, overlays, and no-layout-shift guarantees.

### Stage 4 — Full-Screen Map

- Lazy-load the Map overlay.
- Render state cards from state data and graphPosition.
- Render cables from the existing transition records.
- Add selection/edit separation, inspector activation, search/filter/isolation, and viewport culling.
- Verify overlay stacking, focus handling, Escape, and camera preservation.

### Stage 5 — Performance, compatibility, and parity

- Run the state-count benchmark matrix.
- Verify SVG snapshot cache limits and culling behavior.
- Compare continuous animation behavior before and after.
- Verify .flop v1 open / no-write behavior, v2 round-trip, undo, and export/runtime parity.
- Review bundle output and confirm no production dependency was added.

## 13. Consequences

### Positive

- The state hierarchy is deterministic and independent of behavioral transitions.
- The Dock is a fast navigation surface instead of a second canvas workspace.
- Complex transition editing is available without permanently occupying the canvas.
- One live renderer and SVG previews keep inactive states lightweight.
- All persisted changes remain inside the existing Native Command Engine and .flop model.
- The architecture preserves a path for large scopes without forcing the Map to be always visible.

### Costs and trade-offs

- Schema v2 requires a careful read boundary and deterministic legacy normalization.
- Some v1 Dock relationships will become roots because their transition graph is ambiguous; this is intentional and avoids inventing parent relationships.
- Delete and reparent operations need more validation and more comprehensive tests.
- A full-screen Map needs correct portal, focus, and viewport-culling behavior.
- Snapshot cache limits improve predictability but require tuning against real project data.

### Rejected alternatives

**Use transition edges as the Dock tree.** Rejected because behavioral edges can be cyclic or multi-source and do not define a unique organizational parent.

**Render every state as a live artboard in the shared workspace.** Rejected because it makes the editing surface and renderer workload grow with the number of states. Inactive states should be previews.

**Use separate state models for Dock and Map.** Rejected because duplicated models drift and make undo, migration, and export behavior ambiguous.

**Make the Map permanently visible.** Rejected because most editing tasks need the active canvas and quick state navigation, not a full graph editor.

**Add a bitmap snapshot dependency or new rendering runtime.** Rejected unless measurement demonstrates a real limitation in the existing SVG snapshot path.

**Use drag-and-drop to reparent states in the first release.** Rejected because spatial movement and organizational reparenting are different operations and must not be conflated.

## 14. Decision summary

The target architecture is:

- **One Prototype Scope AST** as persisted truth.
- **One active editable canvas renderer** on the shared Main / Component Canvas.
- **One Frosted Glass State Dock** for hierarchical navigation.
- **One optional Full-Screen Map** for spatial transition editing.
- **One Native Command Engine** for all persisted mutations.
- **SVG snapshots** for inactive-state previews.
- **No new production dependencies.**

The hierarchy, transition graph, and Map coordinates remain separate concepts. Schema migration is deterministic and never silently writes a project. Destructive or multi-step state operations are atomic. The former PR #56 stabilization gate is complete; future implementation is gated by fresh CI on each focused PR.


## 15. Implementation tracking — 2026-12-30

**Implementation branch:** `feat/prototype-dock-map-implementation`  
**Base:** `main` at `0c92afa635d9d9b27baaa6e84d728f34098afb5`.

This section records code state rather than treating the target design as already shipped.

| Workstream | Current status on this branch | Remaining gate |
|---|---|---|
| Scope schema v2 + strict single-parent validation | Implemented; validator rejects missing/self/dangling/cyclic parents | Full project import/export and round-trip validation |
| v1 read-time normalization | Implemented; unique incoming `setState` inference, ambiguity/cycle fallback, no write on open | Regression coverage against representative legacy .flop fixtures |
| Scalar Dock navigation memory | Implemented; `activeBranchParentId` with legacy-array read migration and derived breadcrumb | Browser-level stale-anchor behavior after Undo/Redo |
| Atomic create/delete/reparent | Implemented in reducer and Native Command; explicit state/subtree delete, one-transaction interactive branch creation | Verify all references (parent inheritance, animation/active-target bindings) in wider fixture coverage |
| Frosted Glass Dock | Implemented core material, five-card content sizing, horizontal overflow/wheel, hover motion, coarse-pointer settings, reduced-motion fallback | Hover bridge preview, edge-fade states and full keyboard/touch browser coverage |
| Full-Screen Map | Implemented static scrim, click-to-select, explicit Edit/double-click, tree-based Rapikan Peta in one transaction | Browser proof of overlay layering, map pan/zoom and exactly-one-Undo behavior |
| Snapshot LRU | Implemented 24-entry / 8 MiB budget, UTF-8 accounting, per-scope stale-while-revalidate, stale-scope pruning and access reordering | Stress test capture scheduler and measured device memory |
| Low-spec benchmark / export regression | Not yet implemented | Benchmark 1–5, 10–20, 50, 100 states; verify HTML/React export parity |

### Verification baseline and risk

PR #56 is merged, but merge status alone is not evidence that its test gate passed. The currently observed GitHub check for the PR #56 merge commit reports `verify` failed at the test step. The newer `main` head `0c92afa` also reports failures in the unit/browser test-suite steps for both verification and deploy workflows. Cloudflare Pages succeeded on the merge commit, but the latest deploy workflow skipped deployment after test failure.

The exact failed test names have not yet been recovered from the available check summary. Therefore this branch does not claim a green baseline. Any implementation work must be validated against fresh runs on its final commit, and pre-existing failures must be separated from regressions introduced here.

### Migration and operation invariants

- A v1 scope remains untouched when opened. The first successful scope mutation normalizes it to schema v2.
- v1 hierarchy inference uses only a unique incoming `setState` source. Ambiguous, self-referential or cyclic candidates become roots. Transitions are never rewritten to manufacture hierarchy.
- Deleting a state promotes direct organizational children to its former parent; deleting a branch removes the target subtree. Both reject any operation that would leave the scope empty.
- Reparenting changes only `parentStateId`; it never changes transitions or `graphPosition`.
- Choosing a new Initial State updates the single-Base-State invariant in the same reducer mutation.
- Dock navigation persists only `activeBranchParentId`. Breadcrumb segments are derived by following parent links and are never persisted as an array.


### Polish notes

- The Dock capsule owns the frosted-glass material; breadcrumb and action/context menus remain opaque to avoid repeated backdrop-filter surfaces.
- Expanded Dock width follows its card count up to five cards. Further states are reachable in the horizontal card lane, with wheel-to-horizontal scrolling and hidden native scrollbar.
- The Full-Screen Map uses a static scrim, not a full-screen live blur. Its graph layer is explicitly stacked above the scrim while remaining in the Prototype overlay stacking context.
- Touch/coarse-pointer settings controls remain visible, while hover lift and its static shadow pseudo-element are disabled under reduced motion.


### Read-time compatibility and snapshot continuity

The Prototype Canvas workspace now derives a normalized v2 scope in memory before rendering Dock hierarchy. This is a pure projection: opening an existing v1 project does not dispatch a Native Command or mutate the project object. The first successful state mutation still normalizes and persists schema v2 through the reducer.

Dock snapshots now preserve the last capture for the same `scopeId/stateId` while a newer revision/viewport capture is scheduled. Captures from other scopes are never reused, deleted states are pruned, and the same 24-entry / 8 MiB cap remains in force.
