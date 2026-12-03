import {
  Controller,
  INestApplication,
  Module,
  Post,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import {
  AnyFilesInterceptor,
  FileFieldsInterceptor,
  FilesInterceptor,
} from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { CloudinaryModule } from '../../cloudinary/cloudinary.module';
import { CloudinaryService } from '../../cloudinary/cloudinary.service';
import { FILE_TOO_LARGE_CODE, MAX_FILE_SIZE } from './upload-limits';
import { UploadLimitsModule } from './upload-limits.module';

const stored: string[] = [];

/**
 * Lives in its own module that does NOT import UploadLimitsModule, like the
 * real feature modules, to prove the global multer options reach them.
 */
@Controller('probe')
class ProbeUploadController {
  @Post('many')
  @UseInterceptors(FilesInterceptor('files', 100))
  many(@UploadedFiles() files: Express.Multer.File[]) {
    files.forEach((f) => stored.push(f.originalname));
    return { count: files.length };
  }

  @Post('fields')
  @UseInterceptors(
    FileFieldsInterceptor([
      { name: 'images', maxCount: 10 },
      { name: 'documents', maxCount: 10 },
    ]),
  )
  fields(
    @UploadedFiles()
    files: {
      images?: Express.Multer.File[];
      documents?: Express.Multer.File[];
    },
  ) {
    [...(files.images ?? []), ...(files.documents ?? [])].forEach((f) =>
      stored.push(f.originalname),
    );
    return { status: true };
  }

  @Post('any')
  @UseInterceptors(AnyFilesInterceptor())
  any(@UploadedFiles() files: Express.Multer.File[]) {
    files.forEach((f) => stored.push(f.originalname));
    return { count: files.length };
  }
}

@Module({ controllers: [ProbeUploadController] })
class ProbeUploadModule {}

const bytes = (n: number) => Buffer.alloc(n, 0x61);

describe('global 2 MB per-file upload limit (HTTP)', () => {
  let app: INestApplication;
  const cloudinary = {
    uploadFile: jest.fn(async (file: Express.Multer.File) => {
      stored.push(file.originalname);
      return `https://example.test/${file.originalname}`;
    }),
    uploadBuffer: jest.fn(),
    deleteBySecureUrl: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [UploadLimitsModule, CloudinaryModule, ProbeUploadModule],
    })
      .overrideProvider(CloudinaryService)
      .useValue(cloudinary)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    stored.length = 0;
    cloudinary.uploadFile.mockClear();
  });

  describe('POST /upload/cloudinary', () => {
    it('accepts a small file', async () => {
      const res = await request(app.getHttpServer())
        .post('/upload/cloudinary')
        .attach('file', bytes(10 * 1024), 'small.pdf');
      expect(res.status).toBe(201);
      expect(res.body.url).toBe('https://example.test/small.pdf');
    });

    it('accepts a file of exactly 2 MB', async () => {
      const res = await request(app.getHttpServer())
        .post('/upload/cloudinary')
        .attach('file', bytes(MAX_FILE_SIZE), 'exact.pdf');
      expect(res.status).toBe(201);
      expect(cloudinary.uploadFile).toHaveBeenCalledTimes(1);
    });

    it('rejects 2 MB + 1 byte with a readable 413 and stores nothing', async () => {
      const res = await request(app.getHttpServer())
        .post('/upload/cloudinary')
        .attach('file', bytes(MAX_FILE_SIZE + 1), 'too-big.pdf');
      expect(res.status).toBe(413);
      expect(res.body).toMatchObject({
        statusCode: 413,
        code: FILE_TOO_LARGE_CODE,
        fileName: 'too-big.pdf',
        maxFileSize: MAX_FILE_SIZE,
      });
      expect(res.body.message).toBe(
        'File size exceeds the 2 MB limit. "too-big.pdf" is larger than 2 MB. Please choose a smaller file or compress it before uploading.',
      );
      expect(cloudinary.uploadFile).not.toHaveBeenCalled();
    });

    it('handles a much larger body safely', async () => {
      const res = await request(app.getHttpServer())
        .post('/upload/cloudinary')
        .attach('file', bytes(12 * 1024 * 1024), 'huge-scan.pdf');
      expect(res.status).toBe(413);
      expect(res.body.fileName).toBe('huge-scan.pdf');
      expect(cloudinary.uploadFile).not.toHaveBeenCalled();
    });
  });

  describe('multiple files are validated one by one', () => {
    it('accepts several files that are each under 2 MB (total over 2 MB)', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe/many')
        .attach('files', bytes(1.5 * 1024 * 1024), 'a.pdf')
        .attach('files', bytes(1.5 * 1024 * 1024), 'b.pdf')
        .attach('files', bytes(1.5 * 1024 * 1024), 'c.pdf');
      expect(res.status).toBe(201);
      expect(res.body.count).toBe(3);
    });

    it('rejects the request and names the oversized file when one is too big', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe/many')
        .attach('files', bytes(1000), 'ok-1.pdf')
        .attach('files', bytes(MAX_FILE_SIZE + 500), 'second-too-big.pdf')
        .attach('files', bytes(1000), 'ok-3.pdf');
      expect(res.status).toBe(413);
      expect(res.body.fileName).toBe('second-too-big.pdf');
      // Handler never ran, so no part of the batch was stored.
      expect(stored).toEqual([]);
    });

    it('applies to FileFieldsInterceptor routes', async () => {
      const res = await request(app.getHttpServer())
        .post('/probe/fields')
        .attach('images', bytes(1000), 'photo.jpg')
        .attach('documents', bytes(3 * 1024 * 1024), 'manual.docx');
      expect(res.status).toBe(413);
      expect(res.body.fileName).toBe('manual.docx');
      expect(stored).toEqual([]);
    });

    it('applies to AnyFilesInterceptor routes', async () => {
      const ok = await request(app.getHttpServer())
        .post('/probe/any')
        .attach('files-0', bytes(MAX_FILE_SIZE), 'member-cert.pdf');
      expect(ok.status).toBe(201);

      stored.length = 0;
      const tooBig = await request(app.getHttpServer())
        .post('/probe/any')
        .attach('files-0', bytes(MAX_FILE_SIZE + 1), 'member-cert.xlsx');
      expect(tooBig.status).toBe(413);
      expect(tooBig.body.fileName).toBe('member-cert.xlsx');
      expect(stored).toEqual([]);
    });
  });
});
