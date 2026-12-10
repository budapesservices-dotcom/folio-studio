/**
 * Folio Node Logic — Live Preview & React Codegen Bridges.
 *
 * Compiles valid Folio Logic Graphs (31 primary nodes + 13 backward-compatible
 * legacy v1 nodes, Scoped Data Pipeline, Private per-target+frame state, and
 * Baked Logic Frames) into:
 * 1. A tiny, zero-`eval`, zero-`innerHTML` sandbox-safe micro-runtime script
 *    for Folio's Live Preview (`<iframe sandbox="allow-scripts">`).
 * 2. Clean, strict-TypeScript React hooks (`useState`, `useEffect`, scoped
 *    pipeline execution, event handlers, and dynamic layer/variant/toast
 *    bindings) for `reactCompiler.ts`.
 *
 * Both targets consume the canonical payload from `parity.ts` so Headless
 * Prototype Simulation, Live Preview, and Exported React TSX stay unified.
 */

export {
  emitCssTransformToSvgHelperLines,
  getActiveBuiltInPageLogicGraphs,
} from './codegenHelpers';
export { buildLivePreviewLogicScript } from './livePreviewCodegen';
export {
  buildReactPageLogicPlan,
  REACT_LOGIC_EVENT_KIND_UNION,
  REACT_LOGIC_OVERRIDE_TYPE,
  type ReactPageLogicPlan,
} from './reactLogicCodegen';
