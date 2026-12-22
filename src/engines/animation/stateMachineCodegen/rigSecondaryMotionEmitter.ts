import { createRigSecondaryMotionKernel } from '../../rig/secondaryMotionKernel';

export function emitRigSecondaryMotionRuntimeLines(indent: string): string[] {
  const q = (line: string): string => indent + line;
  return [q('var rigSecondaryMotionKernel = (' + createRigSecondaryMotionKernel.toString() + ')();')];
}
