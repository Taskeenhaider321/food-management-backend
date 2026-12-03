import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  FileTooLargeException,
  UPLOAD_CURRENT_FILE_NAME,
} from './upload-limits';

/** Message Nest's multer integration uses for multer's LIMIT_FILE_SIZE. */
const MULTER_FILE_TOO_LARGE = 'File too large';

/**
 * Turns multer's bare "File too large" 413 into a response that names the
 * offending file, the limit and what to do next. Other 413s pass through
 * unchanged.
 */
@Catch(PayloadTooLargeException)
export class UploadLimitExceptionFilter implements ExceptionFilter {
  catch(exception: PayloadTooLargeException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & Record<string, unknown>>();

    let resolved: PayloadTooLargeException = exception;
    if (
      !(exception instanceof FileTooLargeException) &&
      exception.message === MULTER_FILE_TOO_LARGE
    ) {
      const fileName = request?.[UPLOAD_CURRENT_FILE_NAME];
      // The stream is cut off at the limit, so the exact size is unknown;
      // the message says "larger than 2 MB" instead of guessing.
      resolved = new FileTooLargeException(
        typeof fileName === 'string' ? fileName : null,
        null,
      );
    }

    const status = resolved.getStatus();
    const body = resolved.getResponse();
    response
      .status(status)
      .json(
        typeof body === 'string' ? { statusCode: status, message: body } : body,
      );
  }
}
