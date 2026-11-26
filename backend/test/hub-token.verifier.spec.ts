import {
  DEFAULT_HUB_APP_ID,
  DEFAULT_HUB_URL,
  describeHubSsoWarnings,
  getHubSsoConfig,
} from '@/config/hub-sso.config';
import { HubTokenUsageStore } from '@/modules/auth/hub/hub-token-usage.store';
import {
  HubTokenError,
  verifyHubToken,
} from '@/modules/auth/hub/hub-token.verifier';
import {
  signHubToken,
  tamperHubTokenPayload,
  TEST_HUB_APP_ID,
  TEST_HUB_SECRET,
} from './helpers/hub-token.helper';

const config = { secret: TEST_HUB_SECRET, appId: TEST_HUB_APP_ID };
const NOW = 1_800_000_000;

function reasonOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof HubTokenError) {
      return error.reason;
    }
    throw error;
  }
  return 'ACEITO';
}

describe('verifyHubToken', () => {
  it('aceita token valido do Hub e normaliza o e-mail', () => {
    const token = signHubToken(
      { email: '  Pessoa.Nome@Sebratel.com.br ' },
      { now: NOW },
    );

    expect(verifyHubToken(token, config, NOW)).toEqual({
      email: 'pessoa.nome@sebratel.com.br',
      name: 'Pessoa do Hub',
      exp: NOW + 300,
    });
  });

  it('recusa segredo errado', () => {
    const token = signHubToken({}, { now: NOW, secret: 'outro-segredo' });
    expect(reasonOf(() => verifyHubToken(token, config, NOW))).toBe(
      'SIGNATURE',
    );
  });

  it('recusa alg none (sem assinatura) e alg diferente de HS256', () => {
    const now = { now: NOW };
    const semAssinatura = `${signHubToken(
      {},
      { ...now, header: { alg: 'none', typ: 'JWT' } },
    )
      .split('.')
      .slice(0, 2)
      .join('.')}.`;
    const algNone = signHubToken({}, { ...now, header: { alg: 'none' } });
    const hs512 = signHubToken({}, { ...now, header: { alg: 'HS512' } });
    const rs256 = signHubToken({}, { ...now, header: { alg: 'RS256' } });

    expect(reasonOf(() => verifyHubToken(semAssinatura, config, NOW))).toBe(
      'MALFORMED',
    );
    expect(reasonOf(() => verifyHubToken(algNone, config, NOW))).toBe(
      'ALGORITHM',
    );
    expect(reasonOf(() => verifyHubToken(hs512, config, NOW))).toBe(
      'ALGORITHM',
    );
    expect(reasonOf(() => verifyHubToken(rs256, config, NOW))).toBe(
      'ALGORITHM',
    );
  });

  it('recusa token vencido', () => {
    const token = signHubToken({ iat: NOW - 400, exp: NOW - 100 });
    expect(reasonOf(() => verifyHubToken(token, config, NOW))).toBe('EXPIRED');

    const noLimite = signHubToken({ iat: NOW - 300, exp: NOW });
    expect(reasonOf(() => verifyHubToken(noLimite, config, NOW))).toBe(
      'EXPIRED',
    );
  });

  it('recusa iat no futuro (alem da folga de 60 s) e aceita dentro dela', () => {
    const futuro = signHubToken({ iat: NOW + 61, exp: NOW + 361 });
    expect(reasonOf(() => verifyHubToken(futuro, config, NOW))).toBe(
      'NOT_YET_VALID',
    );

    const dentroDaFolga = signHubToken({ iat: NOW + 60, exp: NOW + 360 });
    expect(reasonOf(() => verifyHubToken(dentroDaFolga, config, NOW))).toBe(
      'ACEITO',
    );
  });

  it('recusa prazo maior que 10 minutos', () => {
    const token = signHubToken({ iat: NOW, exp: NOW + 601 });
    expect(reasonOf(() => verifyHubToken(token, config, NOW))).toBe('LIFETIME');
  });

  it('recusa appId de outro aplicativo ou ausente', () => {
    const outro = signHubToken({ appId: 'outro-app' }, { now: NOW });
    const semApp = signHubToken({ appId: undefined }, { now: NOW });

    expect(reasonOf(() => verifyHubToken(outro, config, NOW))).toBe(
      'WRONG_APP',
    );
    expect(reasonOf(() => verifyHubToken(semApp, config, NOW))).toBe(
      'WRONG_APP',
    );
  });

  it('recusa e-mail de fora do dominio sebratel.com.br', () => {
    const casos = [
      'pessoa@gmail.com',
      'pessoa@sebratel.com.br.evil.com',
      'pessoa@evilsebratel.com.br',
      '@sebratel.com.br',
      'a@b@sebratel.com.br',
      '',
    ];

    for (const email of casos) {
      const token = signHubToken({ email }, { now: NOW });
      expect(reasonOf(() => verifyHubToken(token, config, NOW))).toBe('DOMAIN');
    }
  });

  it('recusa payload adulterado (assinatura nao confere)', () => {
    const original = signHubToken({}, { now: NOW });
    const adulterado = tamperHubTokenPayload(original, {
      email: 'diretor@sebratel.com.br',
    });

    expect(reasonOf(() => verifyHubToken(adulterado, config, NOW))).toBe(
      'SIGNATURE',
    );
  });

  it('recusa formatos quebrados e configuracao vazia', () => {
    for (const token of ['', 'a.b', 'a..c', 'x.y.z', 'a.b.c.d']) {
      expect(() => verifyHubToken(token, config, NOW)).toThrow(HubTokenError);
    }

    const valido = signHubToken({}, { now: NOW });
    expect(() =>
      verifyHubToken(valido, { secret: '', appId: TEST_HUB_APP_ID }, NOW),
    ).toThrow(HubTokenError);
  });

  it('recusa iat/exp que nao sao numeros', () => {
    const token = signHubToken({ iat: 'agora' as unknown as number });
    expect(reasonOf(() => verifyHubToken(token, config, NOW))).toBe(
      'MALFORMED',
    );
  });

  it('nome vazio vira null', () => {
    const token = signHubToken({ name: '   ' }, { now: NOW });
    expect(verifyHubToken(token, config, NOW).name).toBeNull();
  });
});

