import type { AnimationClip, AnimationStateMachine, AnimationStateNode } from '../../core/document/types';

export interface CharacterClipBinding {
  readonly stateId: string;
  readonly stateName: string;
  readonly clipId: string;
  readonly clipName: string;
  readonly match: 'exact-name' | 'semantic-name';
}

export interface CharacterClipBindingAmbiguity {
  readonly stateId: string;
  readonly stateName: string;
  readonly candidateClipNames: readonly string[];
}

export interface CharacterClipBindingReport {
  readonly bindings: readonly CharacterClipBinding[];
  readonly ambiguous: readonly CharacterClipBindingAmbiguity[];
  /** States left unbound because no unique, safe name match was found. */
  readonly unboundStateNames: readonly string[];
}

export interface CharacterClipBindingResult {
  readonly machine: AnimationStateMachine;
  readonly report: CharacterClipBindingReport;
}

type CharacterAction = 'idle' | 'walk' | 'run' | 'jump' | 'attack' | 'fall' | 'land' | 'dash' | 'crouch' | 'hurt' | 'die';
type CharacterSide = 'left' | 'right';
interface CharacterMotionName {
  readonly action: CharacterAction;
  readonly side: CharacterSide | null;
}

const ACTION_WORDS: Readonly<Record<CharacterAction, readonly string[]>> = {
  idle: ['idle', 'rest', 'stand', 'standing'],
  walk: ['walk', 'walking'],
  run: ['run', 'running', 'sprint', 'sprinting'],
  jump: ['jump', 'jumping', 'leap'],
  attack: ['attack', 'attacking', 'strike', 'striking'],
  fall: ['fall', 'falling', 'drop'],
  land: ['land', 'landing', 'touchdown'],
  dash: ['dash', 'dashing', 'burst'],
  crouch: ['crouch', 'crouching', 'duck'],
  hurt: ['hurt', 'hit', 'damage', 'damaged'],
  die: ['die', 'death', 'dying', 'dead'],
};

function normalizeName(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function inferMotionName(value: string): CharacterMotionName | null {
  const tokens = normalizeName(value).split(' ').filter(Boolean);
  const actions = (Object.keys(ACTION_WORDS) as CharacterAction[]).filter((action) =>
    ACTION_WORDS[action].some((word) => tokens.includes(word)),
  );
  if (actions.length !== 1) return null;

  const hasLeft = tokens.some((token) => token === 'left' || token === 'l' || token === 'kiri');
  const hasRight = tokens.some((token) => token === 'right' || token === 'r' || token === 'kanan');
  if (hasLeft && hasRight) return null;

  return {
    action: actions[0],
    side: hasLeft ? 'left' : hasRight ? 'right' : null,
  };
}

function stateCanAcceptClip(state: AnimationStateNode): boolean {
  return state.clipId === null && state.blend1D === undefined && state.blend2D === undefined;
}

function getUsedClipIds(machine: AnimationStateMachine): Set<string> {
  const used = new Set<string>();
  for (const state of machine.states) {
    if (state.clipId) used.add(state.clipId);
    for (const entry of state.blend1D?.entries ?? []) used.add(entry.clipId);
    for (const entry of state.blend2D?.entries ?? []) used.add(entry.clipId);
  }
  return used;
}

function scoreClipMatch(state: AnimationStateNode, clip: AnimationClip): number | null {
  const stateSemantic = inferMotionName(state.name);
  const clipSemantic = inferMotionName(clip.name);
  if (!stateSemantic || !clipSemantic) return null;
  if (stateSemantic.action !== clipSemantic.action || stateSemantic.side !== clipSemantic.side) return null;

  if (normalizeName(state.name) === normalizeName(clip.name)) return 1;
  const extraTokens = Math.max(
    0,
    normalizeName(clip.name).split(' ').length - normalizeName(state.name).split(' ').length,
  );
  return Math.max(0.82, 0.94 - extraTokens * 0.015);
}

/**
 * Bind existing clips to compatible character states by semantic clip name.
 *
 * The helper never reuses clips already assigned elsewhere, never overwrites
 * explicit clip/blend assignments, and leaves ambiguous or side-less matches
 * untouched. It is deterministic and safe to run more than once.
 */
export function autoBindCharacterClips(
  machine: AnimationStateMachine,
  clips: readonly AnimationClip[],
): CharacterClipBindingResult {
  const usedClipIds = getUsedClipIds(machine);
  const bindings: CharacterClipBinding[] = [];
  const ambiguous: CharacterClipBindingAmbiguity[] = [];
  const unboundStateNames: string[] = [];
  let changed = false;

  const nextStates = machine.states.map((state) => {
    if (!stateCanAcceptClip(state)) return state;

    const candidates = clips
      .filter((clip) => !usedClipIds.has(clip.id))
      .map((clip) => ({ clip, score: scoreClipMatch(state, clip) }))
      .filter((candidate): candidate is { clip: AnimationClip; score: number } => candidate.score !== null)
      .sort((a, b) => b.score - a.score || a.clip.id.localeCompare(b.clip.id));

    if (candidates.length === 0) {
      unboundStateNames.push(state.name);
      return state;
    }

    const topScore = candidates[0].score;
    const best = candidates.filter((candidate) => topScore - candidate.score < 0.05);
    if (best.length !== 1) {
      ambiguous.push({
        stateId: state.id,
        stateName: state.name,
        candidateClipNames: best.map((candidate) => candidate.clip.name),
      });
      unboundStateNames.push(state.name);
      return state;
    }

    const selected = best[0].clip;
    usedClipIds.add(selected.id);
    changed = true;
    bindings.push({
      stateId: state.id,
      stateName: state.name,
      clipId: selected.id,
      clipName: selected.name,
      match: normalizeName(state.name) === normalizeName(selected.name) ? 'exact-name' : 'semantic-name',
    });
    return { ...state, clipId: selected.id };
  });

  return {
    machine: changed ? { ...machine, states: nextStates } : machine,
    report: { bindings, ambiguous, unboundStateNames },
  };
}
