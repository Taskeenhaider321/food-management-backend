import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from '../../cloudinary/cloudinary.service';
import {
  FILE_TOO_LARGE_CODE,
  FileTooLargeException,
  MAX_FILE_SIZE,
  assertUploadedFilesWithinLimit,
  buildFileTooLargeMessage,
  formatFileSize,
} from './upload-limits';

function fakeFile(name: string, size: number): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype: 'application/pdf',
    size,
    buffer: Buffer.alloc(size),
  } as Express.Multer.File;
}

describe('upload limits', () => {
  it('is 2 MB per file', () => {
    expect(MAX_FILE_SIZE).toBe(2 * 1024 * 1024);
  });

  describe('formatFileSize', () => {
    it.each([
      [0, '0 B'],
      [512, '512 B'],
      [200 * 1024, '200 KB'],
      [MAX_FILE_SIZE, '2 MB'],
      [4.5 * 1024 * 1024, '4.5 MB'],
    ])('formats %d bytes as %s', (bytes, expected) => {
      expect(formatFileSize(bytes)).toBe(expected);
    });

    it('never shows a just-over-limit file as "2 MB"', () => {
      expect(formatFileSize(MAX_FILE_SIZE + 1)).toBe('2.01 MB');
    });
  });

  describe('buildFileTooLargeMessage', () => {
    it('names the file, its size, the limit and the next step', () => {
      const message = buildFileTooLargeMessage('audit.pdf', 4.5 * 1024 * 1024);
      expect(message).toBe(
        'File size exceeds the 2 MB limit. "audit.pdf" is 4.5 MB. Please choose a smaller file or compress it before uploading.',
      );
    });

    it('does not invent a size when the exact size is unknown', () => {
      expect(buildFileTooLargeMessage('photo.jpg', null)).toContain(
        '"photo.jpg" is larger than 2 MB.',
      );
    });
  });

  describe('assertUploadedFilesWithinLimit', () => {
    it('accepts files up to and including 2 MB', () => {
      expect(() =>
        assertUploadedFilesWithinLimit([
          fakeFile('small.pdf', 1024),
          fakeFile('exact.pdf', MAX_FILE_SIZE),
        ]),
      ).not.toThrow();
    });

    it('accepts empty input', () => {
      expect(() => assertUploadedFilesWithinLimit(undefined)).not.toThrow();
      expect(() => assertUploadedFilesWithinLimit([])).not.toThrow();
    });

    it('rejects a file over 2 MB with a 413 naming the file', () => {
      let caught: unknown;
      try {
        assertUploadedFilesWithinLimit(fakeFile('big.pdf', MAX_FILE_SIZE + 1));
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(FileTooLargeException);
      const ex = caught as FileTooLargeException;
      expect(ex.getStatus()).toBe(413);
      expect(ex.getResponse()).toMatchObject({
        code: FILE_TOO_LARGE_CODE,
        fileName: 'big.pdf',
        fileSize: MAX_FILE_SIZE + 1,
        maxFileSize: MAX_FILE_SIZE,
      });
    });

    it('checks every file in FileFieldsInterceptor maps', () => {
      expect(() =>
        assertUploadedFilesWithinLimit({
          mwrImages: [fakeFile('ok.jpg', 1000)],
          mwrDocuments: [
            fakeFile('ok.pdf', 1000),
            fakeFile('huge.pdf', 3 * 1024 * 1024),
          ],
        }),
      ).toThrow(/"huge\.pdf" is 3 MB/);
    });

    it('uses the real buffer length rather than the declared size', () => {
      const file = fakeFile('lying.pdf', MAX_FILE_SIZE + 10);
      file.size = 10; // a declared size must not be trusted
      expect(() => assertUploadedFilesWithinLimit(file)).toThrow(
        FileTooLargeException,
      );
    });
  });
});

describe('CloudinaryService.uploadFile size backstop', () => {
  afterEach(() => jest.restoreAllMocks());

  it('rejects an oversized file before contacting Cloudinary', async () => {
    const uploadStream = jest.spyOn(cloudinary.uploader, 'upload_stream');
    const service = new CloudinaryService();

    await expect(
      service.uploadFile(fakeFile('cert.pdf', MAX_FILE_SIZE + 1)),
    ).rejects.toBeInstanceOf(FileTooLargeException);
    expect(uploadStream).not.toHaveBeenCalled();
  });

  it('uploads a file within the limit', async () => {
    const uploadStream = jest
      .spyOn(cloudinary.uploader, 'upload_stream')
      .mockImplementation(((
        _options: unknown,
        callback: (error: unknown, result: { secure_url: string }) => void,
      ) => ({
        end: () => callback(null, { secure_url: 'https://example.test/f.pdf' }),
      })) as never);
    const service = new CloudinaryService();

    await expect(
      service.uploadFile(fakeFile('cert.pdf', MAX_FILE_SIZE)),
    ).resolves.toBe('https://example.test/f.pdf');
    expect(uploadStream).toHaveBeenCalledTimes(1);
  });
});
