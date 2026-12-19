import { describe, expect, it } from 'vitest';
import {
  NATIVE_ENGINE_CONTRACT_VERSION,
  NATIVE_ENGINE_IR_SCHEMA_VERSION,
  negotiateNativeEngine,
  validateNativeEngineBufferDescriptor,
  type NativeEngineBufferDescriptor,
  type NativeEngineDescriptor,
  type NativeEngineIrEnvelope,
  type NativeEngineRequirements,
} from '../src/core/kernels/nativeEngineContract';

const descriptor: NativeEngineDescriptor = {
  id: 'folio.geometry.reference',
  version: '1.0.0',
  supportedContractVersions: [NATIVE_ENGINE_CONTRACT_VERSION],
  supportedIrSchemaVersions: [NATIVE_ENGINE_IR_SCHEMA_VERSION],
  capabilities: ['compute.spatial-index', 'compute.vector-geometry'],
  transports: ['direct', 'worker-message', 'wasm-linear-memory'],
  ownershipModes: ['structured-clone', 'wasm-linear-memory'],
  memory: {
    maxRequestBytes: 4_000_000,
    maxResponseBytes: 2_000_000,
    maxBufferBytes: 8_000_000,
    maxInFlightRequests: 2,
  },
};

const requirements: NativeEngineRequirements = {
  contractVersion: NATIVE_ENGINE_CONTRACT_VERSION,
  irSchemaVersion: NATIVE_ENGINE_IR_SCHEMA_VERSION,
  requiredCapabilities: ['compute.spatial-index', 'compute.vector-geometry'],
  preferredTransports: ['worker-message', 'direct'],
  preferredOwnershipModes: ['structured-clone', 'wasm-linear-memory'],
  estimatedRequestBytes: 1024,
  estimatedResponseBytes: 512,
  requiredBufferBytes: 2048,
  concurrentRequests: 2,
};

