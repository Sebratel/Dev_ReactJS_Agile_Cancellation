import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authStorageKey } from '@/features/auth/auth.constants';
import { ApiError } from '@/services/api/api-error';
import { createMockSession } from '@/test/auth-test-utils';
import { TEST_API_TOKEN, TEST_HUB_SSO_TOKEN } from '@/test/test-credentials';

const requestMock = vi.fn();

vi.mock('@/services/api/http-client', () => ({
  httpClient: {
    request: (config: unknown) => requestMock(config) as Promise<unknown>,
  },
}));

type RequestConfig = { path: string; body?: string };

function hubLoginResponse() {
  return {
    data: {
      accessToken: TEST_API_TOKEN,
      refreshToken: '',
      user: {
        id: 'user-hub',
        email: 'pessoa@sebratel.com.br',
        name: 'Pessoa',
        avatarUrl: null,
        roles: ['SUPERVISOR'],
      },
    },
    status: 201,
    timestamp: '2026-11-25T12:00:00.000Z',
  };
}

function mockApi(options: {
  hubOnly: boolean;
  hubLogin?: () => Promise<unknown>;
}) {
  requestMock.mockImplementation((config: RequestConfig) => {
    if (config.path === '/auth/config') {
      return Promise.resolve({
        data: {
          hubSso: true,
          hubOnly: options.hubOnly,
          hubUrl: 'https://hub-apps.sebratel.net.br',
        },
        status: 200,
        timestamp: '2026-11-25T12:00:00.000Z',
      });
    }

    if (config.path === '/auth/hub') {
      return options.hubLogin?.() ?? Promise.resolve(hubLoginResponse());
    }

    return Promise.reject(new Error(`rota inesperada ${config.path}`));
  });
}

function setUrl(path: string) {
  window.history.replaceState(null, '', path);
}

function setFramed(framed: boolean) {
  vi.spyOn(window, 'top', 'get').mockReturnValue(
    framed ? ({} as Window) : window,
  );
}

async function loadModules() {
  vi.resetModules();
  const hubSso = await import('@/features/auth/hub/hub-sso');
  const state = await import('@/features/auth/hub/hub-auth-state');
  return { ...hubSso, ...state };
}

function hubCalls() {
  return requestMock.mock.calls.filter(
    ([config]) => (config as RequestConfig).path === '/auth/hub',
  );
}

