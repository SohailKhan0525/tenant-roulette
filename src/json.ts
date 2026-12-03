import { Buffer } from 'node:buffer';
import { types } from 'node:util';
import { TenantRouletteError, type JsonValue } from './types.js';

export const JSON_CAPS = Object.freeze({
  maxDepth: 32,
  maxNodes: 100_000,
  maxStringBytes: 65_536,
});

export interface JsonLimits {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxStringBytes?: number;
  /** Maximum UTF-8 bytes in the canonical encoding, including punctuation and keys. */
  readonly maxBytes?: number;
}

export interface JsonInspection {
  readonly value: JsonValue;
  readonly canonical: string;
  readonly bytes: number;
  readonly nodes: number;
}

type EncodingMode = 'clone' | 'canonical' | 'inspect';
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);

function invalid(message: string): never {
  throw new TenantRouletteError('INVALID_SUITE', message);
}

function exceeded(message: string): never {
  throw new TenantRouletteError('SCHEMA_LIMIT', message);
}

function resolveLimit(value: number | undefined, fallback: number, cap: number): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > cap) {
    return exceeded('Invalid JSON validation bound');
  }
  return value;
}

function processJson(value: unknown, opts: JsonLimits, mode: EncodingMode): JsonInspection {
  const maxDepth = resolveLimit(opts.maxDepth, JSON_CAPS.maxDepth, JSON_CAPS.maxDepth);
  const maxNodes = resolveLimit(opts.maxNodes, JSON_CAPS.maxNodes, JSON_CAPS.maxNodes);
  const maxStringBytes = resolveLimit(opts.maxStringBytes, JSON_CAPS.maxStringBytes, JSON_CAPS.maxStringBytes);
  const maxBytes = resolveLimit(opts.maxBytes, 1_048_576, 134_217_728);
  const ancestors = new Set<object>();
  const pieces: string[] = [];
  const clone = mode !== 'canonical';
  let bytes = 0;
  let nodes = 0;

  function debitNodes(count = 1): void {
    nodes += count;
    if (nodes > maxNodes) exceeded('JSON node count exceeded');
  }

  function emit(piece: string): void {
    bytes += Buffer.byteLength(piece, 'utf8');
    if (bytes > maxBytes) exceeded('Canonical JSON byte count exceeded');
    if (mode !== 'clone') pieces.push(piece);
  }

  function encodeString(s: string): void {
    if (s.length > maxStringBytes || Buffer.byteLength(s, 'utf8') > maxStringBytes) {
      exceeded('JSON string byte count exceeded');
    }
    emit(JSON.stringify(s));
  }

  function dataProperty(obj: object, key: string): unknown {
    const own = Object.getOwnPropertyDescriptor(obj, key);
    if (!own || !own.enumerable || !('value' in own)) {
      return invalid('JSON properties must be enumerable data properties');
    }
    return own.value;
  }

  function walk(input: unknown, depth: number): JsonValue {
    if (depth > maxDepth) exceeded('JSON depth exceeded');
    debitNodes();
    if (input === null || typeof input === 'boolean') {
      emit(String(input));
      return input;
    }
    if (typeof input === 'string') {
      encodeString(input);
      return input;
    }
    if (typeof input === 'number') {
      if (!Number.isFinite(input)) return invalid('JSON numbers must be finite');
      const n = Object.is(input, -0) ? 0 : input;
      emit(JSON.stringify(n));
      return n;
    }
    if (typeof input !== 'object' || types.isProxy(input)) {
      return invalid('Expected a JSON scalar, dense array, or plain data record');
    }
    if (ancestors.has(input)) return invalid('JSON values cannot be cyclic');
    ancestors.add(input);
    try {
      const proto: unknown = Object.getPrototypeOf(input);
      if (Array.isArray(input)) {
        if (proto !== Array.prototype) return invalid('Expected a plain JSON array');
        if (input.length > maxNodes - nodes) exceeded('JSON node count exceeded');
        if (Reflect.ownKeys(input).length !== input.length + 1) {
          return invalid('JSON arrays must be dense and contain only indexed entries');
        }
        const result: JsonValue[] = [];
        emit('[');
        for (let index = 0; index < input.length; index += 1) {
          if (index !== 0) emit(',');
          const item = walk(dataProperty(input, String(index)), depth + 1);
          if (clone) result.push(item);
        }
        emit(']');
        return clone ? Object.freeze(result) : null;
      }
      if (proto !== Object.prototype && proto !== null) {
        return invalid('Expected a plain JSON record');
      }
      const ownKeys = Reflect.ownKeys(input);
      debitNodes(ownKeys.length);
      const keys: string[] = [];
      for (const key of ownKeys) {
        if (typeof key !== 'string' || forbiddenKeys.has(key)) {
          return invalid('JSON records cannot contain symbol or reserved keys');
        }
        keys.push(key);
      }
      keys.sort();
      const result: Record<string, JsonValue> = {};
      emit('{');
      let first = true;
      for (const key of keys) {
        if (!first) emit(',');
        first = false;
        encodeString(key);
        emit(':');
        const item = walk(dataProperty(input, key), depth + 1);
        if (clone) Object.defineProperty(result, key, { value: item, enumerable: true });
      }
      emit('}');
      return clone ? Object.freeze(result) : null;
    } finally {
      ancestors.delete(input);
    }
  }
  const result = walk(value, 0);
  return { value: result, canonical: pieces.join(''), bytes, nodes };
}

