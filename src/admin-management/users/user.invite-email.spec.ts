import { createHash } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserService } from './user.service';
import { EmailService } from '../../email/email.service';
import { runWithRequestOrigin } from '../../config/frontend-url';

/**
 * Company Admin invitation + registration emails must link to the configured
 * deployed frontend (FRONTEND_URL), never to localhost in staging/production.
 * Emails are rendered through the real EmailService/EJS templates; only the
 * SMTP transport is stubbed.
 */
describe('Emailed frontend links (FRONTEND_URL)', () => {
  const FRONTEND = 'https://app.fsq360.test';
  const userId = new Types.ObjectId();
  const savedEnv = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    NODE_ENV: process.env.NODE_ENV,
    PASSWORD_SETUP_TOKEN_TTL_HOURS: process.env.PASSWORD_SETUP_TOKEN_TTL_HOURS,
  };

  let sendMail: jest.Mock;
  let emailService: EmailService;
  let userModel: any;
  let service: UserService;
  let user: any;

  const setEnv = (nodeEnv: string, frontendUrl?: string) => {
    process.env.NODE_ENV = nodeEnv;
    if (frontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = frontendUrl;
  };

  const sentHtml = (): string => sendMail.mock.calls[0][0].html;
  const hrefs = (html: string): string[] =>
    [...html.matchAll(/href="([^"]+)"/g)].map((m) =>
      m[1].replace(/&amp;/g, '&'),
    );

  beforeEach(() => {
    delete process.env.PASSWORD_SETUP_TOKEN_TTL_HOURS;
    user = {
      _id: userId,
      name: 'Ada Admin',
      userName: 'ada admin&co',
      email: 'ada@example.com',
      companyId: { companyName: 'Acme Foods' },
    };
    userModel = {
      findById: jest.fn(() => ({
        populate: () => ({ exec: () => Promise.resolve(user) }),
      })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
      findOne: jest.fn(),
    };

    emailService = new EmailService();
    sendMail = jest.fn().mockResolvedValue({});
    (emailService as any).transporter = { sendMail };

    service = new UserService(
      userModel,
      {} as any,
      {} as any,
      emailService,
      {} as any,
      {} as any,
    );
  });

  afterAll(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  describe('Company Admin invitation (company creation / resend)', () => {
    it.each(['production', 'staging'])(
      'uses FRONTEND_URL for Set Password, Sign In and Website links in %s',
      async (nodeEnv) => {
        setEnv(nodeEnv, `${FRONTEND}/`); // trailing slash must be normalized

        const res = await service.sendCompanyAdminInvite(String(userId));
        expect(res).toEqual({ emailSent: true, email: 'ada@example.com' });

        const html = sentHtml();
        const links = hrefs(html);

        const setup = links.find((h) => h.includes('/set-password'));
        expect(setup).toMatch(
          new RegExp(`^${FRONTEND}/set-password\\?token=[A-Za-z0-9_-]{43}$`),
        );

        const signIn = links.find((h) => h.includes('/signin'));
        expect(signIn).toBe(
          `${FRONTEND}/signin?username=${encodeURIComponent('ada admin&co')}`,
        );
        expect(new URL(signIn!).searchParams.get('username')).toBe(
          'ada admin&co',
        );

        expect(links).toContain(FRONTEND); // Website link

        for (const href of links) {
          expect(href.startsWith(`${FRONTEND}`)).toBe(true);
          expect(href).not.toContain('//set-password');
        }
        expect(html).not.toMatch(/localhost|127\.0\.0\.1/i);
      },
    );

    it('keeps 72h expiry and stores only the token hash', async () => {
      setEnv('production', FRONTEND);
      const before = Date.now();

      await service.sendCompanyAdminInvite(String(userId));

      const token = new URL(
        hrefs(sentHtml()).find((h) => h.includes('/set-password'))!,
      ).searchParams.get('token')!;
      const update = userModel.updateOne.mock.calls[0][1].$set;

      expect(update.passwordSetupTokenHash).toBe(
        createHash('sha256').update(token).digest('hex'),
      );
      expect(JSON.stringify(update)).not.toContain(token);
      const ttl = update.passwordSetupTokenExpiresAt.getTime() - before;
      expect(ttl).toBeGreaterThanOrEqual(72 * 3600_000 - 1000);
      expect(ttl).toBeLessThanOrEqual(72 * 3600_000 + 1000);
      expect(sentHtml()).toContain('expires in 72 hours');
    });

    it('does not log the setup token', async () => {
      setEnv('production', FRONTEND);
      const log = jest.spyOn(console, 'log').mockImplementation(() => {});
      const err = jest.spyOn(console, 'error').mockImplementation(() => {});
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        await service.sendCompanyAdminInvite(String(userId));
        const token = new URL(
          hrefs(sentHtml()).find((h) => h.includes('/set-password'))!,
        ).searchParams.get('token')!;
        const logged = JSON.stringify([
          ...log.mock.calls,
          ...err.mock.calls,
          ...warn.mock.calls,
        ]);
        expect(logged).not.toContain(token);
      } finally {
        log.mockRestore();
        err.mockRestore();
        warn.mockRestore();
      }
    });

    it.each([
      ['production', undefined],
      ['staging', ''],
      ['production', 'http://localhost:3000'],
      ['staging', 'not-a-url'],
      [undefined as unknown as string, undefined], // NODE_ENV unset
    ])(
      'fails safely when NODE_ENV=%p and FRONTEND_URL=%p: no email, no token rotation',
      async (nodeEnv, url) => {
        if (nodeEnv === undefined) {
          delete process.env.NODE_ENV;
          if (url === undefined) delete process.env.FRONTEND_URL;
        } else {
          setEnv(nodeEnv, url);
        }
        const err = jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
          const res = await service.sendCompanyAdminInvite(String(userId));
          expect(res.emailSent).toBe(false);
          expect(res.error).toMatch(/FRONTEND_URL/);
          expect(sendMail).not.toHaveBeenCalled();
          // An earlier, still-valid link must not be invalidated.
          expect(userModel.updateOne).not.toHaveBeenCalled();
        } finally {
          err.mockRestore();
        }
      },
    );

    it('without FRONTEND_URL on a deployed server, uses the calling frontend origin', async () => {
      delete process.env.NODE_ENV;
      delete process.env.FRONTEND_URL;
      const STAGING = 'https://staging.fsq360.test';

      const res = await runWithRequestOrigin(STAGING, () =>
        service.sendCompanyAdminInvite(String(userId)),
      );

      expect(res.emailSent).toBe(true);
      const links = hrefs(sentHtml());
      expect(links.find((h) => h.includes('/set-password'))).toMatch(
        new RegExp(`^${STAGING}/set-password\\?token=`),
      );
      expect(links).toContain(
        `${STAGING}/signin?username=${encodeURIComponent('ada admin&co')}`,
      );
      expect(links).toContain(STAGING);
      expect(sentHtml()).not.toMatch(/localhost/i);
    });
  });

  describe('password setup token (unchanged behaviour)', () => {
    const tokenUser = () => ({
      _id: userId,
      userName: 'ada',
      passwordSetupTokenHash: 'hash',
      companyId: null,
    });

    beforeEach(() => {
      userModel.findOne.mockImplementation(() => ({
        select: () => ({
          populate: () => ({ exec: () => Promise.resolve(tokenUser()) }),
        }),
      }));
      jest
        .spyOn(service as any, 'encryptPassword')
        .mockReturnValue('encrypted');
    });

    it('looks up only unexpired tokens by hash', async () => {
      await service.verifyPasswordSetupToken('raw-token');
      const filter = userModel.findOne.mock.calls[0][0];
      expect(filter.passwordSetupTokenHash).toBe(
        createHash('sha256').update('raw-token').digest('hex'),
      );
      expect(filter.passwordSetupTokenExpiresAt.$gt).toBeInstanceOf(Date);
    });

    it('consumes the token on use (single use)', async () => {
      await service.completePasswordSetup('raw-token', 'Str0ngPass!');
      const [, update] = userModel.updateOne.mock.calls[0];
      expect(update.$unset).toEqual({
        passwordSetupTokenHash: '',
        passwordSetupTokenExpiresAt: '',
      });
    });

    it('rejects a token that was already used', async () => {
      userModel.updateOne.mockResolvedValue({ modifiedCount: 0 });
      await expect(
        service.completePasswordSetup('raw-token', 'Str0ngPass!'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('registration email', () => {
    it('links to the configured frontend sign-in page', async () => {
      setEnv('production', FRONTEND);
      await emailService.sendRegistrationEmail(
        'u@example.com',
        'U',
        'jo smith',
        'tmp-pass',
      );
      const html = sentHtml();
      expect(hrefs(html)).toContain(`${FRONTEND}/signin?username=jo+smith`);
      expect(html).not.toMatch(/localhost|fs-demo\.vercel\.app/);
    });

    it('omits the link rather than using localhost when misconfigured', async () => {
      setEnv('production', undefined);
      const err = jest.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await emailService.sendRegistrationEmail(
          'u@example.com',
          'U',
          'jo',
          'tmp-pass',
        );
        const html = sentHtml();
        expect(html).not.toMatch(/localhost|\/signin/);
        expect(html).toContain('jo'); // credentials still delivered
      } finally {
        err.mockRestore();
      }
    });
  });
});
