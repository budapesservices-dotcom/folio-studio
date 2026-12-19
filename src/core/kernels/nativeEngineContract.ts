/**
 * FOLIO Native Engine Contract v1.
 *
 * This module defines negotiation and validation primitives only. It does not
 * register or activate a Rust/WASM/WebGPU engine, and it never replaces .flop
 * as the canonical project source of truth.
 */
export const NATIVE_ENGINE_CONTRACT_VERSION = 1 as const;
export const NATIVE_ENGINE_IR_SCHEMA_VERSION = 1 as const;

export type NativeEngineCapability =
  | 'compute.spatial-index'
  | 'compute.vector-geometry'
  | 'compute.auto-layout'
  | 'compute.accessibility-audit'
  | 'motion.forward-kinematics'
  | 'motion.inverse-kinematics'
  | 'motion.path-skinning'
  | 'motion.secondary-physics'
  | 'physics.character-controller'
  | 'render.webgpu-batch';

export type NativeEngineTransport =
  | 'direct'
  | 'worker-message'
  | 'wasm-linear-memory'
  | 'webgpu-buffer';

export type NativeEngineMessageOwnership =
  | 'structured-clone'
  | 'transferred-buffer'
  | 'shared-memory'
  | 'wasm-linear-memory';

export interface NativeEngineMemoryLimits {
  /** Maximum structured-clone or serialized request size in bytes. */
  readonly maxRequestBytes: number;
  /** Maximum structured-clone or serialized response size in bytes. */
  readonly maxResponseBytes: number;
  /** Maximum single buffer allocation or view length in bytes. */
  readonly maxBufferBytes: number;
  /** Maximum concurrent requests accepted by this engine instance. */
  readonly maxInFlightRequests: number;
}

export interface NativeEngineDescriptor {
  readonly id: string;
  readonly version: string;
  readonly supportedContractVersions: readonly number[];
  readonly supportedIrSchemaVersions: readonly number[];
  readonly capabilities: readonly NativeEngineCapability[];
  readonly transports: readonly NativeEngineTransport[];
  readonly ownershipModes: readonly NativeEngineMessageOwnership[];
  readonly memory: NativeEngineMemoryLimits;
}

export interface NativeEngineRequirements {
  readonly contractVersion: number;
  readonly irSchemaVersion: number;
  readonly requiredCapabilities: readonly NativeEngineCapability[];
  readonly requiredTransport?: NativeEngineTransport;
  readonly preferredTransports?: readonly NativeEngineTransport[];
  readonly requiredOwnershipMode?: NativeEngineMessageOwnership;
  readonly preferredOwnershipModes?: readonly NativeEngineMessageOwnership[];
  readonly estimatedRequestBytes?: number;
  readonly estimatedResponseBytes?: number;
  readonly requiredBufferBytes?: number;
  readonly concurrentRequests?: number;
}

export type NativeEngineNegotiationIssueCode =
  | 'INVALID_DESCRIPTOR'
  | 'INVALID_REQUIREMENT'
  | 'CONTRACT_VERSION_UNSUPPORTED'
  | 'IR_SCHEMA_UNSUPPORTED'
  | 'CAPABILITY_UNAVAILABLE'
  | 'TRANSPORT_UNAVAILABLE'
  | 'OWNERSHIP_UNAVAILABLE'
  | 'REQUEST_LIMIT_EXCEEDED'
  | 'RESPONSE_LIMIT_EXCEEDED'
  | 'BUFFER_LIMIT_EXCEEDED'
  | 'CONCURRENCY_LIMIT_EXCEEDED';

export interface NativeEngineNegotiationIssue {
  readonly code: NativeEngineNegotiationIssueCode;
  readonly detail: string;
}

export type NativeEngineNegotiationResult =
  | {
      readonly compatible: true;
      readonly engineId: string;
      readonly engineVersion: string;
      readonly contractVersion: number;
      readonly irSchemaVersion: number;
      readonly selectedTransport: NativeEngineTransport;
      readonly selectedOwnershipMode: NativeEngineMessageOwnership;
      readonly grantedCapabilities: readonly NativeEngineCapability[];
      readonly memory: NativeEngineMemoryLimits;
    }
  | {
      readonly compatible: false;
      readonly engineId: string;
      readonly issues: readonly NativeEngineNegotiationIssue[];
    };

