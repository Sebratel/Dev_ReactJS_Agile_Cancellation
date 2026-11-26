import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '@/app.module';
import { AUTH_REPOSITORY } from '@/common/data-source/data-source.constants';
import { HttpExceptionFilter } from '@/common/filters/http-exception.filter';
import { createGlobalValidationPipe } from '@/common/validation/validation-pipe.config';
import type {
  AuthConfigResponse,
  LoginResponse,
} from '@/modules/auth/dto/auth.response';
import type {
  AuthRepository,
  AuthUserRecord,
} from '@/modules/auth/repositories/auth.repository';
import { authHeader, mockGoogleIdToken } from './helpers/auth-test.helper';
import {
  setHubEnv,
  signHubToken,
  TEST_HUB_SECRET,
} from './helpers/hub-token.helper';

type ApiEnvelope<TData> = { data: TData; timestamp: string };
type ErrorBody = { error?: { code?: string; message?: string } };
type HttpServer = Parameters<typeof request>[0];

/** Cadastro do proprio sistema: e dele que vem o papel, nunca do token. */
function createUsersRepository(): AuthRepository {
  const users: AuthUserRecord[] = [
    {
      id: 'hub-admin',
      email: 'admin@sebratel.com.br',
      name: 'Admin Cadastrado',
      avatarUrl: null,
      status: 'ACTIVE',
      refreshTokenHash: null,
      roles: ['ADMIN'],
    },
    {
      id: 'hub-viewer',
      email: 'viewer@sebratel.com.br',
      name: 'Viewer Cadastrado',
      avatarUrl: null,
      status: 'ACTIVE',
      refreshTokenHash: null,
      roles: ['VIEWER'],
    },
    {
      id: 'hub-inativo',
      email: 'inativo@sebratel.com.br',
      name: 'Inativo',
      avatarUrl: null,
      status: 'INACTIVE',
      refreshTokenHash: null,
      roles: ['ADMIN'],
    },
  ];
  const find = (predicate: (user: AuthUserRecord) => boolean) =>
    Promise.resolve(users.find(predicate) ?? null);

  return {
    findByEmail: (email) =>
      find((user) => user.email === email.trim().toLowerCase()),
    findById: (id) => find((user) => user.id === id),
    updateLastLogin: () => Promise.resolve(),
    updateGoogleProfile: () => Promise.resolve(),
    updateRefreshTokenHash: (userId, hash) => {
      const user = users.find((candidate) => candidate.id === userId);
      if (user) {
        user.refreshTokenHash = hash;
      }
      return Promise.resolve();
    },
  };
}

async function enterFromHub(httpServer: HttpServer, email: string) {
  const response = await request(httpServer)
    .post('/auth/hub')
    .send({ token: signHubToken({ email }) })
    .expect(201);

  return (response.body as ApiEnvelope<LoginResponse>).data;
}

async function loginWithGoogle(httpServer: HttpServer, email: string) {
  const response = await request(httpServer)
    .post('/auth/google')
    .send({ idToken: mockGoogleIdToken(email) })
    .expect(201);

  return (response.body as ApiEnvelope<LoginResponse>).data;
}

function errorCode(body: unknown): string | undefined {
  return (body as ErrorBody).error?.code;
}