/** Validate, detach and recursively freeze JSON-compatible data. */
export function cloneJson(value: unknown, options: JsonLimits = {}): JsonValue {
  return processJson(value, options, 'clone').value;
}

/** Encode strict JSON with lexically sorted keys and normalized negative zero. */
export function canonicalJson(value: unknown, options: JsonLimits = {}): string {
  return processJson(value, options, 'canonical').canonical;
}

/** Capture a detached value and its bounded accounting information in one traversal. */
export function inspectJson(value: unknown, options: JsonLimits = {}): JsonInspection {
  return processJson(value, options, 'inspect');
}

/** Compare valid JSON values, independently of insertion order. Invalid input throws. */
export function equalJson(a: unknown, b: unknown, options: JsonLimits = {}): boolean {
  return canonicalJson(a, options) === canonicalJson(b, options);
}

export const jsonEqual = equalJson;

/** Decode RFC 6901 string representation; URI-fragment representation is not accepted. */
export function parseJsonPointer(pointer: string): readonly string[] {
  if (typeof pointer !== 'string') return invalid('Expected a JSON pointer string');
  if (pointer === '') return Object.freeze([]);
  if (pointer.length > JSON_CAPS.maxStringBytes
    || Buffer.byteLength(pointer, 'utf8') > JSON_CAPS.maxStringBytes) {
    return exceeded('JSON pointer byte count exceeded');
  }
  if (!pointer.startsWith('/') || /~(?![01])/.test(pointer)) return invalid('Malformed JSON pointer');
  return Object.freeze(pointer.slice(1).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~')));
}

export type JsonProjection =
  | { readonly found: true; readonly value: JsonValue }
  | { readonly found: false };

const missing: JsonProjection = Object.freeze({ found: false });

/** Resolve an own value without conflating an absent path with a null JSON value. */
export function projectJson(value: JsonValue, pointer: string): JsonProjection {
  let current = value;
  for (const token of parseJsonPointer(pointer)) {
    if (current === null || typeof current !== 'object' || types.isProxy(current)) return missing;
    if (Array.isArray(current) && !/^(0|[1-9][0-9]*)$/.test(token)) return missing;
    const own = Object.getOwnPropertyDescriptor(current, token);
    if (!own?.enumerable || !('value' in own)) return missing;
    current = own.value as JsonValue;
  }
  return { found: true, value: current };
}

export const readPointer = projectJson;
