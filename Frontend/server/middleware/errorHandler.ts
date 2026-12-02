// server/middleware/errorHandler.ts
import { Request, Response, NextFunction } from 'express';
import { sendError } from '../utils/responseEnvelope';
import { ERROR_CODES } from '../config/constants';

export class AppError extends Error {
  constructor(
    public code: string,
    public message: string,
    public statusCode: number = 400,
    public details?: any
  ) {
    super(message);
    Object.setPrototypeOf(this, AppError.prototype);
  }
}

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
): void {
  if (res.headersSent) {
    return next(err);
  }

  if (err instanceof AppError) {
    // Expected 4xx client errors (e.g., QR_INVALID, QR_NOT_FOUND, VALIDATION_ERROR)
    // should not log unhandled crash stacks.
    if (err.statusCode >= 500) {
      console.error('💥 Application Error (5xx):', {
        path: req.path,
        method: req.method,
        code: err.code,
        message: err.message,
        stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
      });
    }
    sendError(res, err.code, err.message, err.statusCode, err.details);
    return;
  }

  console.error('💥 Unhandled Application Error:', {
    path: req.path,
    method: req.method,
    message: err.message,
    stack: process.env.NODE_ENV === 'development' ? err.stack : undefined
  });

  sendError(
    res,
    ERROR_CODES.INTERNAL_ERROR,
    'An unexpected internal server error occurred.',
    500,
    process.env.NODE_ENV === 'development' ? err.message : undefined
  );
}
