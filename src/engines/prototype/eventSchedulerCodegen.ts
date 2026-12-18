/**
 * Emits the same trailing-debounce / leading-throttle contract used by the
 * headless runtime for generated Live Preview and React runtime bundles.
 */
export function emitLogicEventSchedulerHelperLines(indent = '', typed = false): string[] {
  return [
    ...(typed
      ? [
          'type LogicEventSchedulerState = { debounceTimers: Record<string, ReturnType<typeof setTimeout>>; throttleTimes: Record<string, number> };',
          'function createLogicEventSchedulerState(): LogicEventSchedulerState { return { debounceTimers: Object.create(null), throttleTimes: Object.create(null) }; }',
          'function scheduleLogicEvent(state: LogicEventSchedulerState, key: string, data: Record<string, unknown>, run: () => void): "immediate" | "debounced" | "throttled" {',
        ]
      : [
          'function createLogicEventSchedulerState() { return { debounceTimers: Object.create(null), throttleTimes: Object.create(null) }; }',
          'function scheduleLogicEvent(state, key, data, run) {',
        ]),
    '  var debounceMs = typeof data.debounceMs === "number" && Number.isFinite(data.debounceMs) ? Math.min(60000, Math.max(0, Math.floor(data.debounceMs))) : 0;',
    '  var throttleMs = typeof data.throttleMs === "number" && Number.isFinite(data.throttleMs) ? Math.min(60000, Math.max(0, Math.floor(data.throttleMs))) : 0;',
    '  if (debounceMs > 0) {',
    '    var pending = state.debounceTimers[key];',
    '    if (pending !== undefined) clearTimeout(pending);',
    '    state.debounceTimers[key] = setTimeout(function () { delete state.debounceTimers[key]; run(); }, debounceMs);',
    '    return "debounced";',
    '  }',
    '  if (throttleMs > 0) {',
    '    var now = Date.now();',
    '    var previous = state.throttleTimes[key];',
    '    if (typeof previous === "number" && now - previous < throttleMs) return "throttled";',
    '    state.throttleTimes[key] = now;',
    '  }',
    '  return "immediate";',
    '}',
    typed
      ? 'function clearLogicEventScheduler(state: LogicEventSchedulerState): void { Object.keys(state.debounceTimers).forEach(function (key) { clearTimeout(state.debounceTimers[key]); }); state.debounceTimers = Object.create(null); state.throttleTimes = Object.create(null); }'
      : 'function clearLogicEventScheduler(state) { Object.keys(state.debounceTimers).forEach(function (key) { clearTimeout(state.debounceTimers[key]); }); state.debounceTimers = Object.create(null); state.throttleTimes = Object.create(null); }',
  ].map((line) => `${indent}${line}`);
}
