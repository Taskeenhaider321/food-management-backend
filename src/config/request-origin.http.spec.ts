import { Controller, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { buildFrontendUrl, requestOriginMiddleware } from './frontend-url';

@Controller('probe')
class ProbeController {
  @Post()
  async link() {
    // Simulate async work (DB calls) before the email link is built.
    await new Promise((r) => setTimeout(r, 5));
    try {
      return { link: buildFrontendUrl('signin', { username: 'ada' }) };
    } catch (e: any) {
      return { error: e.message };
    }
  }
}

describe('request Origin reaches email link building through Nest (HTTP)', () => {
  let app: INestApplication;
  const saved = { ...process.env };

  beforeAll(async () => {
    delete process.env.FRONTEND_URL;
    process.env.NODE_ENV = 'production';
    const mod = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = mod.createNestApplication();
    app.use(requestOriginMiddleware);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    process.env = saved;
  });

  it('uses the Origin of the staging frontend', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe')
      .set('Origin', 'https://staging.fsq360.test');
    expect(res.body).toEqual({
      link: 'https://staging.fsq360.test/signin?username=ada',
    });
  });

  it('keeps concurrent requests separate', async () => {
    const [a, b] = await Promise.all([
      request(app.getHttpServer())
        .post('/probe')
        .set('Origin', 'https://a.test'),
      request(app.getHttpServer())
        .post('/probe')
        .set('Origin', 'https://b.test'),
    ]);
    expect(a.body.link).toBe('https://a.test/signin?username=ada');
    expect(b.body.link).toBe('https://b.test/signin?username=ada');
  });

  it('refuses a localhost origin on a deployed server', async () => {
    const res = await request(app.getHttpServer())
      .post('/probe')
      .set('Origin', 'http://localhost:3000');
    expect(res.body.error).toMatch(/local address/);
  });
});
