import { emitStateMachineRuntimePrimitivesLines } from './runtimePrimitivesEmitter';
import { emitStateMachineClipSamplingLines } from './clipSamplingEmitter';
import { emitStateMachineBlendTransitionLines } from './blendTransitionEmitter';
import { emitStateMachineDomRuntimeLines } from './domRuntimeEmitter';

/** Composes the ordered, self-contained runtime emitter fragments. */
export function emitStateMachineRuntimeCoreLines(indent: string, mode: 'js' | 'ts'): string[] {
  return [
    ...emitStateMachineRuntimePrimitivesLines(indent, mode),
    ...emitStateMachineClipSamplingLines(indent, mode),
    ...emitStateMachineBlendTransitionLines(indent, mode),
    ...emitStateMachineDomRuntimeLines(indent, mode),
  ];
}
