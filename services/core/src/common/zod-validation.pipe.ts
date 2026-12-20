/**
 * Zod validation pipe. Zod rather than class-validator so the same schema can
 * be shared with the web client, giving one definition of a request shape
 * across the stack.
 */
import { ArgumentMetadata, Injectable, PipeTransform } from '@nestjs/common';
import { ZodError, ZodSchema } from 'zod';
import { ProblemException, Violation } from './problem';

@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: ZodSchema) {}

  transform(value: unknown, _metadata: ArgumentMetadata): unknown {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        const violations: Violation[] = err.errors.map((e) => ({
          field: e.path.join('.') || '(root)',
          message: e.message,
        }));
        throw ProblemException.validation('Request body failed validation', violations);
      }
      throw err;
    }
  }
}
