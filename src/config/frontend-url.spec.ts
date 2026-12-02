import {
  buildFrontendUrl,
  FrontendUrlConfigError,
  LOCAL_DEV_FRONTEND_URL,
  resolveFrontendBaseUrl,
} from './frontend-url';

describe('resolveFrontendBaseUrl', () => {
  it.each(['production', 'staging'])(
    'uses the configured URL in %s',
    (NODE_ENV) => {
      expect(
        resolveFrontendBaseUrl({
          NODE_ENV,
          FRONTEND_URL: 'https://app.fsq360.test',
        }),
      ).toBe('https://app.fsq360.test');
    },
  );

  it('normalizes whitespace and trailing slashes', () => {
    expect(
      resolveFrontendBaseUrl({
        NODE_ENV: 'production',
        FRONTEND_URL: '  https://app.fsq360.test///  ',
      }),
    ).toBe('https://app.fsq360.test');
  });

  it('keeps a sub-path deployment and strips its trailing slash', () => {
    expect(
      resolveFrontendBaseUrl({
        NODE_ENV: 'production',
        FRONTEND_URL: 'https://fsq360.test/portal/',
      }),
    ).toBe('https://fsq360.test/portal');
  });

  it.each(['production', 'staging', '', undefined])(
    'throws (never falls back to localhost) when FRONTEND_URL is missing and NODE_ENV=%p',
    (NODE_ENV) => {
      expect(() =>
        resolveFrontendBaseUrl({ NODE_ENV, FRONTEND_URL: '' }),
      ).toThrow(FrontendUrlConfigError);
    },
  );

  it.each([
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'https://LOCALHOST',
  ])('rejects loopback URL %s outside local environments', (FRONTEND_URL) => {
    expect(() =>
      resolveFrontendBaseUrl({ NODE_ENV: 'production', FRONTEND_URL }),
    ).toThrow(FrontendUrlConfigError);
    expect(() =>
      resolveFrontendBaseUrl({ NODE_ENV: 'staging', FRONTEND_URL }),
    ).toThrow(FrontendUrlConfigError);
  });

  it.each([
    'app.fsq360.test', // no scheme
    'not a url',
    'ftp://app.fsq360.test',
    'javascript:alert(1)',
    'https://app.fsq360.test/?x=1',
    'https://app.fsq360.test/#frag',
    'https://user:pass@app.fsq360.test',
  ])('rejects invalid URL %p in every environment', (FRONTEND_URL) => {
    for (const NODE_ENV of ['production', 'development']) {
      expect(() => resolveFrontendBaseUrl({ NODE_ENV, FRONTEND_URL })).toThrow(
        FrontendUrlConfigError,
      );
    }
  });

  it('falls back to localhost only in explicit local environments', () => {
    expect(resolveFrontendBaseUrl({ NODE_ENV: 'development' })).toBe(
      LOCAL_DEV_FRONTEND_URL,
    );
    expect(resolveFrontendBaseUrl({ NODE_ENV: 'test' })).toBe(
      LOCAL_DEV_FRONTEND_URL,
    );
    expect(
      resolveFrontendBaseUrl({
        NODE_ENV: 'development',
        FRONTEND_URL: 'http://localhost:3001/',
      }),
    ).toBe('http://localhost:3001');
  });
});

describe('buildFrontendUrl', () => {
  const env = {
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://app.fsq360.test/',
  };

  it('joins paths without double slashes', () => {
    expect(buildFrontendUrl('/signin', undefined, env)).toBe(
      'https://app.fsq360.test/signin',
    );
    expect(buildFrontendUrl('', undefined, env)).toBe(
      'https://app.fsq360.test',
    );
  });

  it('URL-encodes query values', () => {
    const url = buildFrontendUrl('signin', { username: 'a&b=c d/é' }, env);
    expect(url.startsWith('https://app.fsq360.test/signin?username=')).toBe(
      true,
    );
    expect(new URL(url).searchParams.get('username')).toBe('a&b=c d/é');
  });
});