describe('FOLIO Native Engine Contract v1', () => {
  it('negotiates the preferred supported transport and a safe ownership mode', () => {
    const result = negotiateNativeEngine(descriptor, requirements);

    expect(result).toMatchObject({
      compatible: true,
      engineId: 'folio.geometry.reference',
      contractVersion: 1,
      irSchemaVersion: 1,
      selectedTransport: 'worker-message',
      selectedOwnershipMode: 'structured-clone',
      grantedCapabilities: ['compute.spatial-index', 'compute.vector-geometry'],
    });
  });

  it('reports version, schema, capability, and transport incompatibilities explicitly', () => {
    const result = negotiateNativeEngine(descriptor, {
      ...requirements,
      contractVersion: 2,
      irSchemaVersion: 7,
      requiredCapabilities: ['physics.character-controller'],
      requiredTransport: 'webgpu-buffer',
    });

    expect(result.compatible).toBe(false);
    if (result.compatible) throw new Error('Expected an incompatible engine result.');
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'CONTRACT_VERSION_UNSUPPORTED',
      'IR_SCHEMA_UNSUPPORTED',
      'CAPABILITY_UNAVAILABLE',
      'TRANSPORT_UNAVAILABLE',
    ]));
  });

  it('rejects requests that exceed the engine memory and concurrency budget', () => {
    const result = negotiateNativeEngine(descriptor, {
      ...requirements,
      estimatedRequestBytes: 5_000_000,
      estimatedResponseBytes: 3_000_000,
      requiredBufferBytes: 9_000_000,
      concurrentRequests: 3,
    });

    expect(result.compatible).toBe(false);
    if (result.compatible) throw new Error('Expected a budget rejection.');
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'REQUEST_LIMIT_EXCEEDED',
      'RESPONSE_LIMIT_EXCEEDED',
      'BUFFER_LIMIT_EXCEEDED',
      'CONCURRENCY_LIMIT_EXCEEDED',
    ]));
  });

  it('rejects invalid descriptors and malformed requirement values', () => {
    const invalidDescriptor = {
      ...descriptor,
      memory: { ...descriptor.memory, maxBufferBytes: Number.POSITIVE_INFINITY },
    };
    const result = negotiateNativeEngine(invalidDescriptor, {
      ...requirements,
      estimatedRequestBytes: -1,
    });

    expect(result.compatible).toBe(false);
    if (result.compatible) throw new Error('Expected descriptor validation to fail.');
    expect(result.issues.map(issue => issue.code)).toContain('INVALID_DESCRIPTOR');
    expect(result.issues.map(issue => issue.code)).toContain('INVALID_REQUIREMENT');
  });

  it('rejects malformed runtime manifests without throwing', () => {
    const malformedDescriptor = {
      ...descriptor,
      supportedContractVersions: [1, 1, 0],
      capabilities: ['compute.spatial-index', 'unknown-capability'],
      transports: null,
    } as unknown as NativeEngineDescriptor;
    const malformedRequirements = {
      ...requirements,
      preferredTransports: 'worker-message',
      requiredCapabilities: [null],
    } as unknown as NativeEngineRequirements;

    expect(() => negotiateNativeEngine(
      malformedDescriptor,
      malformedRequirements,
    )).not.toThrow();

    const result = negotiateNativeEngine(malformedDescriptor, malformedRequirements);
    expect(result.compatible).toBe(false);
    if (result.compatible) throw new Error('Expected malformed runtime data to be rejected.');
    expect(result.issues.map(issue => issue.code)).toEqual(expect.arrayContaining([
      'INVALID_DESCRIPTOR',
      'INVALID_REQUIREMENT',
    ]));
  });

  it('validates typed buffer bounds, element size, and alignment', () => {
    const valid = validateNativeEngineBufferDescriptor(4096, {
      byteOffset: 64,
      byteLength: 512,
      alignmentBytes: 16,
      elementType: 'f32',
      ownership: 'engine-owned',
      lifetime: 'engine-session',
    }, 1024);

    expect(valid).toEqual({ valid: true, issues: [] });

    const invalid = validateNativeEngineBufferDescriptor(16, {
      byteOffset: 6,
      byteLength: 14,
      alignmentBytes: 4,
      elementType: 'f64',
      ownership: 'caller-owned',
      lifetime: 'request',
    }, 8);

    expect(invalid.valid).toBe(false);
    expect(invalid.issues).toEqual(expect.arrayContaining([
      'ELEMENT_ALIGNMENT_MISMATCH',
      'ELEMENT_LENGTH_MISMATCH',
      'BUFFER_LIMIT_EXCEEDED',
      'BUFFER_OUT_OF_BOUNDS',
    ]));
  });

  it('rejects unknown buffer element and ownership metadata without throwing', () => {
    const invalid = validateNativeEngineBufferDescriptor(1024, {
      byteOffset: 0,
      byteLength: 16,
      alignmentBytes: 8,
      elementType: 'vec4' as NativeEngineBufferDescriptor['elementType'],
      ownership: 'mystery' as NativeEngineBufferDescriptor['ownership'],
      lifetime: 'forever' as NativeEngineBufferDescriptor['lifetime'],
    }, 1024);

    expect(invalid.valid).toBe(false);
    expect(invalid.issues).toEqual(expect.arrayContaining([
      'INVALID_ELEMENT_TYPE',
      'INVALID_OWNERSHIP',
      'INVALID_LIFETIME',
    ]));

    const missing = validateNativeEngineBufferDescriptor(
      1024,
      null as unknown as NativeEngineBufferDescriptor,
      1024,
    );
    expect(missing.valid).toBe(false);
    expect(missing.issues).toContain('INVALID_BYTE_OFFSET');
  });

  it('provides a typed derived-IR envelope without changing canonical .flop data', () => {
    const envelope: NativeEngineIrEnvelope<{ vertexCount: number }> = {
      contractVersion: NATIVE_ENGINE_CONTRACT_VERSION,
      irSchemaVersion: NATIVE_ENGINE_IR_SCHEMA_VERSION,
      source: { format: 'flop-json-v2', projectRevision: 18 },
      coordinates: {
        spaceId: 'document',
        lengthUnit: 'css-px',
        angleUnit: 'degree',
        timeUnit: 'millisecond',
      },
      payload: { vertexCount: 32 },
    };

    expect(envelope.source).toEqual({ format: 'flop-json-v2', projectRevision: 18 });
    expect(envelope.payload.vertexCount).toBe(32);
  });
});
