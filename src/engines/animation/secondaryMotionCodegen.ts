/**
 * Shared generated secondary-motion solver for standalone Bone Rig and State Machine
 * runtimes. Both runtimes call this exact emitted implementation before native FK.
 */
export function emitSecondaryMotionCodegenLines(
  indent: string,
  mode: 'js' | 'ts',
): string[] {
  const isTs = mode === 'ts';
  const anyT = isTs ? ': any' : '';
  const numT = isTs ? ': number' : '';
  const voidT = isTs ? ': void' : '';

  return [
    `${indent}function advanceCompiledSpringChannel(channel${anyT}, target${numT}, dt${numT}, mass${numT}, stiffness${numT}, damping${numT}, gravity${numT}, maxOffset${numT})${voidT} {`,
    `${indent}  const offset = channel.value - target;`,
    `${indent}  const position = Math.max(-maxOffset, Math.min(maxOffset, offset)) + target;`,
    `${indent}  const velocity = Math.max(-20000, Math.min(20000, channel.velocity));`,
    `${indent}  const acceleration = (stiffness * (target - position) - damping * velocity) / mass + gravity;`,
    `${indent}  channel.velocity = Math.max(-20000, Math.min(20000, velocity + acceleration * dt));`,
    `${indent}  channel.value = Math.max(target - maxOffset, Math.min(target + maxOffset, position + channel.velocity * dt));`,
    `${indent}}`,
    `${indent}function applyCompiledRigSecondaryMotion(st${anyT}, rig${anyT}, sourcePoses${anyT}, dtMs${numT})${anyT} {`,
    `${indent}  const targets = sourcePoses || Object.create(null);`,
    `${indent}  const output = Object.assign(Object.create(null), targets);`,
    `${indent}  const fixedStep = 1 / 120;`,
    `${indent}  const safeDt = Number.isFinite(dtMs) && dtMs > 0 ? Math.min(dtMs, 250) / 1000 : 0;`,
    `${indent}  for (let i = 0; i < rig.bones.length; i++) {`,
    `${indent}    const bone = rig.bones[i], cfg = bone.elasticSpringSettings;`,
    `${indent}    if (!cfg) continue;`,
    `${indent}    const pose = targets[bone.id] || Object.create(null);`,
    `${indent}    const targetRotation = Number.isFinite(pose.rotationDeg) ? pose.rotationDeg : 0;`,
    `${indent}    const targetX = Number.isFinite(pose.translateX) ? pose.translateX : 0;`,
    `${indent}    const targetY = Number.isFinite(pose.translateY) ? pose.translateY : 0;`,
    `${indent}    const stateKey = rig.id + "::" + bone.id;`,
    `${indent}    const state = st.springStates[stateKey] || (st.springStates[stateKey] = { accumulator: 0, rotation: { value: targetRotation, velocity: 0, initialized: false }, x: { value: targetX, velocity: 0, initialized: false }, y: { value: targetY, velocity: 0, initialized: false } });`,
    `${indent}    const mass = Math.max(0.01, Math.min(100, Number.isFinite(cfg.mass) ? cfg.mass : 1));`,
    `${indent}    const stiffness = Math.max(0, Math.min(5000, Number.isFinite(cfg.stiffness) ? cfg.stiffness : 170));`,
    `${indent}    const damping = Math.max(0, Math.min(500, Number.isFinite(cfg.damping) ? cfg.damping : 24));`,
    `${indent}    const gravityX = Number.isFinite(cfg.gravityX) ? cfg.gravityX : 0;`,
    `${indent}    const gravityY = Number.isFinite(cfg.gravityY) ? cfg.gravityY : 0;`,
    `${indent}    const maxTranslation = Math.max(0.1, Math.min(10000, Number.isFinite(cfg.maxTranslationOffsetPx) ? cfg.maxTranslationOffsetPx : 240));`,
    `${indent}    const maxRotation = Math.max(0.1, Math.min(1440, Number.isFinite(cfg.maxRotationOffsetDeg) ? cfg.maxRotationOffsetDeg : 180));`,
    `${indent}    if (!state.rotation.initialized) { state.rotation.value = targetRotation; state.rotation.velocity = 0; state.rotation.initialized = true; }`,
    `${indent}    if (!state.x.initialized) { state.x.value = targetX; state.x.velocity = 0; state.x.initialized = true; }`,
    `${indent}    if (!state.y.initialized) { state.y.value = targetY; state.y.velocity = 0; state.y.initialized = true; }`,
    `${indent}    state.accumulator = Math.min(state.accumulator + safeDt, fixedStep * 8);`,
    `${indent}    const steps = Math.min(8, Math.floor((state.accumulator + 1e-8) / fixedStep));`,
    `${indent}    state.accumulator = Math.max(0, state.accumulator - steps * fixedStep);`,
    `${indent}    for (let step = 0; step < steps; step++) {`,
    `${indent}      if (cfg.rotation !== false) advanceCompiledSpringChannel(state.rotation, targetRotation, fixedStep, mass, stiffness, damping, 0, maxRotation);`,
    `${indent}      if (cfg.translation !== false) {`,
    `${indent}        advanceCompiledSpringChannel(state.x, targetX, fixedStep, mass, stiffness, damping, gravityX, maxTranslation);`,
    `${indent}        advanceCompiledSpringChannel(state.y, targetY, fixedStep, mass, stiffness, damping, gravityY, maxTranslation);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    output[bone.id] = Object.assign({}, pose, cfg.rotation !== false ? { rotationDeg: state.rotation.value } : {}, cfg.translation !== false ? { translateX: state.x.value, translateY: state.y.value } : {});`,
    `${indent}  }`,
    `${indent}  return output;`,
    `${indent}}`,
  ];
}
