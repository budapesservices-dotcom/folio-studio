export type StateMachineInputAction =
  | 'moveX'
  | 'moveY'
  | 'lookX'
  | 'lookY'
  | 'jump'
  | 'run'
  | 'crouch'
  | 'dash'
  | 'attack'
  | 'interact';

export type StateMachineInputBinding =
  | { readonly device: 'keyboard'; readonly code: string; readonly value?: -1 | 1 }
  | { readonly device: 'gamepad-button'; readonly button: number; readonly gamepadIndex?: number }
  | {
      readonly device: 'gamepad-axis';
      readonly axis: number;
      readonly gamepadIndex?: number;
      readonly deadzone?: number;
      readonly invert?: boolean;
      readonly direction?: -1 | 1;
    };

export type StateMachineInputBindings =
  Partial<Record<StateMachineInputAction, readonly StateMachineInputBinding[]>>;
export type StateMachineInputParameterMap =
  Partial<Record<StateMachineInputAction, string>>;

/** Optional, explicitly enabled device bindings for interactive State Machine playback. */
export interface StateMachineInputConfig {
  readonly enabled: boolean;
  readonly bindings: StateMachineInputBindings;
  /** Maps normalized actions to stable Boolean/Number/Trigger parameter IDs. */
  readonly parameterMap: StateMachineInputParameterMap;
}
