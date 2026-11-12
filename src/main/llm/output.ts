/**
 * Structured-output handling shared by all providers: JSON Schema for the request, strict parsing and
 * zod validation of the reply (SECURITY §4.5 "Output must match a strict JSON schema; anything else
 * is discarded").
 */
import { z, type ZodType } from 'zod';
import { LlmError, type LlmOutputIssue } from './errors';
import type { LlmProviderId, LlmUsage } from '../../shared/contracts/llm';

const MAX_ISSUES = 10;
const MAX_ISSUE_TEXT = 200;

/** JSON Schema for a zod schema; a schema that cannot be represented (transforms...) is a bad request. */
export function toJsonSchema(schema: ZodType<unknown>): Record<string, unknown> {
  try {
    return z.toJSONSchema(schema, { reused: 'ref' });
  } catch {
    throw new LlmError('bad_request', 'The output schema cannot be expressed as JSON Schema');
  }
}

/** Internal zod definition, enough to walk object/array/record/wrapper schemas for path checking. */
interface ZodDefLike {
  type?: string;
  shape?: Record<string, unknown>;
  element?: unknown;
  valueType?: unknown;
  innerType?: unknown;
  in?: unknown;
  options?: readonly unknown[];
  items?: readonly unknown[];
  rest?: unknown;
  left?: unknown;
  right?: unknown;
  getter?: () => unknown;
}

function defOf(schema: unknown): ZodDefLike | null {
  const def = (schema as { _zod?: { def?: unknown } } | null)?._zod?.def;
  return def && typeof def === 'object' ? def : null;
}

/** Concrete (unwrapped) schemas reachable from `schema` without consuming a path segment. */
function expand(schema: unknown, out: unknown[], depth = 0): void {
  const def = defOf(schema);
  if (!def || depth > 20) return;
  switch (def.type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'readonly':
    case 'catch':
    case 'nonoptional':
    case 'success':
      expand(def.innerType, out, depth + 1);
      return;
    case 'pipe':
      expand(def.in, out, depth + 1);
      return;
    case 'lazy':
      if (def.getter) expand(def.getter(), out, depth + 1);
      return;
    case 'union':
      for (const o of def.options ?? []) expand(o, out, depth + 1);
      return;
    case 'intersection':
      expand(def.left, out, depth + 1);
      expand(def.right, out, depth + 1);
      return;
    default:
      out.push(schema);
  }
}

/**
 * The issue path with every segment that is not part of the schema (record keys, unknown keys: text
 * the model chose) replaced by `*`. Array indexes are numbers and kept.
 */
function schemaPath(schema: ZodType<unknown>, path: readonly PropertyKey[]): string {
  let current: unknown[] = [];
  expand(schema, current);
  const parts: string[] = [];
  for (const seg of path) {
    const next: unknown[] = [];
    let known = false;
    for (const s of current) {
      const def = defOf(s)!;
      if (def.type === 'object' && typeof seg === 'string' && def.shape && Object.hasOwn(def.shape, seg)) {
        known = true;
        expand(def.shape[seg], next);
      } else if ((def.type === 'array' || def.type === 'tuple') && typeof seg === 'number') {
        known = true;
        expand(def.type === 'array' ? def.element : (def.items?.[seg] ?? def.rest), next);
      } else if (def.type === 'record' || def.type === 'map') {
        expand(def.valueType, next);
      }
    }
    parts.push(known ? String(seg) : '*');
    current = next;
  }
  return parts.join('.') || '(root)';
}

const num = (v: unknown) => (typeof v === 'number' || typeof v === 'bigint' ? String(v) : '?');
const word = (v: unknown) => (typeof v === 'string' && /^[a-z_]{1,24}$/i.test(v) ? v : 'value');

/**
 * App-written description of an issue. zod's own messages are never used: some quote the input (for
 * example `Unrecognized key: "<key>"`), which is model-chosen text.
 */
function issueMessage(i: z.core.$ZodIssue): string {
  switch (i.code) {
    case 'invalid_type':
      return `expected ${word(i.expected)}`;
    case 'too_small':
      return `${word(i.origin)} is too small (minimum ${num(i.minimum)})`;
    case 'too_big':
      return `${word(i.origin)} is too big (maximum ${num(i.maximum)})`;
    case 'invalid_format':
      return `invalid ${word(i.format)} format`;
    case 'not_multiple_of':
      return `must be a multiple of ${num(i.divisor)}`;
    case 'unrecognized_keys':
      return `has ${i.keys.length} key(s) the schema does not allow; remove every key that is not in the schema`;
    case 'invalid_union':
      return 'does not match any allowed shape';
    case 'invalid_key':
      return 'has an invalid key';
    case 'invalid_element':
      return 'has an invalid element';
    case 'invalid_value':
      return 'is not one of the allowed values';
    default:
      return 'failed a validation rule';
  }
}

/**
 * Issues for a failed parse, containing only app-written text: schema paths (model-chosen segments
 * replaced by `*`) and fixed messages. They go back to the model in the repair retry (B1-B02).
 */
export function issuesOf(error: z.ZodError, schema: ZodType<unknown>): LlmOutputIssue[] {
  return error.issues.slice(0, MAX_ISSUES).map((i) => ({
    path: schemaPath(schema, i.path).slice(0, MAX_ISSUE_TEXT),
    message: issueMessage(i).slice(0, MAX_ISSUE_TEXT),
  }));
}

interface ParseContext {
  provider: LlmProviderId;
  model: string;
  usage: LlmUsage;
}

/**
 * Parses the model's text as exactly one JSON value and validates it. A single surrounding Markdown
 * code fence is tolerated (local models add one); anything else around the JSON is rejected.
 */
export function parseStructuredOutput<T>(text: string, schema: ZodType<T>, ctx: ParseContext): T {
  let body = text.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i.exec(body);
  if (fenced) body = fenced[1]!.trim();
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new LlmError('invalid_output', 'The model did not return valid JSON', {
      ...ctx,
      issues: [{ path: '(root)', message: 'Output is not a single valid JSON value' }],
    });
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new LlmError('invalid_output', 'The model output did not match the expected schema', {
      ...ctx,
      issues: issuesOf(parsed.error, schema),
    });
  }
  return parsed.data;
}

/** Text the gateway appends for the one repair retry. Contains only schema paths and app-written messages. */
export function repairNote(issues: readonly LlmOutputIssue[]): string {
  const lines = issues.map((i) => `- ${i.path}: ${i.message}`);
  return [
    'Your previous reply was rejected because it did not match the required JSON schema:',
    ...lines,
    'Reply again with only one JSON object that matches the schema exactly.',
  ].join('\n');
}
