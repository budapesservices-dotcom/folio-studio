import { sanitizeProjectNetworkSecrets } from '../core/document/networkSecrets';
import { getActiveDocument } from '../core/document/project';
import { requireValidProject } from '../core/document/validation';
import type {
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  FolioDocument,
  FolioProject,
} from '../core/document/types';

function areDocumentsEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    return left.every((value, index) => areDocumentsEqual(value, right[index]));
  }
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter((key) => leftRecord[key] !== undefined).sort();
  const rightKeys = Object.keys(rightRecord).filter((key) => rightRecord[key] !== undefined).sort();
  if (leftKeys.length !== rightKeys.length || leftKeys.some((key, index) => key !== rightKeys[index])) {
    return false;
  }
  return leftKeys.every((key) => areDocumentsEqual(leftRecord[key], rightRecord[key]));
}

function normalizeComponentClips(clips: readonly AnimationClip[] | undefined): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  return clips.map((clip) => ({ ...clip, pageId: 'component-master' }));
}

function normalizeComponentMachines(
  machines: readonly AnimationStateMachine[] | undefined,
): AnimationStateMachine[] | undefined {
  if (!machines || machines.length === 0) return undefined;
  return machines.map((machine) => ({ ...machine, pageId: 'component-master' }));
}

/**
 * Build the exact project snapshot to export. While a master component is
 * open, its independent Canvas buffer is newer than the effect-synchronized
 * canonical definition. Only a changed document, animations, or stateMachines
 * produces modification timestamps, shared by the edited component and the
 * exported project.
 */
export function createProjectExportSnapshot(
  project: FolioProject,
  editingComponentId: string | null,
  componentCanvasProject: FolioProject,
): FolioProject {
  if (!editingComponentId) return sanitizeProjectNetworkSecrets(project);

  const component = project.components.find((item) => item.id === editingComponentId);
  if (!component) return sanitizeProjectNetworkSecrets(project);

  const editedDocument: FolioDocument = getActiveDocument(componentCanvasProject);
  const editedAnimations = normalizeComponentClips(componentCanvasProject.animations);
  const editedStateMachines = normalizeComponentMachines(componentCanvasProject.stateMachines);
  const canonicalAnimations = normalizeComponentClips(component.animations);
  const canonicalStateMachines = normalizeComponentMachines(component.stateMachines);

  const docsEqual = areDocumentsEqual(component.document, editedDocument);
  const animationsEqual = areDocumentsEqual(canonicalAnimations ?? [], editedAnimations ?? []);
  const stateMachinesEqual = areDocumentsEqual(canonicalStateMachines ?? [], editedStateMachines ?? []);

  if (docsEqual && animationsEqual && stateMachinesEqual) {
    return sanitizeProjectNetworkSecrets(project);
  }

  const updatedAt = new Date().toISOString();
  const snapshot: FolioProject = {
    ...project,
    metadata: { ...project.metadata, updatedAt },
    components: project.components.map((item) => {
      if (item.id !== editingComponentId) return item;
      const nextComponent: ComponentDefinition = {
        ...item,
        document: editedDocument,
        updatedAt,
      };
      if (editedAnimations && editedAnimations.length > 0) {
        nextComponent.animations = editedAnimations;
      } else {
        delete nextComponent.animations;
      }
      if (editedStateMachines && editedStateMachines.length > 0) {
        nextComponent.stateMachines = editedStateMachines;
      } else {
        delete nextComponent.stateMachines;
      }
      return nextComponent;
    }),
  };
  return requireValidProject(sanitizeProjectNetworkSecrets(snapshot));
}
