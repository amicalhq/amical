import { z } from 'zod';

export const ApiLocalizedErrorMessageSchema = z
  .object({
    locale: z.string(),
    message: z.string(),
  })
  .strip();

export type ApiLocalizedErrorMessage = z.output<typeof ApiLocalizedErrorMessageSchema>;

/** Shared error envelope for every HTTP API namespace. */
export const ApiErrorDetailsSchema = z
  .object({
    /** Treat a code that the client does not know as INTERNAL_SERVER_ERROR. */
    code: z.string(),
    /** English, for developers. */
    message: z.string(),
    /**
     * For the user, in the language of Accept-Language, or in English. The app shows it when `locale` is
     * the language of the app, also for a code that it does not know. Else it shows its own text.
     */
    localizedMessage: ApiLocalizedErrorMessageSchema.optional(),
    traceId: z.string().optional(),
    requestId: z.string().optional(),
  })
  .strip();

export type ApiErrorDetails = z.output<typeof ApiErrorDetailsSchema>;

export const ApiErrorResponseSchema = z
  .object({
    error: ApiErrorDetailsSchema,
  })
  .strip();

export type ApiErrorResponse = z.output<typeof ApiErrorResponseSchema>;
