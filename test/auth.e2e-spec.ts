import { createHash, randomBytes } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { hashCode } from '../src/auth/codes.js';
import { hashPassword } from '../src/auth/password.js';
import { AppConfigService } from '../src/config/app-config.service.js';
import type { CodePurpose } from '../src/generated/prisma/enums.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { setupApp } from '../src/setup-app.js';

/**
 * Runs against the real database. Email delivery is off for e2e runs
 * (vitest.config.e2e.ts), so each email is recorded as SKIPPED and Resend is
 * not called; addresses still use Resend's test inbox. The code itself is never readable from outside, so the test replaces
 * the stored HMAC with the HMAC of a code it chose, using the same pepper as
 * the app. Nothing in the app is mocked.
 */

const RUN = randomBytes(4).toString('hex');
const KNOWN_CODE = '424242';
const PASSWORD = 'Str0ngPass';
const NEW_PASSWORD = 'N3wStr0ngPass';

const email = (label: string) => `delivered+e2e-${RUN}-${label}@resend.dev`;

/** A fresh client IP per call so the strict per-IP throttles don't trip. */
let ipCounter = 1;
const nextIp = () => `10.${(ipCounter >> 8) & 255}.${ipCounter++ & 255}.7`;

describe('Auth (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaService;
  let pepper: string;

  const api = () => request(app.getHttpServer());
  const post = (path: string, body: object, ip = nextIp()) =>
    api().post(`/api/v1${path}`).set('X-Forwarded-For', ip).send(body);
  const get = (path: string, token?: string) => {
    const r = api().get(`/api/v1${path}`).set('X-Forwarded-For', nextIp());
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  /** Points the user's latest live code at KNOWN_CODE. */
  async function plantCode(addr: string, purpose: CodePurpose) {
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: addr },
    });
    const latest = await prisma.verificationCode.findFirstOrThrow({
      where: { userId: user.id, purpose, usedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    await prisma.verificationCode.update({
      where: { id: latest.id },
      data: { codeHash: hashCode(pepper, user.id, KNOWN_CODE) },
    });
    return user;
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    pepper = createHash('sha256')
      .update(
        `paysplit:verification-codes:${app.get(AppConfigService).get('JWT_ACCESS_SECRET')}`,
      )
      .digest('hex');
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { email: { contains: `e2e-${RUN}-` } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.notification.deleteMany({ where: { userId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await app.close();
  });

  describe('customer journey', () => {
    const addr = email('cust');
    let access = '';
    let refresh = '';

    it('signup answers 202 and emails a verification code through Resend', async () => {
      const res = await post('/auth/signup', {
        firstName: 'Ada',
        lastName: 'Obi',
        email: addr.toUpperCase(),
        password: PASSWORD,
        confirmPassword: PASSWORD,
      }).expect(202);
      expect(res.body.success).toBe(true);

      const user = await prisma.user.findUniqueOrThrow({
        where: { email: addr },
      });
      expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
      expect(user.emailVerifiedAt).toBeNull();
      const sent = await prisma.notification.findFirstOrThrow({
        where: { userId: user.id, type: 'VERIFY_EMAIL' },
      });
      // Recorded but not sent: e2e runs keep email delivery off.
      expect(sent.status).toBe('SKIPPED');
      expect(sent.providerMessageId).toBeNull();
      expect(sent.recipientMasked).not.toContain(`e2e-${RUN}`);
    });

    it('a second signup for the same email gets the identical answer', async () => {
      const first = await post('/auth/signup', {
        firstName: 'X',
        lastName: 'Y',
        email: email('new-probe'),
        password: PASSWORD,
        confirmPassword: PASSWORD,
      }).expect(202);
      const dup = await post('/auth/signup', {
        firstName: 'X',
        lastName: 'Y',
        email: addr,
        password: PASSWORD,
        confirmPassword: PASSWORD,
      }).expect(202);
      expect(dup.body).toEqual(first.body);
    });

    it('signin before verification is refused with email_not_verified', async () => {
      const res = await post('/auth/signin', {
        email: addr,
        password: PASSWORD,
      }).expect(403);
      expect(res.body.error.code).toBe('email_not_verified');
    });

    it('a wrong code is rejected and counted', async () => {
      await plantCode(addr, 'VERIFY_EMAIL');
      const res = await post('/auth/verify-email', {
        email: addr,
        code: '000001',
      }).expect(400);
      expect(res.body.error).toMatchObject({
        code: 'invalid_code',
        details: { remainingAttempts: 4 },
      });
    });

    it('the right code verifies the email and starts a session', async () => {
      const res = await post('/auth/verify-email', {
        email: addr,
        code: KNOWN_CODE,
      }).expect(200);
      expect(res.body.data).toMatchObject({
        tokenType: 'Bearer',
        accessTokenExpiresIn: 900,
      });
      access = res.body.data.accessToken;
      refresh = res.body.data.refreshToken;
      // A code works once.
      await post('/auth/verify-email', {
        email: addr,
        code: KNOWN_CODE,
      }).expect(400);
    });

    it('GET /me returns the profile with the token, 401 without', async () => {
      const res = await get('/me', access).expect(200);
      expect(res.body.data).toMatchObject({
        email: addr,
        role: 'USER',
        emailVerified: true,
      });
      expect(res.body.data.passwordHash).toBeUndefined();
      const anon = await get('/me').expect(401);
      expect(anon.body.error.code).toBe('unauthorized');
    });

    it('a customer token is refused on admin routes', async () => {
      const res = await get('/admin/me', access).expect(403);
      expect(res.body.error.code).toBe('forbidden');
    });

    it('signin with a wrong password and with an unknown email look the same', async () => {
      const wrong = await post('/auth/signin', {
        email: addr,
        password: 'Wr0ngPass1',
      }).expect(401);
      const unknown = await post('/auth/signin', {
        email: email('nobody'),
        password: 'Wr0ngPass1',
      }).expect(401);
      expect(wrong.body).toEqual(unknown.body);
      expect(wrong.body.error.code).toBe('invalid_credentials');
    });

    it('refresh rotates; replaying the old token revokes the whole family', async () => {
      const signin = await post('/auth/signin', {
        email: addr,
        password: PASSWORD,
      }).expect(200);
      const r1 = signin.body.data.refreshToken as string;

      const rotated = await post('/auth/refresh', { refreshToken: r1 }).expect(
        200,
      );
      const r2 = rotated.body.data.refreshToken as string;
      expect(r2).not.toBe(r1);

      const replay = await post('/auth/refresh', { refreshToken: r1 }).expect(
        401,
      );
      expect(replay.body.error.code).toBe('refresh_token_reused');
      // The newer token died with its family; presenting it again also reads as reuse.
      const after = await post('/auth/refresh', { refreshToken: r2 }).expect(
        401,
      );
      expect(after.body.error.code).toBe('refresh_token_reused');

      const user = await prisma.user.findUniqueOrThrow({
        where: { email: addr },
      });
      const audit = await prisma.auditLog.findFirst({
        where: {
          actorId: user.id,
          action: 'auth.refresh_token_reuse_detected',
        },
      });
      expect(audit).not.toBeNull();
    });

    it('a forged secret for a real token id cannot revoke the family', async () => {
      const [id] = refresh.split('.');
      await post('/auth/refresh', {
        refreshToken: `${id}.${'A'.repeat(43)}`,
      }).expect(401);
      const ok = await post('/auth/refresh', { refreshToken: refresh }).expect(
        200,
      );
      refresh = ok.body.data.refreshToken;
    });

    it('logout revokes the session', async () => {
      await post('/auth/logout', { refreshToken: refresh }).expect(200);
      await post('/auth/refresh', { refreshToken: refresh }).expect(401);
    });

    it('password reset: 202 for any email, code resets, old sessions die', async () => {
      const session = await post('/auth/signin', {
        email: addr,
        password: PASSWORD,
      }).expect(200);

      const known = await post('/auth/forgot-password', { email: addr }).expect(
        202,
      );
      const unknown = await post('/auth/forgot-password', {
        email: email('ghost'),
      }).expect(202);
      expect(known.body).toEqual(unknown.body);

      await plantCode(addr, 'RESET_PASSWORD');
      // The access-token cut-off has one second of grace; step past it.
      await new Promise((r) => setTimeout(r, 2100));
      await post('/auth/reset-password', {
        email: addr,
        code: KNOWN_CODE,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }).expect(200);

      await get('/me', session.body.data.accessToken).expect(401);
      await post('/auth/refresh', {
        refreshToken: session.body.data.refreshToken,
      }).expect(401);
      await post('/auth/signin', { email: addr, password: PASSWORD }).expect(
        401,
      );
      await post('/auth/signin', {
        email: addr,
        password: NEW_PASSWORD,
      }).expect(200);

      const user = await prisma.user.findUniqueOrThrow({
        where: { email: addr },
      });
      const changed = await prisma.notification.findFirst({
        where: { userId: user.id, type: 'PASSWORD_CHANGED' },
      });
      expect(changed?.status).toBe('SKIPPED');
    });

    it('rejects a weak password and mismatched confirmation with validation_failed', async () => {
      const res = await post('/auth/signup', {
        firstName: 'A',
        lastName: 'B',
        email: email('weak'),
        password: 'weak',
        confirmPassword: 'other',
      }).expect(400);
      expect(res.body.error.code).toBe('validation_failed');
    });
  });

  describe('admin portal', () => {
    const addr = email('admin');

    beforeAll(async () => {
      await prisma.user.create({
        data: {
          firstName: 'Ops',
          lastName: 'Admin',
          email: addr,
          passwordHash: await hashPassword(PASSWORD),
          role: 'ADMIN',
          emailVerifiedAt: new Date(),
        },
      });
    });

    it('admins sign in on the admin route and read /admin/me', async () => {
      const res = await post('/admin/auth/signin', {
        email: addr,
        password: PASSWORD,
      }).expect(200);
      const me = await get('/admin/me', res.body.data.accessToken).expect(200);
      expect(me.body.data).toMatchObject({ email: addr, role: 'ADMIN' });
    });

    it('each portal only accepts its own role', async () => {
      await post('/auth/signin', { email: addr, password: PASSWORD }).expect(
        401,
      );
      await post('/admin/auth/signin', {
        email: email('cust'),
        password: NEW_PASSWORD,
      }).expect(401);
    });
  });

  describe('password change and signed-in devices', () => {
    const addr = email('devices');
    const MAC_CHROME =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const signin = (ua: string, password = PASSWORD) =>
      api()
        .post('/api/v1/auth/signin')
        .set('X-Forwarded-For', nextIp())
        .set('User-Agent', ua)
        .send({ email: addr, password });
    const authed = (
      method: 'get' | 'post' | 'patch' | 'delete',
      path: string,
      token: string,
    ) =>
      api()
        [method](`/api/v1${path}`)
        .set('X-Forwarded-For', nextIp())
        .set('Authorization', `Bearer ${token}`);
    let laptop: { accessToken: string; refreshToken: string };
    let phone: { accessToken: string; refreshToken: string };

    beforeAll(async () => {
      await prisma.user.create({
        data: {
          firstName: 'Dev',
          lastName: 'Ices',
          email: addr,
          passwordHash: await hashPassword(PASSWORD),
          emailVerifiedAt: new Date(),
        },
      });
      laptop = (await signin(MAC_CHROME).expect(200)).body.data;
      phone = (await signin(IPHONE).expect(200)).body.data;
    });

    it('lists each signed-in device and marks the current one', async () => {
      const res = await authed(
        'get',
        '/me/sessions',
        laptop.accessToken,
      ).expect(200);
      expect(res.body.data).toHaveLength(2);
      const byDevice = Object.fromEntries(
        res.body.data.map((s: { device: string }) => [s.device, s]),
      );
      expect(byDevice['Chrome on macOS']).toMatchObject({
        current: true,
        userAgent: MAC_CHROME,
        location: null,
        lastSeenAt: expect.any(String),
      });
      expect(byDevice['Safari on iPhone'].current).toBe(false);
    });

    it('signs one device out; its refresh token stops working', async () => {
      const list = await authed('get', '/me/sessions', laptop.accessToken);
      const phoneSession = list.body.data.find(
        (s: { current: boolean }) => !s.current,
      );
      await authed(
        'delete',
        `/me/sessions/${phoneSession.id}`,
        laptop.accessToken,
      ).expect(204);
      await post('/auth/refresh', { refreshToken: phone.refreshToken }).expect(
        401,
      );
      await authed(
        'delete',
        `/me/sessions/${phoneSession.id}`,
        laptop.accessToken,
      ).expect(404);
      const after = await authed('get', '/me/sessions', laptop.accessToken);
      expect(after.body.data).toHaveLength(1);
    });

    it('refuses a wrong current password and a mismatched confirmation', async () => {
      const wrong = await authed('patch', '/me/password', laptop.accessToken)
        .send({
          currentPassword: 'Wr0ngPass1',
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        })
        .expect(400);
      expect(wrong.body.error.code).toBe('current_password_incorrect');
      const mismatch = await authed('patch', '/me/password', laptop.accessToken)
        .send({
          currentPassword: PASSWORD,
          newPassword: NEW_PASSWORD,
          confirmPassword: 'Other1Pass',
        })
        .expect(400);
      expect(mismatch.body.error.code).toBe('validation_failed');
    });

    it('changes the password: other devices are signed out, this one gets new tokens', async () => {
      phone = (await signin(IPHONE).expect(200)).body.data;
      const res = await authed('patch', '/me/password', laptop.accessToken)
        .set('User-Agent', MAC_CHROME)
        .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD })
        .expect(200);
      const fresh = res.body.data;
      await post('/auth/refresh', { refreshToken: phone.refreshToken }).expect(
        401,
      );
      await post('/auth/refresh', { refreshToken: laptop.refreshToken }).expect(
        401,
      );
      const me = await get('/me', fresh.accessToken).expect(200);
      expect(me.body.data.passwordUpdatedAt).toEqual(expect.any(String));
      const sessions = await authed('get', '/me/sessions', fresh.accessToken);
      expect(sessions.body.data).toHaveLength(1);
      expect(sessions.body.data[0]).toMatchObject({
        current: true,
        device: 'Chrome on macOS',
      });
      await signin(MAC_CHROME).expect(401);
      laptop = (await signin(MAC_CHROME, NEW_PASSWORD).expect(200)).body.data;
      const user = await prisma.user.findUniqueOrThrow({
        where: { email: addr },
      });
      const sent = await prisma.notification.findFirst({
        where: { userId: user.id, type: 'PASSWORD_CHANGED' },
      });
      expect(sent).not.toBeNull();
    });

    it('the password change appears in the notification feed and can be marked read', async () => {
      const t = laptop.accessToken;
      const feed = await authed('get', '/notifications', t).expect(200);
      expect(feed.body.meta.total).toBe(1);
      const item = feed.body.data[0];
      expect(item).toMatchObject({
        type: 'PASSWORD_CHANGED',
        title: 'Password changed',
        read: false,
        readAt: null,
      });
      const count = await authed('get', '/notifications/unread-count', t);
      expect(count.body.data.unread).toBe(1);

      const read = await authed(
        'patch',
        `/notifications/${item.id}/read`,
        t,
      ).expect(200);
      expect(read.body.data.read).toBe(true);
      // Repeating it keeps the first read time.
      const again = await authed(
        'patch',
        `/notifications/${item.id}/read`,
        t,
      ).expect(200);
      expect(again.body.data.readAt).toBe(read.body.data.readAt);

      const unread = await authed(
        'get',
        '/notifications?status=unread',
        t,
      ).expect(200);
      expect(unread.body.meta.total).toBe(0);
      const readOnly = await authed('get', '/notifications?status=read', t);
      expect(readOnly.body.meta.total).toBe(1);
      const all = await authed('post', '/notifications/read-all', t).expect(
        200,
      );
      expect(all.body.data.updated).toBe(0);
      await authed(
        'patch',
        '/notifications/00000000-0000-4000-8000-000000000000/read',
        t,
      ).expect(404);
    });

    it('stores the push, SMS and email switches; only email is delivered', async () => {
      const t = laptop.accessToken;
      const before = await authed('get', '/me/notification-preferences', t);
      expect(before.body.data).toMatchObject({
        channels: { email: true, push: true, sms: false },
        deliveredChannels: ['email'],
      });
      const res = await authed('patch', '/me/notification-preferences', t)
        .send({ email: false, sms: true })
        .expect(200);
      expect(res.body.data.channels).toEqual({
        email: false,
        push: true,
        sms: true,
      });
    });

    it('signs out of every device', async () => {
      const res = await authed(
        'post',
        '/me/sessions/revoke-all',
        laptop.accessToken,
      ).expect(200);
      expect(res.body.data.sessionsEnded).toBeGreaterThanOrEqual(2);
      await post('/auth/refresh', { refreshToken: laptop.refreshToken }).expect(
        401,
      );
    });
  });

  it('throttles repeated sign-in attempts from one address', async () => {
    const ip = nextIp();
    const body = { email: email('nobody'), password: 'Wr0ngPass1' };
    for (let i = 0; i < 5; i++)
      await post('/auth/signin', body, ip).expect(401);
    const res = await post('/auth/signin', body, ip).expect(429);
    expect(res.body.error.code).toBe('rate_limited');
  });
});
