# Stage 2 — Canvas Engine Acceptance

Run the checks from the repository root:

```bash
npm run check && npm run test && npm run build
```

## Pointer and selection checks

1. Drag one unlocked rectangle, ellipse, or text object on the artboard. Its inspector coordinates should update after release.
2. Drag a selected object and verify nearby artboard edges, center lines, and other visible object edges produce purple alignment guides and snap into place.
3. Shift-click or Ctrl/Cmd-click a second object. Both layer rows should remain highlighted and a shared selection outline should surround them.
4. Drag a multi-selection. All selected unlocked objects should move together while maintaining their relative positions.
5. Resize a single object from each of the eight handles. The opposite edge should remain anchored.
6. Resize a multi-selection from a corner or edge. The selected objects should scale together as one group.
7. Use the six alignment controls to align left, horizontal center, right, top, vertical center, and bottom.
8. Select at least three objects and use **Distribute horizontally** or **Distribute vertically**. The outermost edges should remain fixed, gaps should become equal, and object sizes/order should remain unchanged.
9. Verify distribute controls are disabled with fewer than three selected objects.
10. Hold **Space** and drag the canvas to pan. Repeat with the middle mouse button. The gesture must not move or select artwork.
11. Release the pan gesture and verify regular selection, object dragging and resize still work. Space must remain usable in text inputs and buttons.
12. Try Undo once after a drag, resize, alignment, or distribution. Each complete gesture should be a single history step. Redo should restore it.
13. Verify a locked layer cannot be dragged or resized.
14. Refresh the browser and confirm the final geometry is restored by autosave.

## Canvas completeness — nested Frame parity and freeform geometry

These are explicit exit criteria for Main Canvas interaction and must not be inferred from generic alignment or geometry unit tests:

1. **Frame-local snapping parity:** Repeat real pointer drags on the artboard and inside nested Freeform Frame, Stack/Flex, and Grid containers. Verify the nearest valid edges, centers, gaps, and fractional positions (1/4, 1/3, 1/2, 2/3, 3/4) are shown and committed using the same screen-space tolerance at the current zoom. Grid labels and guides must belong to the nearest eligible Frame, not an ancestor or sibling container.
2. **Whole-object vector movement:** Drag a closed Path and an open Line as whole objects, including inside nested Frames. Their positions must commit; anchor coordinates, Bezier handles, path closure, stroke, and visual geometry must remain unchanged. Verify the visible shape itself is the hit target.
3. **Freeform movement and clipping:** Move freeform children and Lines freely inside a Frame without being mistaken for Auto-Layout items. Confirm clipping follows the Frame's configured content boundary, while movement and snapping remain available up to that boundary. Hidden, locked, and clipped siblings must not become accidental drag targets.
4. **Frame resize versus Scale Tool:** Resize a parent Frame using Select handles and confirm nested Frame, Component Instance, freeform child, gap, padding, and child constraints reflow proportionally without clipping, jumps, or lost geometry. Separately verify Scale Tool (K) applies a persistent hierarchical transform and does not silently behave like direct W/H editing.
5. **Nested transform parity:** Repeat resize, move, and snap inside rotated and non-uniformly scaled parent Frames. The visual result, selected bounds, pointer coordinates, guide coordinates, and persisted document geometry must agree in world space.
6. **Gesture integrity:** Each completed drag, resize, alignment, distribution, or reorder is one Undo step. Cancelled/lost pointer capture and tool/document switches must clear previews and guides without committing partial geometry. Undo/Redo and a browser reload must restore the exact resulting document.

Automated browser coverage and target-device manual acceptance are tracked separately. A passing CI run does not mark these human checks as complete.

## Browser fullscreen checks

- The Fullscreen API toggle is exposed in the right-side workspace group of `GlobalToolbar` (`src/app/workspace/GlobalToolbar.tsx`). Status: **Implemented**; human manual browser acceptance remains **pending**.
- Do not treat browser F11 as FOLIO's Fullscreen API implementation; it is browser-managed fullscreen.
- Verify entry through direct user click on the toolbar fullscreen toggle, browser chrome hiding, Escape exit, toolbar active-state synchronization, and graceful fallback when the Fullscreen API is unavailable.

## Regression gate

- Existing snapping guides and selection behavior continue to work.
- Canvas pan does not alter document geometry or create an undo history entry.
- Distribution changes position only; dimensions and appearance remain unchanged.
- Do not begin the next engine until the automated checks and manual checks pass in the target browser. See also the [Consolidated Manual Browser Acceptance Checklist](ACCEPTANCE_TESTS.md#consolidated-manual-browser-acceptance-checklist-pr-17-readiness).

