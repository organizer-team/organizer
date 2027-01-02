import type { z } from 'zod';
import { invalidRequest } from '../errors.js';

/** Parses `input` with `schema` or throws 400 `invalid_request`. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) throw invalidRequest();
  return result.data;
}