export type NativeEngineBufferElementType = 'u8' | 'i32' | 'u32' | 'f32' | 'f64';
export type NativeEngineBufferOwnership = 'caller-owned' | 'engine-owned' | 'shared';
export type NativeEngineBufferLifetime = 'request' | 'engine-session';

export interface NativeEngineBufferDescriptor {
  readonly byteOffset: number;
  readonly byteLength: number;
  /** Required alignment in bytes; must be a positive power of two. */
  readonly alignmentBytes: number;
  readonly elementType: NativeEngineBufferElementType;
  readonly ownership: NativeEngineBufferOwnership;
  readonly lifetime: NativeEngineBufferLifetime;
}

export type NativeEngineBufferIssue =
  | 'INVALID_BACKING_LENGTH'
  | 'INVALID_BYTE_OFFSET'
  | 'INVALID_BYTE_LENGTH'
  | 'INVALID_ALIGNMENT'
  | 'INVALID_ELEMENT_TYPE'
  | 'INVALID_OWNERSHIP'
  | 'INVALID_LIFETIME'
  | 'INVALID_MAX_BUFFER_LENGTH'
  | 'ELEMENT_ALIGNMENT_MISMATCH'
  | 'ELEMENT_LENGTH_MISMATCH'
  | 'BUFFER_LIMIT_EXCEEDED'
  | 'BUFFER_OUT_OF_BOUNDS';

export interface NativeEngineBufferValidationResult {
  readonly valid: boolean;
  readonly issues: readonly NativeEngineBufferIssue[];
}

export interface NativeEngineIrCoordinateMetadata {
  /** Stable coordinate-space identifier, e.g. document, component-local, or world. */
  readonly spaceId: string;
  readonly lengthUnit: 'css-px' | 'meter' | 'unitless';
  readonly angleUnit: 'radian' | 'degree';
  readonly timeUnit: 'millisecond' | 'second';
}

/**
 * Derived runtime data envelope. Its payload is rebuilt from the canonical
 * .flop v2 project and must never be persisted as a competing source of truth.
 */
export interface NativeEngineIrEnvelope<TPayload> {
  readonly contractVersion: typeof NATIVE_ENGINE_CONTRACT_VERSION;
  readonly irSchemaVersion: typeof NATIVE_ENGINE_IR_SCHEMA_VERSION;
  readonly source: {
    readonly format: 'flop-json-v2';
    readonly projectRevision: number;
  };
  readonly coordinates: NativeEngineIrCoordinateMetadata;
  readonly payload: TPayload;
}

const NATIVE_ENGINE_CAPABILITIES: readonly NativeEngineCapability[] = [
  'compute.spatial-index',
  'compute.vector-geometry',
  'compute.auto-layout',
  'compute.accessibility-audit',
  'motion.forward-kinematics',
  'motion.inverse-kinematics',
  'motion.path-skinning',
  'motion.secondary-physics',
  'physics.character-controller',
  'render.webgpu-batch',
];

const NATIVE_ENGINE_TRANSPORTS: readonly NativeEngineTransport[] = [
  'direct',
  'worker-message',
  'wasm-linear-memory',
  'webgpu-buffer',
];

const NATIVE_ENGINE_OWNERSHIP_MODES: readonly NativeEngineMessageOwnership[] = [
  'structured-clone',
  'transferred-buffer',
  'shared-memory',
  'wasm-linear-memory',
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value >= 0;
}

function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isSafeInteger(value)
    && value > 0;
}

function isPositiveSafeIntegerArray(value: unknown): value is readonly number[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every(isPositiveSafeInteger)
    && new Set(value).size === value.length;
}

function isEnumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
): value is T {
  return typeof value === 'string' && allowed.includes(value as T);
}

function isUniqueEnumArray<T extends string>(
  value: unknown,
  allowed: readonly T[],
  allowEmpty = false,
): value is readonly T[] {
  return Array.isArray(value)
    && (allowEmpty || value.length > 0)
    && value.every((entry) => isEnumValue(entry, allowed))
    && new Set(value).size === value.length;
}

function isOptionalEnumValue<T extends string>(
  value: unknown,
  allowed: readonly T[],
): boolean {
  return value === undefined || isEnumValue(value, allowed);
}

