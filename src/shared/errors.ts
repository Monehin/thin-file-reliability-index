import type { ErrorRequestHandler } from 'express';

export class AppError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export function invalidResponse() {
  return new AppError(502, 'INVALID_BANKING_RESPONSE', 'Invalid data from the banking provider.');
}

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof URIError && 'status' in error && error.status === 400) {
    res.status(400).json({ error: { code: 'INVALID_PATH', message: 'Invalid URL path encoding.' } });
    return;
  }
  const { status, code, message } = error instanceof AppError
    ? error
    : new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred.');
  res.status(status).json({ error: { code, message } });
};
