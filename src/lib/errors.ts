/** Typed application errors that map cleanly to HTTP responses. */

export class AppError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 400, message = "Request failed") {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.status = status;
  }
}

export type ApiErrorBody = {
  error: { code: string; message: string; requestId?: string };
};

/**
 * Serializable error for clients. Deliberately drops stack traces, DB detail,
 * and any upstream payload that could contain credentials.
 */
export function toPublicError(err: unknown, requestId?: string): { status: number; body: ApiErrorBody } {
  if (err instanceof AppError) {
    return {
      status: err.status,
      body: { error: { code: err.code, message: err.message, requestId } },
    };
  }
  return {
    status: 500,
    body: {
      error: {
        code: "internal_error",
        message: "Something went wrong. Please try again.",
        requestId,
      },
    },
  };
}