function isOptionalEnumArray<T extends string>(
  value: unknown,
  allowed: readonly T[],
): boolean {
  return value === undefined || isUniqueEnumArray(value, allowed, true);
}

function isOptionalNonNegativeSafeInteger(value: unknown): boolean {
  return value === undefined || isNonNegativeSafeInteger(value);
}

function isOptionalPositiveSafeInteger(value: unknown): boolean {
  return value === undefined || isPositiveSafeInteger(value);
}

function isValidMemoryLimits(memory: unknown): memory is NativeEngineMemoryLimits {
  if (!isRecord(memory)) return false;
  return isNonNegativeSafeInteger(memory.maxRequestBytes)
    && isNonNegativeSafeInteger(memory.maxResponseBytes)
    && isNonNegativeSafeInteger(memory.maxBufferBytes)
    && isPositiveSafeInteger(memory.maxInFlightRequests);
}

function isNativeEngineDescriptor(value: unknown): value is NativeEngineDescriptor {
  if (!isRecord(value)) return false;
  return typeof value.id === 'string'
    && value.id.trim().length > 0
    && typeof value.version === 'string'
    && value.version.trim().length > 0
    && isPositiveSafeIntegerArray(value.supportedContractVersions)
    && isPositiveSafeIntegerArray(value.supportedIrSchemaVersions)
    && isUniqueEnumArray(value.capabilities, NATIVE_ENGINE_CAPABILITIES)
    && isUniqueEnumArray(value.transports, NATIVE_ENGINE_TRANSPORTS)
    && isUniqueEnumArray(value.ownershipModes, NATIVE_ENGINE_OWNERSHIP_MODES)
    && isValidMemoryLimits(value.memory);
}

function isNativeEngineRequirements(value: unknown): value is NativeEngineRequirements {
  if (!isRecord(value)) return false;
  return isPositiveSafeInteger(value.contractVersion)
    && isPositiveSafeInteger(value.irSchemaVersion)
    && isUniqueEnumArray(value.requiredCapabilities, NATIVE_ENGINE_CAPABILITIES, true)
    && isOptionalEnumValue(value.requiredTransport, NATIVE_ENGINE_TRANSPORTS)
    && isOptionalEnumArray(value.preferredTransports, NATIVE_ENGINE_TRANSPORTS)
    && isOptionalEnumValue(value.requiredOwnershipMode, NATIVE_ENGINE_OWNERSHIP_MODES)
    && isOptionalEnumArray(value.preferredOwnershipModes, NATIVE_ENGINE_OWNERSHIP_MODES)
    && isOptionalNonNegativeSafeInteger(value.estimatedRequestBytes)
    && isOptionalNonNegativeSafeInteger(value.estimatedResponseBytes)
    && isOptionalNonNegativeSafeInteger(value.requiredBufferBytes)
    && isOptionalPositiveSafeInteger(value.concurrentRequests);
}

const DEFAULT_OWNERSHIP_PREFERENCE: readonly NativeEngineMessageOwnership[] = [
  'structured-clone',
  'wasm-linear-memory',
  'transferred-buffer',
  'shared-memory',
];

/**
 * Selects a compatible engine without loading or executing it.
 * Preferred transports and ownership modes may fall back to another
 * advertised option; required values never silently fall back.
 */
