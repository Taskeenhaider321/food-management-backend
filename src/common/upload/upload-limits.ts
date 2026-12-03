import { PayloadTooLargeException } from '@nestjs/common';

/**
 * Single source of truth for the per-file upload limit.
 *
 * The limit applies to every individual file (PDF, Word, Excel, images,
 * certificates, attachments, ...), not to the request as a whole. The
 * frontend mirrors this value in `src/lib/upload/file-size-limit.ts`.
 */
export const MAX_FILE_SIZE_MB = 2;
export const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024; // 2 MB
export const MAX_FILE_SIZE_LABEL = `${MAX_FILE_SIZE_MB} MB`;

/**
 * Upper bound on file parts in one multipart request. Matches the largest
 * `maxCount` already used by the API (conduct audits / corrective actions).
 */
export const MAX_FILES_PER_REQUEST = 100;

/** Machine-readable code returned with 413 responses for oversized files. */
export const FILE_TOO_LARGE_CODE = 'FILE_TOO_LARGE';

/** Key under which the multer file filter records the file being received. */
export const UPLOAD_CURRENT_FILE_NAME = '__uploadCurrentFileName';

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  let shown = Math.round(mb * 10) / 10;
  // Never round a just-over-limit size down to "2 MB" (show "2.01 MB").
  if (bytes > MAX_FILE_SIZE && shown <= MAX_FILE_SIZE_MB) {
    shown = Math.ceil(mb * 100) / 100;
  }
  return `${shown} MB`;
}

export function buildFileTooLargeMessage(
  fileName?: string | null,
  actualSize?: number | null,
): string {
  const name = fileName?.trim() ? `"${fileName.trim()}"` : 'The uploaded file';
  const sizePart =
    typeof actualSize === 'number' && actualSize > 0
      ? ` ${name} is ${formatFileSize(actualSize)}.`
      : ` ${name} is larger than ${MAX_FILE_SIZE_LABEL}.`;
  return (
    `File size exceeds the ${MAX_FILE_SIZE_LABEL} limit.${sizePart}` +
    ' Please choose a smaller file or compress it before uploading.'
  );
}

export type FileTooLargeResponse = {
  statusCode: 413;
  error: 'Payload Too Large';
  code: typeof FILE_TOO_LARGE_CODE;
  message: string;
  fileName: string | null;
  fileSize: number | null;
  maxFileSize: number;
};

/** 413 with a user-facing message naming the file and the limit. */
export class FileTooLargeException extends PayloadTooLargeException {
  constructor(fileName?: string | null, actualSize?: number | null) {
    const body: FileTooLargeResponse = {
      statusCode: 413,
      error: 'Payload Too Large',
      code: FILE_TOO_LARGE_CODE,
      message: buildFileTooLargeMessage(fileName, actualSize),
      fileName: fileName?.trim() || null,
      fileSize: typeof actualSize === 'number' ? actualSize : null,
      maxFileSize: MAX_FILE_SIZE,
    };
    super(body);
  }
}

type UploadedFileLike = Pick<Express.Multer.File, 'originalname' | 'size'> & {
  buffer?: Buffer;
};

/**
 * Real size of a received file. Multer computes `size` from the bytes it
 * actually read; the buffer length is checked too. Client-declared sizes
 * (headers, form fields) are never used.
 */
export function actualUploadedFileSize(file: UploadedFileLike): number {
  const fromMulter = typeof file.size === 'number' ? file.size : 0;
  const fromBuffer = file.buffer ? file.buffer.length : 0;
  return Math.max(fromMulter, fromBuffer);
}

function collectFiles(input: unknown, out: UploadedFileLike[]) {
  if (!input) return;
  if (Array.isArray(input)) {
    input.forEach((item) => collectFiles(item, out));
    return;
  }
  if (typeof input !== 'object') return;
  const candidate = input as Partial<UploadedFileLike>;
  if (
    typeof candidate.originalname === 'string' ||
    Buffer.isBuffer(candidate.buffer)
  ) {
    out.push(candidate as UploadedFileLike);
    return;
  }
  // FileFieldsInterceptor shape: { fieldName: File[] }
  Object.values(input as Record<string, unknown>).forEach((value) =>
    collectFiles(value, out),
  );
}

/**
 * Backstop check for code that stores user files. Accepts a single file, an
 * array, or the `{ field: File[] }` map from FileFieldsInterceptor, and checks
 * every file before anything is stored, so a rejection never leaves part of
 * the batch uploaded.
 */
export function assertUploadedFilesWithinLimit(input: unknown): void {
  const files: UploadedFileLike[] = [];
  collectFiles(input, files);
  for (const file of files) {
    const size = actualUploadedFileSize(file);
    if (size > MAX_FILE_SIZE) {
      throw new FileTooLargeException(file.originalname, size);
    }
  }
}
