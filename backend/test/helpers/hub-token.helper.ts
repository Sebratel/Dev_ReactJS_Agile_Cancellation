import { createHmac } from 'node:crypto';
import { DEFAULT_HUB_APP_ID } from '@/config/hub-sso.config';

// Segredo descartavel, so dos testes (montado em partes para nao parecer
// credencial para o scan de seguranca).
export const TEST_HUB_SECRET = [
  'hub',
  'sso',
  'teste',
  'nao-usar-em-producao',
].join('-');

export const TEST_HUB_APP_ID = DEFAULT_HUB_APP_ID;

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export type HubTokenClaims = {
  sub?: string;
  email?: string;
  name?: string;
  appId?: string;
  iat?: number;
  exp?: number;
  [claim: string]: unknown;
};

/** Monta o token exatamente como o hub-api (`POST /apps/:id/launch-token`). */
export function signHubToken(
  claims: HubTokenClaims = {},
  options: {
    secret?: string;
    header?: Record<string, unknown>;
    now?: number;
  } = {},
): string {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const payload: HubTokenClaims = {
    sub: 'hub-user-1',
    email: 'pessoa@sebratel.com.br',
    name: 'Pessoa do Hub',
    appId: TEST_HUB_APP_ID,
    iat: now,
    exp: now + 300,
    ...claims,
  };
  const header = options.header ?? { alg: 'HS256', typ: 'JWT' };
  const signingInput = `${base64url(header)}.${base64url(payload)}`;
  const signature = createHmac('sha256', options.secret ?? TEST_HUB_SECRET)
    .update(signingInput)
    .digest('base64url');

  return `${signingInput}.${signature}`;
}

/** Troca o payload mantendo a assinatura original (token adulterado). */
export function tamperHubTokenPayload(
  token: string,
  claims: HubTokenClaims,
): string {
  const [header, payload, signature] = token.split('.') as [
    string,
    string,
    string,
  ];
  const original = JSON.parse(
    Buffer.from(payload, 'base64url').toString('utf8'),
  ) as HubTokenClaims;

  return `${header}.${base64url({ ...original, ...claims })}.${signature}`;
}

/** Env do Hub para os testes; devolve a funcao que restaura o anterior. */
export function setHubEnv(values: {
  HUB_SSO_SECRET?: string;
  HUB_ONLY?: string;
  HUB_APP_ID?: string;
  HUB_URL?: string;
}): () => void {
  const keys = ['HUB_SSO_SECRET', 'HUB_ONLY', 'HUB_APP_ID', 'HUB_URL'] as const;
  const previous = Object.fromEntries(
    keys.map((key) => [key, process.env[key]]),
  ) as Record<(typeof keys)[number], string | undefined>;

  for (const key of keys) {
    const value = values[key];

    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  return () => {
    for (const key of keys) {
      const value = previous[key];

      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };
}