export function negotiateNativeEngine(
  descriptor: NativeEngineDescriptor,
  requirements: NativeEngineRequirements,
): NativeEngineNegotiationResult {
  const issues: NativeEngineNegotiationIssue[] = [];
  const addIssue = (code: NativeEngineNegotiationIssueCode, detail: string): void => {
    issues.push({ code, detail });
  };

  const engineId = isRecord(descriptor)
    && typeof descriptor.id === 'string'
    && descriptor.id.trim().length > 0
    ? descriptor.id
    : 'unknown';

  if (!isNativeEngineDescriptor(descriptor)) {
    addIssue(
      'INVALID_DESCRIPTOR',
      'Engine descriptor contains invalid identity, version lists, capabilities, transports, ownership modes, or memory limits.',
    );
  }

  if (!isNativeEngineRequirements(requirements)) {
    addIssue(
      'INVALID_REQUIREMENT',
      'Contract, IR schema, capability, transport, ownership, byte estimate, buffer size, or concurrency requirement is invalid.',
    );
  }

  // Manifest and request data can originate outside the typed application.
  // Stop before reading nested fields if either runtime shape is malformed.
  if (issues.length > 0) {
    return { compatible: false, engineId, issues };
  }

  if (!descriptor.supportedContractVersions.includes(requirements.contractVersion)) {
    addIssue(
      'CONTRACT_VERSION_UNSUPPORTED',
      'Engine "' + descriptor.id + '" does not support contract version ' + requirements.contractVersion + '.',
    );
  }

  if (!descriptor.supportedIrSchemaVersions.includes(requirements.irSchemaVersion)) {
    addIssue(
      'IR_SCHEMA_UNSUPPORTED',
      'Engine "' + descriptor.id + '" does not support IR schema version ' + requirements.irSchemaVersion + '.',
    );
  }

  const missingCapabilities = requirements.requiredCapabilities.filter(
    (capability) => !descriptor.capabilities.includes(capability),
  );
  if (missingCapabilities.length > 0) {
    addIssue(
      'CAPABILITY_UNAVAILABLE',
      'Missing required capabilities: ' + missingCapabilities.join(', ') + '.',
    );
  }

  const selectedTransport = requirements.requiredTransport
    ? descriptor.transports.includes(requirements.requiredTransport)
      ? requirements.requiredTransport
      : undefined
    : (requirements.preferredTransports ?? []).find(
      (transport) => descriptor.transports.includes(transport),
    ) ?? descriptor.transports[0];

  if (!selectedTransport) {
    addIssue(
      'TRANSPORT_UNAVAILABLE',
      requirements.requiredTransport
        ? 'Required transport "' + requirements.requiredTransport + '" is unavailable.'
        : 'Engine does not advertise a usable transport.',
    );
  }

  const ownershipPreferences = requirements.requiredOwnershipMode
    ? [requirements.requiredOwnershipMode]
    : requirements.preferredOwnershipModes ?? DEFAULT_OWNERSHIP_PREFERENCE;
  const selectedOwnershipMode = ownershipPreferences.find(
    (mode) => descriptor.ownershipModes.includes(mode),
  );

  if (!selectedOwnershipMode) {
    addIssue(
      'OWNERSHIP_UNAVAILABLE',
      requirements.requiredOwnershipMode
        ? 'Required ownership mode "' + requirements.requiredOwnershipMode + '" is unavailable.'
        : 'Engine does not advertise a compatible memory ownership mode.',
    );
  }

  if (
    requirements.estimatedRequestBytes !== undefined
    && requirements.estimatedRequestBytes > descriptor.memory.maxRequestBytes
  ) {
    addIssue(
      'REQUEST_LIMIT_EXCEEDED',
      'Estimated request size ' + requirements.estimatedRequestBytes + ' exceeds ' + descriptor.memory.maxRequestBytes + ' bytes.',
    );
  }

  if (
    requirements.estimatedResponseBytes !== undefined
    && requirements.estimatedResponseBytes > descriptor.memory.maxResponseBytes
  ) {
    addIssue(
      'RESPONSE_LIMIT_EXCEEDED',
      'Estimated response size ' + requirements.estimatedResponseBytes + ' exceeds ' + descriptor.memory.maxResponseBytes + ' bytes.',
    );
  }

  if (
    requirements.requiredBufferBytes !== undefined
    && requirements.requiredBufferBytes > descriptor.memory.maxBufferBytes
  ) {
    addIssue(
      'BUFFER_LIMIT_EXCEEDED',
      'Required buffer size ' + requirements.requiredBufferBytes + ' exceeds ' + descriptor.memory.maxBufferBytes + ' bytes.',
    );
  }

  const concurrentRequests = requirements.concurrentRequests ?? 1;
  if (concurrentRequests > descriptor.memory.maxInFlightRequests) {
    addIssue(
      'CONCURRENCY_LIMIT_EXCEEDED',
      'Requested concurrency ' + concurrentRequests + ' exceeds ' + descriptor.memory.maxInFlightRequests + '.',
    );
  }

  if (issues.length > 0 || !selectedTransport || !selectedOwnershipMode) {
    return { compatible: false, engineId: descriptor.id, issues };
  }

  return {
    compatible: true,
    engineId: descriptor.id,
    engineVersion: descriptor.version,
    contractVersion: requirements.contractVersion,
    irSchemaVersion: requirements.irSchemaVersion,
    selectedTransport,
    selectedOwnershipMode,
    grantedCapabilities: requirements.requiredCapabilities,
    memory: descriptor.memory,
  };
}

