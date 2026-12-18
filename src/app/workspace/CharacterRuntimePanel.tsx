import type {
  FacialAnimationInput,
  FacialExpression,
  FacialViseme,
} from '../../engines/character';
import type { StateMachinePlaybackController } from './useStateMachinePlayback';

export interface CharacterRuntimePanelProps {
  readonly controller: StateMachinePlaybackController;
  readonly rigId: string;
}

export function CharacterRuntimePanel({ controller, rigId }: CharacterRuntimePanelProps) {
  const facialInput: FacialAnimationInput = controller.facialInputs[rigId] ?? {};
  const updateFacialInput = (patch: Partial<FacialAnimationInput>) => {
    controller.setFacialInput(rigId, { ...facialInput, ...patch });
  };
  const updateKeyBinding = (
    key: 'moveLeft' | 'moveRight' | 'jump' | 'attack' | 'dash' | 'run' | 'crouch' | 'hurt' | 'die',
    value: string,
  ) => {
    controller.setCharacterKeyboardMapping({
      [key]: value.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean),
    });
  };
  const keyBindingValue = (key: 'moveLeft' | 'moveRight' | 'jump' | 'attack' | 'dash' | 'run' | 'crouch' | 'hurt' | 'die') => {
    const mapping = controller.characterKeyboardMapping[key];
    if (mapping) return mapping.join(', ');
    const defaults: Record<typeof key, string> = {
      moveLeft: 'a, arrowleft',
      moveRight: 'd, arrowright',
      jump: 'space',
      attack: 'f',
      dash: 'e',
      run: 'shift',
      crouch: 'c',
      hurt: 'h',
      die: 'x',
    };
    return defaults[key];
  };

  return (
    <details class="animation-character-runtime-panel" data-testid="animation-character-runtime-panel">
      <summary>
        <span>Character Runtime</span>
        <span class="animation-character-runtime-status">
          {controller.isLivePlaying ? 'Live' : 'Paused'}
          {controller.connectedGamepadCount > 0
            ? ` · ${controller.connectedGamepadCount} gamepad${controller.connectedGamepadCount === 1 ? '' : 's'}`
            : ' · keyboard / gamepad ready'}
        </span>
      </summary>
      <div class="animation-character-runtime-grid">
        <label class="field-label">
          Expression
          <select
            class="select-field"
            aria-label="Facial expression"
            data-testid="character-expression"
            value={facialInput.expression ?? 'neutral'}
            onChange={(event) => updateFacialInput({ expression: event.currentTarget.value as FacialExpression })}
          >
            {(['neutral', 'happy', 'sad', 'angry', 'surprised', 'fearful'] as FacialExpression[]).map((value) => (
              <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>
            ))}
          </select>
        </label>
        <label class="field-label">
          Viseme / phoneme
          <select
            class="select-field"
            aria-label="Facial viseme"
            data-testid="character-viseme"
            value={facialInput.viseme ?? 'rest'}
            onChange={(event) => updateFacialInput({ viseme: event.currentTarget.value as FacialViseme })}
          >
            {(['rest', 'aa', 'ee', 'ih', 'oh', 'ou', 'fv', 'l', 'mbp', 'th'] as FacialViseme[]).map((value) => (
              <option key={value} value={value}>{value.toUpperCase()}</option>
            ))}
          </select>
        </label>
        <label class="field-label">
          Blink · {Math.round((facialInput.blink ?? 0) * 100)}%
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            aria-label="Facial blink"
            data-testid="character-blink"
            value={facialInput.blink ?? 0}
            onInput={(event) => updateFacialInput({ blink: Number(event.currentTarget.value) })}
          />
        </label>
        <label class="field-label">
          Mouth open · {Math.round((facialInput.mouthOpen ?? 0) * 100)}%
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            aria-label="Mouth open"
            data-testid="character-mouth-open"
            value={facialInput.mouthOpen ?? 0}
            onInput={(event) => updateFacialInput({ mouthOpen: Number(event.currentTarget.value) })}
          />
        </label>
        <label class="field-label">
          Move left keys
          <input
            class="folio-web-attr-input"
            aria-label="Move left keys"
            value={keyBindingValue('moveLeft')}
            onChange={(event) => updateKeyBinding('moveLeft', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Move right keys
          <input
            class="folio-web-attr-input"
            aria-label="Move right keys"
            value={keyBindingValue('moveRight')}
            onChange={(event) => updateKeyBinding('moveRight', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Jump keys
          <input
            class="folio-web-attr-input"
            aria-label="Jump keys"
            value={keyBindingValue('jump')}
            onChange={(event) => updateKeyBinding('jump', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Attack keys
          <input
            class="folio-web-attr-input"
            aria-label="Attack keys"
            value={keyBindingValue('attack')}
            onChange={(event) => updateKeyBinding('attack', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Dash keys
          <input
            class="folio-web-attr-input"
            aria-label="Dash keys"
            value={keyBindingValue('dash')}
            onChange={(event) => updateKeyBinding('dash', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Run keys
          <input
            class="folio-web-attr-input"
            aria-label="Run keys"
            value={keyBindingValue('run')}
            onChange={(event) => updateKeyBinding('run', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Crouch keys
          <input
            class="folio-web-attr-input"
            aria-label="Crouch keys"
            value={keyBindingValue('crouch')}
            onChange={(event) => updateKeyBinding('crouch', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Hurt keys
          <input
            class="folio-web-attr-input"
            aria-label="Hurt keys"
            value={keyBindingValue('hurt')}
            onChange={(event) => updateKeyBinding('hurt', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Die keys
          <input
            class="folio-web-attr-input"
            aria-label="Die keys"
            value={keyBindingValue('die')}
            onChange={(event) => updateKeyBinding('die', event.currentTarget.value)}
          />
        </label>
        <label class="field-label">
          Gamepad deadzone · {(controller.characterGamepadMapping.deadzone ?? 0.18).toFixed(2)}
          <input
            type="range"
            min="0"
            max="0.8"
            step="0.01"
            aria-label="Gamepad deadzone"
            data-testid="gamepad-deadzone"
            value={controller.characterGamepadMapping.deadzone ?? 0.18}
            onInput={(event) => controller.setCharacterGamepadMapping({ deadzone: Number(event.currentTarget.value) })}
          />
        </label>
        <label class="field-label">
          Gamepad jump button
          <input
            type="number"
            min="0"
            max="31"
            step="1"
            aria-label="Gamepad jump button"
            value={controller.characterGamepadMapping.jumpButton ?? 0}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isInteger(value) && value >= 0 && value <= 31) controller.setCharacterGamepadMapping({ jumpButton: value });
            }}
          />
        </label>
        <label class="field-label">
          Gamepad attack button
          <input
            type="number"
            min="0"
            max="31"
            step="1"
            aria-label="Gamepad attack button"
            value={controller.characterGamepadMapping.attackButton ?? 2}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isInteger(value) && value >= 0 && value <= 31) controller.setCharacterGamepadMapping({ attackButton: value });
            }}
          />
        </label>
        <label class="field-label">
          Gamepad dash button
          <input
            type="number"
            min="0"
            max="31"
            step="1"
            aria-label="Gamepad dash button"
            value={controller.characterGamepadMapping.dashButton ?? 1}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isInteger(value) && value >= 0 && value <= 31) controller.setCharacterGamepadMapping({ dashButton: value });
            }}
          />
        </label>
        <label class="field-label">
          Gamepad hurt button
          <input
            type="number"
            min="0"
            max="31"
            step="1"
            aria-label="Gamepad hurt button"
            value={controller.characterGamepadMapping.hurtButton ?? 3}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isInteger(value) && value >= 0 && value <= 31) controller.setCharacterGamepadMapping({ hurtButton: value });
            }}
          />
        </label>
        <label class="field-label">
          Gamepad die button
          <input
            type="number"
            min="0"
            max="31"
            step="1"
            aria-label="Gamepad die button"
            value={controller.characterGamepadMapping.dieButton ?? 7}
            onChange={(event) => {
              const value = event.currentTarget.valueAsNumber;
              if (Number.isInteger(value) && value >= 0 && value <= 31) controller.setCharacterGamepadMapping({ dieButton: value });
            }}
          />
        </label>
      </div>
      <span class="folio-field-hint">
        Controls and simulation state are transient. Press Play to drive the Character Controller in the editor Live Stage; mark scene layers as Solid / One-way Platform in Inspector. Standalone HTML5 / React export does not yet include Character Physics, gamepad input, or facial runtime parity.
      </span>
    </details>
  );
}
