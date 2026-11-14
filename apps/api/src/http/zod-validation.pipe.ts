import type { PipeTransform } from '@nestjs/common';
import { parseOrThrow } from '@sme/kernel';
import type { ZodType, z } from 'zod';

/**
 * Validates a request part against a shared Zod schema (from @sme/contracts).
 * Usage: `@Body(new ZodValidationPipe(CreateCustomer)) body: CreateCustomer`.
 * Failures become the standard 400 `validation_failed` envelope with per-field details.
 */
export class ZodValidationPipe<S extends ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    return parseOrThrow(this.schema, value);
  }
}
