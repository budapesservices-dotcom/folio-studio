import type {
  ComponentDefinition,
  DocumentRigPoseInput,
} from '../../core/document/types';
import type {
  EvaluateComponentInstanceWithRigsOptions,
} from './evaluator/runtimeEvaluation';

type ComponentRigEvaluator = typeof import('./evaluator/runtimeEvaluation')
  .evaluateComponentInstanceWithRigsAtTime;

let componentRigEvaluator: ComponentRigEvaluator | null = null;

export function registerComponentRigEvaluator(evaluator: ComponentRigEvaluator): void {
  componentRigEvaluator = evaluator;
}

/**
 * Synchronous bridge for SVG artwork. The implementation is registered by the lazy
 * component-animation runtime; ordinary static artwork never imports FK/IK/path skinning.
 */
export function evaluateComponentInstanceWithRigsAtTime(
  component: ComponentDefinition,
  instancePath: string,
  timeMs: number,
  rigPosesByRigId: Readonly<DocumentRigPoseInput> = {},
  options: EvaluateComponentInstanceWithRigsOptions = {},
): ReturnType<ComponentRigEvaluator> | null {
  return componentRigEvaluator
    ? componentRigEvaluator(component, instancePath, timeMs, rigPosesByRigId, options)
    : null;
}
