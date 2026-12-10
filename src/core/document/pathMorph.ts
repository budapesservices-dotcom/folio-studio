/**
 * FOLIO Native Shape Morph Geometry Engine (public barrel).
 *
 * Framework-independent submodules live under `src/core/document/pathMorph/`:
 * - `types.ts`                — public types, constants, preset catalog, anchor codecs
 * - `contourMath.ts`          — signed area, arc length, de Casteljau subdivision, cyclic alignment, buffer packing
 * - `validation.ts`           — node/pair topology support checks, snapshot parse/serialize/option updates
 * - `presetsAndExtraction.ts` — built-in shape preset builders and non-destructive node snapshot extraction
 * - `prepareAndCache.ts`      — multi-contour matching, contour preparation, bounded LRU prepared-pair cache
 * - `evaluation.ts`           — zero-parse buffer interpolation, anchor/geometry evaluation, transient node projection
 */

export {
  MAX_MORPH_POINTS,
  MAX_MORPH_CONTOURS,
  MAX_PREPARED_MORPH_CACHE,
  MORPH_SHAPE_PRESETS,
  type PathMorphPoint,
  type PathMorphSubpath,
  type MorphMatchMode,
  type PathMorphMatchOptions,
  type PathMorphSnapshot,
  type MorphTopologyReason,
  type MorphSupportResult,
  type MorphShapePresetId,
  type MorphShapePresetDescriptor,
  type MorphCacheStats,
  type PreparedMorphContourPair,
  type EvaluatedMorphGeometry,
  type MorphTopologyTransition,
  type PreparedMorphPair,
} from './pathMorph/types';

export {
  computeContourSignedArea,
  reverseMorphContour,
  rotateMorphContour,
} from './pathMorph/contourMath';

export {
  checkNodeMorphSupport,
  checkMorphPairCompatibility,
  serializePathMorphSnapshot,
  updateMorphSnapshotOptions,
  parsePathMorphSnapshot,
  isValidPathMorphSnapshot,
} from './pathMorph/validation';

export {
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
} from './pathMorph/presetsAndExtraction';

export {
  getMorphCacheStats,
  getMorphCacheEpoch,
  recordMorphPreparedHit,
  clearMorphPairCache,
  prepareMorphPair,
} from './pathMorph/prepareAndCache';

export {
  evaluatePreparedMorphPairToAnchors,
  evaluatePreparedMorphPairToGeometry,
  evaluateMorphSnapshotsToAnchors,
  interpolatePathMorph,
  applyPathMorphSnapshotToNode,
  applyMorphGeometryToDesignNode,
} from './pathMorph/evaluation';
