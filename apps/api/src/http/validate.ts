/**
 * Small validation helpers for request bodies and queries. Everything a client sends is untrusted:
 * routes read each field through `Fields`, which checks type and size and throws `InvalidRequest`
 * with a message a person can act on.
 */

import { isDid } from '@dogpark/shared';
import type { Context } from 'hono';
import { ApiError, invalid } from '../errors.ts';
import { readTextCapped } from './streams.ts';

/** The most JSON a route reads. Media uploads have their own limits and their own routes. */
export const JSON_BODY_MAX_BYTES = 256 * 1024;

interface StringOptions {
  max: number;
  /** Default 1 for required strings, 0 for optional ones. */
  min?: number;
  /** Trim surrounding whitespace first. Default true. */
  trim?: boolean;
}

export class Fields {
  constructor(
    readonly data: Record<string, unknown>,
    /** Query values arrive as strings; numbers and booleans are parsed from them. */
    private readonly fromQuery = false,
  ) {}

  has(name: string): boolean {
    return this.data[name] !== undefined;
  }

  isNull(name: string): boolean {
    return this.data[name] === null;
  }

  raw(name: string): unknown {
    return this.data[name];
  }

  string(name: string, options: StringOptions): string {
    const value = this.optString(name, { ...options, min: options.min ?? 1 });
    if (value === undefined) throw invalid(`${name} is required.`);
    return value;
  }

  optString(name: string, options: StringOptions): string | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'string') throw invalid(`${name} must be text.`);
    const value = options.trim === false ? raw : raw.trim();
    const min = options.min ?? 0;
    if (value.length < min) throw invalid(min <= 1 ? `${name} cannot be empty.` : `${name} must be at least ${min} characters.`);
    if (value.length > options.max) throw invalid(`${name} must be at most ${options.max} characters.`);
    return value;
  }

  bool(name: string): boolean {
    const value = this.optBool(name);
    if (value === undefined) throw invalid(`${name} is required.`);
    return value;
  }

  optBool(name: string): boolean | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw === 'boolean') return raw;
    if (this.fromQuery && (raw === 'true' || raw === '1')) return true;
    if (this.fromQuery && (raw === 'false' || raw === '0')) return false;
    throw invalid(`${name} must be true or false.`);
  }

  int(name: string, range: { min: number; max: number }): number {
    const value = this.optInt(name, range);
    if (value === undefined) throw invalid(`${name} is required.`);
    return value;
  }

  optInt(name: string, range: { min: number; max: number }): number | undefined {
    let raw = this.data[name];
    if (raw === undefined || raw === null || raw === '') return undefined;
    if (this.fromQuery && typeof raw === 'string' && /^-?\d+$/.test(raw)) raw = Number(raw);
    if (typeof raw !== 'number' || !Number.isInteger(raw)) throw invalid(`${name} must be a whole number.`);
    if (raw < range.min || raw > range.max) throw invalid(`${name} must be between ${range.min} and ${range.max}.`);
    return raw;
  }

  oneOf<T extends string>(name: string, values: readonly T[]): T {
    const value = this.optOneOf(name, values);
    if (value === undefined) throw invalid(`${name} is required.`);
    return value;
  }

  optOneOf<T extends string>(name: string, values: readonly T[]): T | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'string' || !(values as readonly string[]).includes(raw)) {
      throw invalid(`${name} must be one of: ${values.join(', ')}.`);
    }
    return raw as T;
  }

  did(name: string): string {
    const value = this.optDid(name);
    if (value === undefined) throw invalid(`${name} is required.`);
    return value;
  }

  optDid(name: string): string | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (!isDid(raw)) throw invalid(`${name} must be a DID.`);
    return raw;
  }

  stringArray(name: string, limits: { maxItems: number; maxLength: number }): string[] {
    return this.optStringArray(name, limits) ?? [];
  }

  optStringArray(name: string, limits: { maxItems: number; maxLength: number }): string[] | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (!Array.isArray(raw)) throw invalid(`${name} must be a list.`);
    if (raw.length > limits.maxItems) throw invalid(`${name} holds at most ${limits.maxItems} items.`);
    for (const item of raw) {
      if (typeof item !== 'string' || item.length === 0 || item.length > limits.maxLength) {
        throw invalid(`Each item of ${name} must be text of at most ${limits.maxLength} characters.`);
      }
    }
    return [...new Set(raw as string[])];
  }

  object(name: string): Record<string, unknown> | undefined {
    const raw = this.data[name];
    if (raw === undefined || raw === null) return undefined;
    if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid(`${name} must be an object.`);
    return raw as Record<string, unknown>;
  }
}

/** Reads a JSON object body. An empty body reads as `{}`. */
export async function readJson(c: Context): Promise<Fields> {
  let text: string | null;
  try {
    text = await readTextCapped(c.req.raw, JSON_BODY_MAX_BYTES);
  } catch (cause) {
    throw new ApiError('InvalidRequest', 'The request body could not be read.', { cause });
  }
  if (text === null) throw new ApiError('PayloadTooLarge', 'That request is too large.');
  if (text.trim() === '') return new Fields({});
  const type = c.req.header('content-type') ?? '';
  if (!type.toLowerCase().includes('application/json')) throw invalid('Send the request body as JSON.');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw invalid('The request body is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid('The request body must be a JSON object.');
  return new Fields(parsed as Record<string, unknown>);
}

export function readQuery(c: Context): Fields {
  return new Fields(c.req.query(), true);
}
