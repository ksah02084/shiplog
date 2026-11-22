import { AppError } from '@shiplog/core';
import { z } from 'zod';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export const NODE_ENVS = ['development', 'test', 'production'] as const;

export type Env = Record<string, string | undefined>;

export type DeepReadonly<T> = T extends readonly (infer U)[]
  ? readonly DeepReadonly<U>[]
  : T extends Date
    ? T
    : T extends object
      ? { readonly [K in keyof T]: DeepReadonly<T[K]> }
      : T;

/** Required string var: missing (or empty) reports `is required`. */
export function requiredString() {
  return z.string({ error: 'is required' }).min(1, 'is required');
}

/** Integer var coerced from a string and range-checked. Unset yields `fallback`. */
export function intVar(fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  return z
    .string()
    .regex(/^-?\d+$/, 'must be an integer')
    .transform(Number)
    .pipe(z.number().min(min, `must be at least ${min}`).max(max, `must be at most ${max}`))
    .default(fallback);
}

/** Boolean var accepting only the literal strings `true` and `false`. */
export function boolVar(fallback: boolean) {
  return z
    .enum(['true', 'false'], { error: 'must be "true" or "false"' })
    .transform((value) => value === 'true')
    .default(fallback);
}

/** URL var restricted to the given protocols (without the colon), e.g. /^https?$/. */
export function urlVar(protocol: RegExp, label: string) {
  return z.url({ protocol, error: `must be a valid ${label} URL` });
}

/** `.env.example` writes unset optional vars as `NAME=`, so an empty string means unset. */
function dropEmpty(env: Env): Env {
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
}

function deepFreeze<T>(value: T): DeepReadonly<T> {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value as DeepReadonly<T>;
}

/** Validates `env` against `schema`, reporting every issue at once. Returns a deep-frozen result. */
export function parseConfig<S extends z.ZodType>(schema: S, env: Env): DeepReadonly<z.output<S>> {
  const result = schema.safeParse(dropEmpty(env));
  if (!result.success) {
    // Only names and rules are listed, never the offending values (they may be secrets).
    const issues = result.error.issues.map((issue) => ({
      name: issue.path.join('.'),
      message: issue.message,
    }));
    const lines = issues.map((issue) => `${issue.name}: ${issue.message}`);
    throw new AppError('CONFIG_INVALID', `invalid configuration\n${lines.join('\n')}`, {
      details: { issues },
    });
  }
  return deepFreeze(result.data);
}

export const sharedEnvShape = {
  NODE_ENV: z.enum(NODE_ENVS).default('development'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  DATABASE_URL: requiredString().pipe(urlVar(/^postgres(ql)?$/, 'postgres')),
};