const ELEMENT_BYTE_LENGTH: Readonly<Record<NativeEngineBufferElementType, number>> = {
  u8: 1,
  i32: 4,
  u32: 4,
  f32: 4,
  f64: 8,
};

/**
 * Validates a buffer view before an engine reads or writes it. This is a pure
 * range/alignment check; ownership and lifetime must also be enforced by the
 * adapter that created and retains the backing memory.
 */
export function validateNativeEngineBufferDescriptor(
  backingBufferByteLength: number,
  descriptor: NativeEngineBufferDescriptor,
  maxBufferBytes: number,
): NativeEngineBufferValidationResult {
  const issues: NativeEngineBufferIssue[] = [];
  const bufferRecord = isRecord(descriptor) ? descriptor : null;
  const byteOffset = bufferRecord?.byteOffset;
  const byteLength = bufferRecord?.byteLength;
  const alignmentBytes = bufferRecord?.alignmentBytes;
  const elementType = bufferRecord?.elementType;
  const ownership = bufferRecord?.ownership;
  const lifetime = bufferRecord?.lifetime;
  const elementByteLength = isEnumValue(
    elementType,
    Object.keys(ELEMENT_BYTE_LENGTH) as NativeEngineBufferElementType[],
  )
    ? ELEMENT_BYTE_LENGTH[elementType]
    : undefined;

  if (!isNonNegativeSafeInteger(backingBufferByteLength)) {
    issues.push('INVALID_BACKING_LENGTH');
  }
  if (!isNonNegativeSafeInteger(byteOffset)) {
    issues.push('INVALID_BYTE_OFFSET');
  }
  if (!isNonNegativeSafeInteger(byteLength)) {
    issues.push('INVALID_BYTE_LENGTH');
  }
  if (
    !isPositiveSafeInteger(alignmentBytes)
    || Math.log2(alignmentBytes) % 1 !== 0
  ) {
    issues.push('INVALID_ALIGNMENT');
  } else if (
    elementByteLength !== undefined
    && alignmentBytes >= elementByteLength
    && isNonNegativeSafeInteger(byteOffset)
    && byteOffset % alignmentBytes !== 0
  ) {
    issues.push('ELEMENT_ALIGNMENT_MISMATCH');
  } else if (elementByteLength !== undefined && alignmentBytes < elementByteLength) {
    issues.push('ELEMENT_ALIGNMENT_MISMATCH');
  }
  if (elementByteLength === undefined) {
    issues.push('INVALID_ELEMENT_TYPE');
  } else if (
    isNonNegativeSafeInteger(byteLength)
    && byteLength % elementByteLength !== 0
  ) {
    issues.push('ELEMENT_LENGTH_MISMATCH');
  }
  if (!isEnumValue(ownership, ['caller-owned', 'engine-owned', 'shared'])) {
    issues.push('INVALID_OWNERSHIP');
  }
  if (!isEnumValue(lifetime, ['request', 'engine-session'])) {
    issues.push('INVALID_LIFETIME');
  }
  if (!isNonNegativeSafeInteger(maxBufferBytes)) {
    issues.push('INVALID_MAX_BUFFER_LENGTH');
  } else if (isNonNegativeSafeInteger(byteLength) && byteLength > maxBufferBytes) {
    issues.push('BUFFER_LIMIT_EXCEEDED');
  }
  if (
    isNonNegativeSafeInteger(backingBufferByteLength)
    && isNonNegativeSafeInteger(byteOffset)
    && isNonNegativeSafeInteger(byteLength)
    && (
      !Number.isSafeInteger(byteOffset + byteLength)
      || byteOffset + byteLength > backingBufferByteLength
    )
  ) {
    issues.push('BUFFER_OUT_OF_BOUNDS');
  }

  return { valid: issues.length === 0, issues };
}