describe('Entrada pelo Hub Apps (e2e)', () => {
  let app: INestApplication;
  let httpServer: HttpServer;
  let restoreEnv: () => void = () => undefined;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(AUTH_REPOSITORY)
      .useValue(createUsersRepository())
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
    httpServer = app.getHttpServer() as HttpServer;
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  afterEach(() => {
    restoreEnv();
  });

  describe('sem HUB_SSO_SECRET', () => {
    beforeEach(() => {
      restoreEnv = setHubEnv({ HUB_ONLY: 'true' });
    });

    it('entrada pelo Hub desligada e HUB_ONLY ignorado', async () => {
      const config = await request(httpServer).get('/auth/config').expect(200);
      expect((config.body as ApiEnvelope<AuthConfigResponse>).data).toEqual({
        hubSso: false,
        hubOnly: false,
        hubUrl: 'https://hub-apps.sebratel.net.br',
      });

      const hub = await request(httpServer)
        .post('/auth/hub')
        .send({ token: signHubToken() })
        .expect(503);
      expect(errorCode(hub.body)).toBe('HUB_SSO_DISABLED');

      // Sem porta de entrada, a trava nao tranca ninguem.
      await loginWithGoogle(httpServer, 'admin@sebratel.com.br');
    });
  });

  describe('com HUB_SSO_SECRET e HUB_ONLY desligado', () => {
    beforeEach(() => {
      restoreEnv = setHubEnv({ HUB_SSO_SECRET: TEST_HUB_SECRET });
    });

    it('troca o token do Hub pela sessao, com papel do cadastro', async () => {
      const session = await enterFromHub(httpServer, 'Viewer@Sebratel.com.br');

      expect(session.refreshToken).toBe('');
      expect(session.user).toEqual(
        expect.objectContaining({
          id: 'hub-viewer',
          email: 'viewer@sebratel.com.br',
          roles: ['VIEWER'],
        }),
      );

      await request(httpServer)
        .get('/auth/me')
        .set(authHeader(session.accessToken))
        .expect(200);
    });

    it('token do Hub e de uso unico', async () => {
      const token = signHubToken({ email: 'admin@sebratel.com.br' });

      await request(httpServer).post('/auth/hub').send({ token }).expect(201);
      const reuso = await request(httpServer)
        .post('/auth/hub')
        .send({ token })
        .expect(401);
      expect(errorCode(reuso.body)).toBe('HUB_TOKEN_REUSED');
    });

    it('recusa token invalido, nao cadastrado e inativo', async () => {
      const invalido = await request(httpServer)
        .post('/auth/hub')
        .send({ token: signHubToken({}, { secret: 'segredo-errado' }) })
        .expect(401);
      expect(errorCode(invalido.body)).toBe('HUB_TOKEN_INVALID');

      const naoCadastrado = await request(httpServer)
        .post('/auth/hub')
        .send({ token: signHubToken({ email: 'novo@sebratel.com.br' }) })
        .expect(403);
      expect(errorCode(naoCadastrado.body)).toBe('NOT_REGISTERED');

      await request(httpServer)
        .post('/auth/hub')
        .send({ token: signHubToken({ email: 'inativo@sebratel.com.br' }) })
        .expect(401);

      await request(httpServer).post('/auth/hub').send({}).expect(400);
    });

    it('o token do Hub nao vale como sessao (Bearer)', async () => {
      await request(httpServer)
        .get('/auth/me')
        .set(authHeader(signHubToken({ email: 'admin@sebratel.com.br' })))
        .expect(401);
    });

    it('login Google continua aceito', async () => {
      await loginWithGoogle(httpServer, 'admin@sebratel.com.br');
    });
  });

  describe('HUB_ONLY=true (sem excecao para ADMIN)', () => {
    let googleAdmin: LoginResponse;

    beforeAll(async () => {
      // Sessao Google emitida ANTES de ligar a trava.
      const restore = setHubEnv({ HUB_SSO_SECRET: TEST_HUB_SECRET });
      googleAdmin = await loginWithGoogle(httpServer, 'admin@sebratel.com.br');
      restore();
    });

    beforeEach(() => {
      restoreEnv = setHubEnv({
        HUB_SSO_SECRET: TEST_HUB_SECRET,
        HUB_ONLY: 'true',
      });
    });

    it('config publica informa a trava sem expor o segredo', async () => {
      const response = await request(httpServer)
        .get('/auth/config')
        .expect(200);

      expect((response.body as ApiEnvelope<AuthConfigResponse>).data).toEqual({
        hubSso: true,
        hubOnly: true,
        hubUrl: 'https://hub-apps.sebratel.net.br',
      });
      expect(JSON.stringify(response.body)).not.toContain(TEST_HUB_SECRET);
    });

    it('recusa login Google de ADMIN com 403 HUB_ONLY', async () => {
      const response = await request(httpServer)
        .post('/auth/google')
        .send({ idToken: mockGoogleIdToken('admin@sebratel.com.br') })
        .expect(403);

      expect(errorCode(response.body)).toBe('HUB_ONLY');
    });

    it('recusa dev-login com 403 HUB_ONLY', async () => {
      const response = await request(httpServer)
        .post('/auth/dev-login')
        .send({ email: 'admin@ger.local' })
        .expect(403);

      expect(errorCode(response.body)).toBe('HUB_ONLY');
    });

    it('sessao Google ja emitida deixa de valer (tela e API)', async () => {
      const me = await request(httpServer)
        .get('/auth/me')
        .set(authHeader(googleAdmin.accessToken))
        .expect(401);
      expect(errorCode(me.body)).toBe('HUB_ONLY');

      const api = await request(httpServer)
        .get('/dashboard/summary')
        .set(authHeader(googleAdmin.accessToken))
        .expect(401);
      expect(errorCode(api.body)).toBe('HUB_ONLY');

      const refresh = await request(httpServer)
        .post('/auth/refresh')
        .send({ refreshToken: googleAdmin.refreshToken })
        .expect(401);
      expect(errorCode(refresh.body)).toBe('HUB_ONLY');
    });

    it('sessao do Hub acessa tela e API protegidas', async () => {
      const session = await enterFromHub(httpServer, 'admin@sebratel.com.br');

      await request(httpServer)
        .get('/auth/me')
        .set(authHeader(session.accessToken))
        .expect(200);
      await request(httpServer)
        .get('/dashboard/summary')
        .set(authHeader(session.accessToken))
        .expect(200);
    });

    it('papel continua vindo do cadastro (VIEWER nao vira ADMIN)', async () => {
      const session = await enterFromHub(httpServer, 'viewer@sebratel.com.br');

      await request(httpServer)
        .get('/dashboard/operations')
        .set(authHeader(session.accessToken))
        .expect(403);
    });

    it('sem token, API protegida continua 401', async () => {
      await request(httpServer).get('/dashboard/summary').expect(401);
    });
  });
});