describe('HubTokenUsageStore (uso unico)', () => {
  it('aceita o primeiro uso e recusa o reuso enquanto o token vale', () => {
    const store = new HubTokenUsageStore();
    const token = signHubToken({}, { now: NOW });

    expect(store.consume(token, NOW + 300, NOW)).toBe(true);
    expect(store.consume(token, NOW + 300, NOW + 10)).toBe(false);
    expect(
      store.consume(signHubToken({}, { now: NOW + 1 }), NOW + 301, NOW),
    ).toBe(true);
  });

  it('esquece o hash depois do vencimento', () => {
    const store = new HubTokenUsageStore();
    const token = signHubToken({}, { now: NOW });

    store.consume(token, NOW + 300, NOW);
    expect(store.size).toBe(1);
    store.consume('outro', NOW + 900, NOW + 301);
    expect(store.size).toBe(1);
  });
});

describe('getHubSsoConfig', () => {
  it('sem segredo: entrada desligada e HUB_ONLY ignorado', () => {
    const cfg = getHubSsoConfig({ HUB_ONLY: 'true' });

    expect(cfg.enabled).toBe(false);
    expect(cfg.hubOnly).toBe(false);
    expect(cfg.appId).toBe(DEFAULT_HUB_APP_ID);
    expect(cfg.hubUrl).toBe(DEFAULT_HUB_URL);
    expect(describeHubSsoWarnings({ HUB_ONLY: 'true' })).toHaveLength(1);
  });

  it('com segredo: HUB_ONLY so liga com "true"', () => {
    const base = { HUB_SSO_SECRET: TEST_HUB_SECRET } as NodeJS.ProcessEnv;

    expect(getHubSsoConfig(base).enabled).toBe(true);
    expect(getHubSsoConfig(base).hubOnly).toBe(false);
    expect(getHubSsoConfig({ ...base, HUB_ONLY: 'TRUE' }).hubOnly).toBe(true);
    expect(getHubSsoConfig({ ...base, HUB_ONLY: '1' }).hubOnly).toBe(false);
    expect(describeHubSsoWarnings({ ...base, HUB_ONLY: 'true' })).toEqual([]);
  });

  it('HUB_APP_ID vazio usa o id do card; HUB_URL so https', () => {
    const cfg = getHubSsoConfig({
      HUB_SSO_SECRET: TEST_HUB_SECRET,
      HUB_APP_ID: '  ',
      HUB_URL: 'javascript:alert(1)',
    });

    expect(cfg.appId).toBe(DEFAULT_HUB_APP_ID);
    expect(cfg.hubUrl).toBe(DEFAULT_HUB_URL);
    expect(
      getHubSsoConfig({
        HUB_URL: 'https://hub-apps-staging.sebratel.net.br',
      }).hubUrl,
    ).toBe('https://hub-apps-staging.sebratel.net.br');
  });

  it('avisa quando o segredo do Hub e igual ao da sessao', () => {
    expect(
      describeHubSsoWarnings({
        HUB_SSO_SECRET: TEST_HUB_SECRET,
        JWT_SECRET: TEST_HUB_SECRET,
      }),
    ).toHaveLength(1);
  });
});