describe('entrada pelo Hub (sso_token)', () => {
  beforeEach(() => {
    requestMock.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    setUrl('/');
  });

  it('tira o sso_token da URL antes de chamar a API', async () => {
    setUrl(`/login?x=1&sso_token=${TEST_HUB_SSO_TOKEN}#topo`);
    setFramed(true);
    let urlNaHoraDaTroca = '';
    mockApi({
      hubOnly: true,
      hubLogin: () => {
        urlNaHoraDaTroca = window.location.href;
        return Promise.resolve(hubLoginResponse());
      },
    });

    const { enterFromHub } = await loadModules();
    await enterFromHub();

    expect(urlNaHoraDaTroca).not.toContain('sso_token');
    expect(window.location.pathname + window.location.search).toBe(
      '/login?x=1',
    );
    expect(window.location.hash).toBe('#topo');
    expect(hubCalls()[0]?.[0]).toEqual(
      expect.objectContaining({
        path: '/auth/hub',
        method: 'POST',
        body: JSON.stringify({ token: TEST_HUB_SSO_TOKEN }),
      }),
    );
  });

  it('guarda a sessao do Hub no sessionStorage, nunca no localStorage', async () => {
    setUrl(`/login?sso_token=${TEST_HUB_SSO_TOKEN}`);
    setFramed(true);
    mockApi({ hubOnly: true });

    const { enterFromHub } = await loadModules();
    await enterFromHub();

    const stored = JSON.parse(
      window.sessionStorage.getItem(authStorageKey) ?? 'null',
    ) as { via?: string; accessToken?: string } | null;
    expect(stored?.via).toBe('hub');
    expect(stored?.accessToken).toBe(TEST_API_TOKEN);
    expect(window.localStorage.getItem(authStorageKey)).toBeNull();
  });

  it('troca o token uma vez so, mesmo chamado duas vezes (StrictMode)', async () => {
    setUrl(`/login?sso_token=${TEST_HUB_SSO_TOKEN}`);
    setFramed(true);
    mockApi({ hubOnly: true });

    const { enterFromHub } = await loadModules();
    await Promise.all([enterFromHub(), enterFromHub()]);

    expect(hubCalls()).toHaveLength(1);
  });

  it('HUB_ONLY numa aba solta: nao troca o token e nao abre sessao', async () => {
    window.sessionStorage.setItem(
      authStorageKey,
      JSON.stringify({ ...createMockSession(), via: 'hub' }),
    );
    setUrl(`/dashboard?sso_token=${TEST_HUB_SSO_TOKEN}`);
    setFramed(false);
    mockApi({ hubOnly: true });

    const { enterFromHub, getHubAuthState } = await loadModules();
    await enterFromHub();

    expect(hubCalls()).toHaveLength(0);
    expect(window.sessionStorage.getItem(authStorageKey)).toBeNull();
    expect(getHubAuthState().hubOnly).toBe(true);
    expect(getHubAuthState().hubError).toMatch(/dentro do Hub Apps/);
  });

  it('HUB_ONLY apaga a sessao do login Google (localStorage)', async () => {
    window.localStorage.setItem(
      authStorageKey,
      JSON.stringify(createMockSession()),
    );
    setUrl('/dashboard');
    setFramed(true);
    mockApi({ hubOnly: true });

    const { enterFromHub } = await loadModules();
    await enterFromHub();

    expect(window.localStorage.getItem(authStorageKey)).toBeNull();
  });

  it('falha na troca mostra o motivo e nao deixa sessao', async () => {
    window.sessionStorage.setItem(
      authStorageKey,
      JSON.stringify({ ...createMockSession(), via: 'hub' }),
    );
    setUrl(`/login?sso_token=${TEST_HUB_SSO_TOKEN}`);
    setFramed(true);
    const { enterFromHub, getHubAuthState } = await loadModules();
    // Depois do resetModules, o ApiError que o hub-sso enxerga é o recarregado.
    const { ApiError: FreshApiError } =
      await import('@/services/api/api-error');
    mockApi({
      hubOnly: true,
      hubLogin: () =>
        Promise.reject(
          new FreshApiError(401, {
            message: 'Este acesso do Hub já foi usado.',
            code: 'HUB_TOKEN_REUSED',
          }),
        ),
    });

    await enterFromHub();

    expect(window.sessionStorage.getItem(authStorageKey)).toBeNull();
    expect(getHubAuthState().hubError).toBe('Este acesso do Hub já foi usado.');
  });

  it('sem HUB_ONLY e sem token: nao chama /auth/hub nem apaga sessao', async () => {
    window.localStorage.setItem(
      authStorageKey,
      JSON.stringify(createMockSession()),
    );
    setUrl('/dashboard');
    setFramed(false);
    mockApi({ hubOnly: false });

    const { enterFromHub } = await loadModules();
    await enterFromHub();

    expect(hubCalls()).toHaveLength(0);
    expect(window.localStorage.getItem(authStorageKey)).not.toBeNull();
  });

  it('config indisponivel nao impede a troca do token', async () => {
    setUrl(`/login?sso_token=${TEST_HUB_SSO_TOKEN}`);
    setFramed(true);
    requestMock.mockImplementation((config: RequestConfig) =>
      config.path === '/auth/hub'
        ? Promise.resolve(hubLoginResponse())
        : Promise.reject(new ApiError(503, { message: 'fora do ar' })),
    );

    const { enterFromHub } = await loadModules();
    await enterFromHub();

    expect(window.sessionStorage.getItem(authStorageKey)).not.toBeNull();
  });
});
