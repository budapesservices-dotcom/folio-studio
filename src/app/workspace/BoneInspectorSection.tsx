import type { JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { NumericTextInput } from './NumericTextInput';
import type {
  BoneJointLimits,
  BoneJointType,
  BoneSpringSettings,
  BonePathPointWeights,
  BonePose,
  ComponentDefinition,
  DesignNode,
  DocumentRigPoseInput,
  PathNode,
  RigBone,
  RigDefinition,
} from '../../core/document/types';
import {
  buildDefaultJointConfig,
  canReparentBone,
  hasNonRestPose,
  type BonePropertiesPatch,
} from '../../engines/rig';
import { PathSkinWeightsEditor } from './PathSkinWeightsEditor';

const JOINT_TYPE_DESCRIPTIONS: Record<BoneJointType, string> = {
  fixed: 'Inherits parent motion only. Local pose controls are locked.',
  hinge: 'Rotates around the head pivot within configured degree limits.',
  slider: 'Translates linearly along the local slider axis within slide limits.',
  free: 'Translates on X/Y and rotates freely within optional bounds.',
};


export interface BoneInspectorSectionProps {
  rig: RigDefinition;
  bone: RigBone;
  canvasNodes: readonly DesignNode[];
  selectedNodeIds: readonly string[];
  activePose: BonePose | undefined;
  rigHasLivePose: boolean;
  onUpdateBone: (patch: BonePropertiesPatch, description?: string, coalesceKey?: string) => void;
  onReparentBone: (newParentBoneId: string | null) => void;
  onUpdateRootAnchor: (
    patch: Partial<{ x: number; y: number; rotationDeg: number; pinned: boolean }>,
    coalesceKey?: string,
  ) => void;
  onUpdateLivePose: (pose: BonePose) => void;
  onResetBonePose: () => void;
  onResetRigPose: () => void;
  onBindNode: (nodeId: string) => void;
  onRebindNode: (nodeId: string, nextBoneId: string) => void;
  onUnbindNode: (nodeId: string) => void;
  onUpdatePathSkinWeights?: (pathNodeId: string, pointWeights: readonly BonePathPointWeights[]) => void;
  onUnbindPathSkin?: (pathNodeId: string) => void;
  onCommitEdit?: () => void;
  onSwitchToLayerInspector?: () => void;
}

export function BoneInspectorSection({
  rig,
  bone,
  canvasNodes,
  selectedNodeIds,
  activePose,
  rigHasLivePose,
  onUpdateBone,
  onReparentBone,
  onUpdateRootAnchor,
  onUpdateLivePose,
  onResetBonePose,
  onResetRigPose,
  onBindNode,
  onRebindNode,
  onUnbindNode,
  onUpdatePathSkinWeights,
  onUnbindPathSkin,
  onCommitEdit,
  onSwitchToLayerInspector,
}: BoneInspectorSectionProps) {
  const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
  const boundToThisBone = rig.bindings.filter((binding) => binding.boneId === bone.id);
  const selectedLayerNode = selectedNodeIds[0] ? nodeById.get(selectedNodeIds[0]) ?? null : null;
  const pathNodes = canvasNodes.filter((node): node is PathNode => node.type === 'path');
  const isRootBone = bone.id === rig.rootBoneId || bone.parentBoneId === null;
  const pose = activePose ?? {};
  const canStretch = !bone.capabilities.rigid && (bone.capabilities.stretch || bone.capabilities.squashStretch);
  const boneHasPose =
    Math.abs(pose.rotationDeg ?? 0) > 1e-4 ||
    Math.abs(pose.translateX ?? 0) > 1e-4 ||
    Math.abs(pose.translateY ?? 0) > 1e-4 ||
    Math.abs(pose.slide ?? 0) > 1e-4 ||
    Math.abs((pose.stretch ?? 1) - 1) > 1e-4;
  const limits = bone.joint.limits;

  const updateJointLimits = (patch: Partial<BoneJointLimits>) => {
    onUpdateBone(
      { limits: patch },
      `Update "${bone.name}" joint limits`,
    );
  };

  const updateSpringSetting = (key: keyof BoneSpringSettings, value: number) => {
    const spring = {
      stiffness: 150,
      damping: 22,
      mass: 1,
      maxRotationDeg: 90,
      maxTranslationPx: 180,
      gravityX: 0,
      gravityY: 0,
      ...bone.capabilities.spring,
      [key]: value,
    };
    onUpdateBone(
      {
        capabilities: {
          ...bone.capabilities,
          elasticSpring: true,
          spring,
        },
      },
      `Update "${bone.name}" spring ${key}`,
      `bone-spring:${bone.id}:${key}`,
    );
  };

  const updateSliderAxis = (axis: { x: number; y: number }) => {
    onUpdateBone(
      {
        joint: {
          ...bone.joint,
          sliderAxis: axis,
        },
      },
      `Update "${bone.name}" slider axis`,
    );
  };

  const updateCapability = (
    key: 'anchor' | 'rigid' | 'stretch' | 'squashStretch' | 'elasticSpring',
    value: boolean,
  ) => {
    const nextCaps = {
      ...bone.capabilities,
      [key]: value,
    };
    if (key === 'rigid' && value) {
      nextCaps.stretch = false;
      nextCaps.squashStretch = false;
    } else if ((key === 'stretch' || key === 'squashStretch') && value) {
      nextCaps.rigid = false;
    }
    onUpdateBone(
      { capabilities: nextCaps },
      `Update "${bone.name}" capability ${key}`,
    );
  };

  return (
    <div class="bone-inspector-section" data-testid="bone-inspector-section">
      <div class="bone-inspector-header">
        <div>
          <div class="bone-inspector-eyebrow">NATIVE BONE RIG · {rig.name}</div>
          <input
            type="text"
            class="bone-inspector-title-input"
            aria-label="Bone name"
            data-testid="bone-inspector-name"
            value={bone.name}
            onInput={(event) =>
              onUpdateBone({ name: event.currentTarget.value }, 'Rename bone', `bone-name:${bone.id}`)
            }
            onBlur={() => onCommitEdit?.()}
          />
        </div>
        {onSwitchToLayerInspector && (
          <button
            type="button"
            class="bone-mini-btn"
            title="Inspect selected layer properties"
            onClick={onSwitchToLayerInspector}
          >
            Layer
          </button>
        )}
      </div>

      {/* Hierarchy & Root Anchor */}
      <div class="bone-inspector-card">
        <div class="bone-inspector-card-title">Hierarchy & Anchor</div>
        <div class="bone-field-grid">
          <label class="bone-field">
            <span>Parent</span>
            <select
              aria-label="Parent bone"
              data-testid="bone-inspector-parent"
              value={bone.parentBoneId ?? ''}
              onChange={(event) => onReparentBone(event.currentTarget.value || null)}
            >
              <option value="">(Root)</option>
              {rig.bones.map((candidate) => {
                const check = canReparentBone(rig, bone.id, candidate.id);
                return (
                  <option key={candidate.id} value={candidate.id} disabled={!check.ok}>
                    {candidate.name}
                  </option>
                );
              })}
            </select>
          </label>
          {bone.parentBoneId && (
            <label class="bone-field">
              <span>Attach Ratio</span>
              <NumericTextInput
                ariaLabel="Bone attach ratio"
                min={0}
                max={1}
                step={0.05}
                value={bone.attachRatio ?? 1}
                onValueChange={(v) => {
                  if (v !== null) onUpdateBone(
                    { attachRatio: v },
                    'Update bone attach ratio',
                    `bone-attach:${bone.id}`,
                  );
                }}
              />
            </label>
          )}
        </div>
        {isRootBone && (
          <div class="bone-root-anchor-box">
            <div class="bone-sub-label">Root Anchor</div>
            <div class="bone-field-grid is-three">
              <label class="bone-field">
                <span>X</span>
                <NumericTextInput
                  ariaLabel="Root anchor X"
                  value={Math.round(rig.rootAnchor.x * 10) / 10}
                  onValueChange={(v) => {
                    if (v !== null) onUpdateRootAnchor({ x: v }, `root-anchor-x:${rig.id}`);
                  }}
                />
              </label>
              <label class="bone-field">
                <span>Y</span>
                <NumericTextInput
                  ariaLabel="Root anchor Y"
                  value={Math.round(rig.rootAnchor.y * 10) / 10}
                  onValueChange={(v) => {
                    if (v !== null) onUpdateRootAnchor({ y: v }, `root-anchor-y:${rig.id}`);
                  }}
                />
              </label>
              <label class="bone-field">
                <span>Rot°</span>
                <NumericTextInput
                  ariaLabel="Root anchor rotation"
                  value={Math.round((rig.rootAnchor.rotationDeg ?? 0) * 10) / 10}
                  onValueChange={(v) => {
                    if (v !== null) onUpdateRootAnchor({ rotationDeg: v }, `root-anchor-rot:${rig.id}`);
                  }}
                />
              </label>
            </div>
            <label class="bone-checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(rig.rootAnchor.pinned)}
                onChange={(event) =>
                  onUpdateRootAnchor({ pinned: event.currentTarget.checked })
                }
              />
              <span>Pin Root Anchor (locks root translation)</span>
            </label>
          </div>
        )}
      </div>

      {/* Joint Type & Contextual Joint Limits */}
      <div class="bone-inspector-card">
        <div class="bone-inspector-card-title">Joint Type & Limits</div>
        <label class="bone-field">
          <span>Joint Type</span>
          <select
            aria-label="Joint type"
            data-testid="bone-inspector-joint-type"
            value={bone.joint.type}
            onChange={(event) => {
              const nextType = event.currentTarget.value as BoneJointType;
              onUpdateBone(
                { joint: buildDefaultJointConfig(nextType) },
                `Change "${bone.name}" joint to ${nextType}`,
              );
            }}
          >
            <option value="fixed">Fixed</option>
            <option value="hinge">Hinge (Rotate)</option>
            <option value="slider">Slider (Linear Axis)</option>
            <option value="free">Free (Translate + Rotate)</option>
          </select>
        </label>
        <div class="bone-field-hint">{JOINT_TYPE_DESCRIPTIONS[bone.joint.type]}</div>

        {bone.joint.type === 'hinge' && (
          <div class="bone-field-grid" data-testid="bone-limits-hinge">
            <label class="bone-field">
              <span>Min Rot°</span>
              <NumericTextInput
                ariaLabel="Minimum hinge rotation"
                allowEmpty
                value={limits?.minRotationDeg ?? null}
                placeholder="-180"
                onValueChange={(v) => updateJointLimits({ minRotationDeg: v ?? undefined })}
              />
            </label>
            <label class="bone-field">
              <span>Max Rot°</span>
              <NumericTextInput
                ariaLabel="Maximum hinge rotation"
                allowEmpty
                value={limits?.maxRotationDeg ?? null}
                placeholder="180"
                onValueChange={(v) => updateJointLimits({ maxRotationDeg: v ?? undefined })}
              />
            </label>
          </div>
        )}

        {bone.joint.type === 'slider' && (
          <div class="bone-limits-group" data-testid="bone-limits-slider">
            <div class="bone-field-grid">
              <label class="bone-field">
                <span>Axis X</span>
                <NumericTextInput
                  ariaLabel="Slider axis X"
                  step={0.1}
                  value={bone.joint.sliderAxis?.x ?? 1}
                  onValueChange={(x) => {
                    if (x !== null) updateSliderAxis({ x, y: bone.joint.sliderAxis?.y ?? 0 });
                  }}
                />
              </label>
              <label class="bone-field">
                <span>Axis Y</span>
                <NumericTextInput
                  ariaLabel="Slider axis Y"
                  step={0.1}
                  value={bone.joint.sliderAxis?.y ?? 0}
                  onValueChange={(y) => {
                    if (y !== null) updateSliderAxis({ x: bone.joint.sliderAxis?.x ?? 1, y });
                  }}
                />
              </label>
            </div>
            <div class="bone-field-grid">
              <label class="bone-field">
                <span>Min Slide</span>
                <NumericTextInput
                  ariaLabel="Minimum slider travel"
                  allowEmpty
                  value={limits?.minTranslate ?? null}
                  placeholder="-80"
                  onValueChange={(v) => updateJointLimits({ minTranslate: v ?? undefined })}
                />
              </label>
              <label class="bone-field">
                <span>Max Slide</span>
                <NumericTextInput
                  ariaLabel="Maximum slider travel"
                  allowEmpty
                  value={limits?.maxTranslate ?? null}
                  placeholder="80"
                  onValueChange={(v) => updateJointLimits({ maxTranslate: v ?? undefined })}
                />
              </label>
            </div>
          </div>
        )}

        {bone.joint.type === 'free' && (
          <div class="bone-limits-group" data-testid="bone-limits-free">
            <div class="bone-field-grid">
              <label class="bone-field">
                <span>Min Rot°</span>
                <NumericTextInput
                  ariaLabel="Minimum free rotation"
                  allowEmpty
                  value={limits?.minRotationDeg ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ minRotationDeg: v ?? undefined })}
                />
              </label>
              <label class="bone-field">
                <span>Max Rot°</span>
                <NumericTextInput
                  ariaLabel="Maximum free rotation"
                  allowEmpty
                  value={limits?.maxRotationDeg ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ maxRotationDeg: v ?? undefined })}
                />
              </label>
            </div>
            <div class="bone-field-grid">
              <label class="bone-field">
                <span>Min X</span>
                <NumericTextInput
                  ariaLabel="Minimum free X translation"
                  allowEmpty
                  value={limits?.minTranslateX ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ minTranslateX: v ?? undefined })}
                />
              </label>
              <label class="bone-field">
                <span>Max X</span>
                <NumericTextInput
                  ariaLabel="Maximum free X translation"
                  allowEmpty
                  value={limits?.maxTranslateX ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ maxTranslateX: v ?? undefined })}
                />
              </label>
              <label class="bone-field">
                <span>Min Y</span>
                <NumericTextInput
                  ariaLabel="Minimum free Y translation"
                  allowEmpty
                  value={limits?.minTranslateY ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ minTranslateY: v ?? undefined })}
                />
              </label>
              <label class="bone-field">
                <span>Max Y</span>
                <NumericTextInput
                  ariaLabel="Maximum free Y translation"
                  allowEmpty
                  value={limits?.maxTranslateY ?? null}
                  placeholder="None"
                  onValueChange={(v) => updateJointLimits({ maxTranslateY: v ?? undefined })}
                />
              </label>
            </div>
          </div>
        )}
      </div>

      {/* Rest Pose (Persistent in AST) */}
      <div class="bone-inspector-card">
        <div class="bone-inspector-card-title">Rest Pose (Saved)</div>
        <div class="bone-field-grid">
          <label class="bone-field">
            <span>Local X</span>
            <NumericTextInput
              ariaLabel="Bone rest local X"
              testId="bone-rest-x"
              value={Math.round(bone.restPose.x * 10) / 10}
              onValueChange={(x) => {
                if (x !== null) onUpdateBone(
                  { restPose: { x } },
                  'Update bone rest X',
                  `bone-rest-x:${bone.id}`,
                );
              }}
            />
          </label>
          <label class="bone-field">
            <span>Local Y</span>
            <NumericTextInput
              ariaLabel="Bone rest local Y"
              testId="bone-rest-y"
              value={Math.round(bone.restPose.y * 10) / 10}
              onValueChange={(y) => {
                if (y !== null) onUpdateBone(
                  { restPose: { y } },
                  'Update bone rest Y',
                  `bone-rest-y:${bone.id}`,
                );
              }}
            />
          </label>
          <label class="bone-field">
            <span>Rest Rot°</span>
            <NumericTextInput
              ariaLabel="Bone rest rotation"
              testId="bone-rest-rot"
              value={Math.round(bone.restPose.rotationDeg * 10) / 10}
              onValueChange={(rot) => {
                if (rot !== null) onUpdateBone(
                  { restPose: { rotationDeg: rot } },
                  'Update bone rest rotation',
                  `bone-rest-rot:${bone.id}`,
                );
              }}
            />
          </label>
          <label class="bone-field">
            <span>Length</span>
            <NumericTextInput
              ariaLabel="Bone rest length"
              min={1}
              testId="bone-rest-length"
              value={Math.round(bone.restPose.length * 10) / 10}
              onValueChange={(length) => {
                if (length !== null) onUpdateBone(
                  { restPose: { length } },
                  'Update bone rest length',
                  `bone-rest-len:${bone.id}`,
                );
              }}
            />
          </label>
        </div>
      </div>

      {/* Active bone behavior capabilities and secondary motion settings */}
      <div class="bone-inspector-card">
        <div class="bone-inspector-card-title">Capabilities</div>
        <div class="bone-capability-grid">
          <label class="bone-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(bone.capabilities.anchor)}
              onChange={(event) => updateCapability('anchor', event.currentTarget.checked)}
            />
            <span>Anchor (lock translation)</span>
          </label>
          <label class="bone-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(bone.capabilities.rigid)}
              onChange={(event) => updateCapability('rigid', event.currentTarget.checked)}
            />
            <span>Rigid (fixed length)</span>
          </label>
          <label class="bone-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(bone.capabilities.stretch)}
              onChange={(event) => updateCapability('stretch', event.currentTarget.checked)}
            />
            <span>Stretch</span>
          </label>
          <label class="bone-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(bone.capabilities.squashStretch)}
              onChange={(event) => updateCapability('squashStretch', event.currentTarget.checked)}
            />
            <span>Squash & Stretch</span>
          </label>
          <label class="bone-checkbox-row">
            <input
              type="checkbox"
              data-testid="bone-elastic-spring-toggle"
              checked={Boolean(bone.capabilities.elasticSpring)}
              onChange={(event) => {
                const enabled = event.currentTarget.checked;
                const spring = bone.capabilities.spring ?? {
                  stiffness: 150,
                  damping: 22,
                  mass: 1,
                  maxRotationDeg: 90,
                  maxTranslationPx: 180,
                  gravityX: 0,
                  gravityY: 0,
                };
                onUpdateBone(
                  {
                    capabilities: {
                      ...bone.capabilities,
                      elasticSpring: enabled,
                      spring,
                    },
                  },
                  `Update "${bone.name}" elastic spring`,
                  `bone-spring-toggle:${bone.id}`,
                );
              }}
            />
            <span>Elastic Spring (secondary motion)</span>
          </label>
        </div>
        {bone.capabilities.elasticSpring && (
          <div class="bone-field-grid" data-testid="bone-spring-settings">
            <label class="bone-field">
              <span>Stiffness</span>
              <NumericTextInput
                ariaLabel="Spring stiffness"
                testId="bone-spring-stiffness"
                min={0.1}
                max={2000}
                step={1}
                value={bone.capabilities.spring?.stiffness ?? 150}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('stiffness', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Damping</span>
              <NumericTextInput
                ariaLabel="Spring damping"
                min={0}
                max={100}
                step={0.5}
                value={bone.capabilities.spring?.damping ?? 22}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('damping', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Mass</span>
              <NumericTextInput
                ariaLabel="Spring mass"
                min={0.05}
                max={100}
                step={0.05}
                value={bone.capabilities.spring?.mass ?? 1}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('mass', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Max Rotation°</span>
              <NumericTextInput
                ariaLabel="Spring maximum rotation"
                min={0}
                max={180}
                step={1}
                value={bone.capabilities.spring?.maxRotationDeg ?? 90}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('maxRotationDeg', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Max Offset px</span>
              <NumericTextInput
                ariaLabel="Spring maximum translation"
                min={0}
                max={10000}
                step={1}
                value={bone.capabilities.spring?.maxTranslationPx ?? 180}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('maxTranslationPx', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Gravity X</span>
              <NumericTextInput
                ariaLabel="Spring gravity X"
                min={-2000}
                max={2000}
                step={1}
                value={bone.capabilities.spring?.gravityX ?? 0}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('gravityX', v); }}
              />
            </label>
            <label class="bone-field">
              <span>Gravity Y</span>
              <NumericTextInput
                ariaLabel="Spring gravity Y"
                min={-2000}
                max={2000}
                step={1}
                value={bone.capabilities.spring?.gravityY ?? 0}
                onValueChange={(v) => { if (v !== null) updateSpringSetting('gravityY', v); }}
              />
            </label>
          </div>
        )}
        {canStretch && (
          <div class="bone-field-grid">
            <label class="bone-field">
              <span>Min Stretch</span>
              <input
                type="number"
                min={0.1}
                max={4}
                step={0.05}
                value={limits?.minStretch ?? 0.5}
                onInput={(event) => {
                  const v = Number(event.currentTarget.value);
                  if (Number.isFinite(v)) {
                    updateJointLimits({ minStretch: v });
                  }
                }}
              />
            </label>
            <label class="bone-field">
              <span>Max Stretch</span>
              <input
                type="number"
                min={0.2}
                max={5}
                step={0.05}
                value={limits?.maxStretch ?? 2.0}
                onInput={(event) => {
                  const v = Number(event.currentTarget.value);
                  if (Number.isFinite(v)) {
                    updateJointLimits({ maxStretch: v });
                  }
                }}
              />
            </label>
          </div>
        )}
      </div>

      {/* Live Pose Preview (Transient Runtime — Never Saved to AST) */}
      <div class="bone-inspector-card is-live-pose" data-testid="bone-live-pose-card">
        <div class="bone-inspector-card-header">
          <div class="bone-inspector-card-title">Live Pose Preview</div>
          <div class="bone-pose-btn-group">
            <button
              type="button"
              class="bone-mini-btn"
              disabled={!boneHasPose}
              onClick={onResetBonePose}
            >
              Reset Bone
            </button>
            <button
              type="button"
              class="bone-mini-btn"
              data-testid="bone-inspector-reset-rig"
              disabled={!rigHasLivePose}
              onClick={onResetRigPose}
            >
              Reset Rig
            </button>
          </div>
        </div>
        <div class="bone-field-hint">Transient runtime pose preview. Does not overwrite saved rest pose.</div>

        {bone.joint.type === 'fixed' && !canStretch && (
          <div class="bone-empty-note" data-testid="bone-pose-fixed-notice">
            Fixed joint — local rotation and translation are locked.
          </div>
        )}

        {(bone.joint.type === 'hinge' || bone.joint.type === 'free') && (
          <label class="bone-slider-field">
            <div class="bone-slider-label">
              <span>Pose Rotation</span>
              <span>{Math.round((pose.rotationDeg ?? 0) * 10) / 10}°</span>
            </div>
            <input
              type="range"
              data-testid="bone-pose-rotation-slider"
              min={limits?.minRotationDeg ?? -180}
              max={limits?.maxRotationDeg ?? 180}
              step={1}
              value={pose.rotationDeg ?? 0}
              onInput={(event) =>
                onUpdateLivePose({
                  ...pose,
                  rotationDeg: Number(event.currentTarget.value),
                })
              }
            />
          </label>
        )}

        {bone.joint.type === 'slider' && (
          <label class="bone-slider-field">
            <div class="bone-slider-label">
              <span>Slide Distance</span>
              <span>{Math.round((pose.slide ?? 0) * 10) / 10}px</span>
            </div>
            <input
              type="range"
              data-testid="bone-pose-slider-distance"
              min={limits?.minTranslate ?? -120}
              max={limits?.maxTranslate ?? 120}
              step={1}
              value={pose.slide ?? 0}
              onInput={(event) =>
                onUpdateLivePose({
                  ...pose,
                  slide: Number(event.currentTarget.value),
                })
              }
            />
          </label>
        )}

        {bone.joint.type === 'free' && (
          <>
            <label class="bone-slider-field">
              <div class="bone-slider-label">
                <span>Translate X</span>
                <span>{Math.round((pose.translateX ?? 0) * 10) / 10}px</span>
              </div>
              <input
                type="range"
                data-testid="bone-pose-translate-x"
                min={limits?.minTranslateX ?? -160}
                max={limits?.maxTranslateX ?? 160}
                step={1}
                value={pose.translateX ?? 0}
                onInput={(event) =>
                  onUpdateLivePose({
                    ...pose,
                    translateX: Number(event.currentTarget.value),
                  })
                }
              />
            </label>
            <label class="bone-slider-field">
              <div class="bone-slider-label">
                <span>Translate Y</span>
                <span>{Math.round((pose.translateY ?? 0) * 10) / 10}px</span>
              </div>
              <input
                type="range"
                data-testid="bone-pose-translate-y"
                min={limits?.minTranslateY ?? -160}
                max={limits?.maxTranslateY ?? 160}
                step={1}
                value={pose.translateY ?? 0}
                onInput={(event) =>
                  onUpdateLivePose({
                    ...pose,
                    translateY: Number(event.currentTarget.value),
                  })
                }
              />
            </label>
          </>
        )}

        {canStretch && (
          <label class="bone-slider-field">
            <div class="bone-slider-label">
              <span>Stretch Factor</span>
              <span>{(pose.stretch ?? 1).toFixed(2)}×</span>
            </div>
            <input
              type="range"
              data-testid="bone-pose-stretch-slider"
              min={limits?.minStretch ?? 0.5}
              max={limits?.maxStretch ?? 2.0}
              step={0.05}
              value={pose.stretch ?? 1}
              onInput={(event) =>
                onUpdateLivePose({
                  ...pose,
                  stretch: Number(event.currentTarget.value),
                })
              }
            />
          </label>
        )}
      </div>

      {/* Bound Objects */}
      <div class="bone-inspector-card">
        <div class="bone-inspector-card-header">
          <div class="bone-inspector-card-title">Bound Objects ({boundToThisBone.length})</div>
          {selectedLayerNode && (
            <button
              type="button"
              class="bone-mini-btn is-accent"
              data-testid="bone-inspector-bind-selected"
              onClick={() => onBindNode(selectedLayerNode.id)}
            >
              + Bind "{selectedLayerNode.name}"
            </button>
          )}
        </div>
        {boundToThisBone.length === 0 ? (
          <div class="bone-empty-note">No Canvas objects bound to this bone yet.</div>
        ) : (
          <div class="bone-bindings-list">
            {boundToThisBone.map((binding) => {
              const node = nodeById.get(binding.targetNodeId);
              return (
                <div
                  key={binding.id}
                  class={'bone-binding-row' + (!node ? ' is-missing' : '')}
                >
                  <span class="bone-binding-name">
                    {node ? node.name : `Missing (${binding.targetNodeId})`}
                  </span>
                  <select
                    aria-label="Rebind object to bone"
                    class="bone-rebind-select"
                    value={binding.boneId}
                    onChange={(event) =>
                      onRebindNode(binding.targetNodeId, event.currentTarget.value)
                    }
                  >
                    {rig.bones.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    class="bone-row-icon-btn is-danger"
                    title="Unbind object"
                    onClick={() => onUnbindNode(binding.targetNodeId)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {onUpdatePathSkinWeights && onUnbindPathSkin && (
        <PathSkinWeightsEditor
          rig={rig}
          pathNodes={pathNodes}
          selectedNodeId={selectedLayerNode?.type === 'path' ? selectedLayerNode.id : null}
          activeBoneId={bone.id}
          onUpdateWeights={onUpdatePathSkinWeights}
          onUnbindPath={onUnbindPathSkin}
        />
      )}
    </div>
  );
}

export interface InstanceRigPreviewSectionProps {
  instanceNodeId: string;
  instanceName: string;
  component: ComponentDefinition;
  instancePoses: Readonly<DocumentRigPoseInput> | undefined;
  onUpdatePose: (rigId: string, boneId: string, pose: BonePose) => void;
  onResetInstancePoses: () => void;
}

export function InstanceRigPreviewSection({
  instanceNodeId,
  instanceName,
  component,
  instancePoses,
  onUpdatePose,
  onResetInstancePoses,
}: InstanceRigPreviewSectionProps) {
  const rigs = component.document.rigs ?? [];
  if (rigs.length === 0) return null;
  const hasAnyPose = rigs.some((rig) => hasNonRestPose(instancePoses, rig.id));

  return (
    <div
      class="bone-inspector-card is-live-pose"
      data-testid={`instance-rig-preview-${instanceNodeId}`}
    >
      <div class="bone-inspector-card-header">
        <div class="bone-inspector-card-title">Instance Rig Pose · {instanceName}</div>
        <button
          type="button"
          class="bone-mini-btn"
          disabled={!hasAnyPose}
          onClick={onResetInstancePoses}
        >
          Reset
        </button>
      </div>
      <div class="bone-field-hint">
        Isolated runtime pose preview for this Component Instance only. Master & sibling instances stay unchanged.
      </div>
      {rigs.map((rig) => (
        <div key={rig.id} class="bone-instance-rig-block">
          <div class="bone-sub-label">{rig.name}</div>
          {rig.bones.map((bone) => {
            if (bone.joint.type === 'fixed') return null;
            const pose = instancePoses?.[rig.id]?.[bone.id] ?? {};
            const boneLimits = bone.joint.limits;
            if (bone.joint.type === 'slider') {
              return (
                <label key={bone.id} class="bone-slider-field">
                  <div class="bone-slider-label">
                    <span>{bone.name} (Slide)</span>
                    <span>{Math.round(pose.slide ?? 0)}px</span>
                  </div>
                  <input
                    type="range"
                    min={boneLimits?.minTranslate ?? -120}
                    max={boneLimits?.maxTranslate ?? 120}
                    step={1}
                    value={pose.slide ?? 0}
                    onInput={(event) =>
                      onUpdatePose(rig.id, bone.id, {
                        ...pose,
                        slide: Number(event.currentTarget.value),
                      })
                    }
                  />
                </label>
              );
            }
            return (
              <label key={bone.id} class="bone-slider-field">
                <div class="bone-slider-label">
                  <span>{bone.name}</span>
                  <span>{Math.round(pose.rotationDeg ?? 0)}°</span>
                </div>
                <input
                  type="range"
                  min={boneLimits?.minRotationDeg ?? -180}
                  max={boneLimits?.maxRotationDeg ?? 180}
                  step={1}
                  value={pose.rotationDeg ?? 0}
                  onInput={(event) =>
                    onUpdatePose(rig.id, bone.id, {
                      ...pose,
                      rotationDeg: Number(event.currentTarget.value),
                    })
                  }
                />
              </label>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export interface RigAwareInspectorInnerProps {
  rigInspector: BoneInspectorSectionProps & { active: boolean };
  activeEditorId: 'main' | 'component';
  selectedNode: DesignNode | null;
  canRemoveFromCanvas: boolean;
  onRemoveFromCanvas: (nodeId: string) => void;
  renderIcon: (name: 'cursor' | 'layers' | 'trash') => JSX.Element;
  designBody: JSX.Element;
}

export function RigAwareInspectorInner({
  rigInspector,
  activeEditorId,
  selectedNode,
  canRemoveFromCanvas,
  onRemoveFromCanvas,
  renderIcon,
  designBody,
}: RigAwareInspectorInnerProps) {
  const [preferLayerInRigMode, setPreferLayerInRigMode] = useState(false);
  const rigBoneId = rigInspector.bone.id;

  useEffect(() => {
    setPreferLayerInRigMode(false);
  }, [rigBoneId]);

  const showBoneInspector = !preferLayerInRigMode || !selectedNode;

  return (
    <>
      <div class="panel-heading inspector-heading">
        <div>
          <span class="panel-kicker">{showBoneInspector ? 'RIG PROPERTIES' : 'PROPERTIES'}</span>
          <h2>Inspector</h2>
          <span
            class={`panel-context-indicator${showBoneInspector ? ' is-animation' : activeEditorId === 'component' ? ' is-component' : ''}`}
          >
            {showBoneInspector ? 'BONE RIG' : activeEditorId === 'component' ? 'COMPONENT CANVAS' : 'MAIN PAGE'}
          </span>
        </div>
        {!showBoneInspector && (
          <button
            type="button"
            class="bone-mini-btn is-accent"
            title="Switch back to selected Bone properties"
            onClick={() => setPreferLayerInRigMode(false)}
          >
            Bone
          </button>
        )}
        {!showBoneInspector && selectedNode && canRemoveFromCanvas && (
          <button
            class="icon-button danger"
            title="Remove from Canvas only"
            aria-label="Remove from Canvas only"
            onClick={() => onRemoveFromCanvas(selectedNode.id)}
          >
            {renderIcon('trash')}
          </button>
        )}
      </div>

      {showBoneInspector ? (
        <BoneInspectorSection
          {...rigInspector}
          onSwitchToLayerInspector={selectedNode ? () => setPreferLayerInRigMode(true) : undefined}
        />
      ) : (
        designBody
      )}
    </>
  );
}
