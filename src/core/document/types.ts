/**
 * The native Folio project model (barrel re-export).
 * Keep this layer independent from Preact and browser rendering APIs.
 *
 * Domain-scoped definitions live under `./types/*` so contributors and tools
 * can read only the slice they need while preserving 100% import compatibility.
 */

export type { CssLengthUnit, CssLengthValue } from './cssUnits';
export * from './types/styling';
export * from './types/vector';
export * from './types/scroll';
export * from './types/layout';
export * from './types/rig';
export * from './types/logic';
export * from './types/nodes';
export * from './types/animation';
export * from './types/stateMachine';
export * from './types/stateMachineInput';
export * from './types/componentsAndTokens';
export * from './types/project';
export * from './types/prototype';
