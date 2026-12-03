import { Global, Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { MulterModule } from '@nestjs/platform-express';
import type { MulterOptions } from '@nestjs/platform-express/multer/interfaces/multer-options.interface';
import multer, { type StorageEngine } from 'multer';
import { UploadLimitExceptionFilter } from './upload-limit-exception.filter';
import {
  MAX_FILE_SIZE,
  MAX_FILES_PER_REQUEST,
  UPLOAD_CURRENT_FILE_NAME,
} from './upload-limits';

const memoryStorage = multer.memoryStorage();

/**
 * Multer's default memory storage, plus a note on the request naming the
 * first file that hit the size limit, so the 413 response can name it.
 * (Busboy parses ahead, so "the last file seen" is not reliable; the
 * file's own `limit` event is.)
 */
const limitAwareMemoryStorage: StorageEngine = {
  _handleFile(req, file, callback) {
    file.stream.once('limit', () => {
      const bag = req as unknown as Record<string, unknown>;
      if (!bag[UPLOAD_CURRENT_FILE_NAME]) {
        bag[UPLOAD_CURRENT_FILE_NAME] = file.originalname;
      }
    });
    memoryStorage._handleFile(req, file, callback);
  },
  _removeFile(req, file, callback) {
    memoryStorage._removeFile(req, file, callback);
  },
};

/**
 * Multer options shared by every FileInterceptor / FilesInterceptor /
 * FileFieldsInterceptor / AnyFilesInterceptor in the app.
 *
 * - The size limit is enforced per file while the upload streams in: busboy
 *   stops buffering at the limit and multer rejects the whole request before
 *   the route handler runs, so nothing is stored and memory per file stays
 *   bounded. The rest of the request body is drained, not kept.
 * - Busboy fires `limit` when a file *reaches* `fileSize`, so the cap is one
 *   byte above MAX_FILE_SIZE: a file of exactly 2 MB is accepted.
 */
export const uploadMulterOptions: MulterOptions = {
  storage: limitAwareMemoryStorage,
  limits: {
    fileSize: MAX_FILE_SIZE + 1,
    files: MAX_FILES_PER_REQUEST,
  },
};

/**
 * Global so the options reach the interceptor mixins of every module.
 * Nest's file interceptors read MULTER_MODULE_OPTIONS from the injector,
 * and route-level options are merged on top of these.
 */
@Global()
@Module({
  imports: [MulterModule.register(uploadMulterOptions)],
  providers: [{ provide: APP_FILTER, useClass: UploadLimitExceptionFilter }],
  exports: [MulterModule],
})
export class UploadLimitsModule {}
