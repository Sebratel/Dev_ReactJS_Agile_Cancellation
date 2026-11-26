import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Conferencia do token de lancamento do Hub Apps (HS256, 5 minutos).
 *
 * Payload emitido pelo hub-api: `{ sub, email, name, appId, iat, exp }`.
 * Roda so no servidor; o segredo nunca vai para o navegador.
 */

export const HUB_ALLOWED_EMAIL_DOMAIN = '@sebratel.com.br';

/** Folga para relogios diferentes entre o servidor do Hub e este. */
export const HUB_CLOCK_SKEW_SECONDS = 60;

/** O Hub emite tokens de 5 minutos; um prazo maior que 10 nao veio dele. */
export const HUB_MAX_TOKEN_LIFETIME_SECONDS = 10 * 60;

export type HubTokenErrorReason =
  | 'MALFORMED'
  | 'ALGORITHM'
  | 'SIGNATURE'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'LIFETIME'
  | 'WRONG_APP'
  | 'DOMAIN';

export class HubTokenError extends Error {
  constructor(
    readonly reason: HubTokenErrorReason,
    message: string,
  ) {
    super(message);
    this.name = 'HubTokenError';
  }
}

export type HubIdentity = {
  email: string;
  name: string | null;
  /** Vencimento do token (segundos), para o controle de uso unico. */
  exp: number;
};

const INVALID_MESSAGE = 'Token do Hub inválido.';

function decodeJsonPart(part: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    );

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // cai no erro abaixo
  }

  throw new HubTokenError('MALFORMED', INVALID_MESSAGE);
}

/**
 * Confere assinatura, prazo, app e dominio. So aceita HS256: o `alg` do
 * cabecalho nunca escolhe como verificar (e isso que barra `alg: none`).
 */
export function verifyHubToken(
  token: string,
  config: { secret: string; appId: string },
  nowSeconds: number = Math.floor(Date.now() / 1000),
): HubIdentity {
  if (!config.secret || !config.appId) {
    throw new HubTokenError('SIGNATURE', INVALID_MESSAGE);
  }

  const parts = token.split('.');

  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new HubTokenError('MALFORMED', INVALID_MESSAGE);
  }

  const [headerPart, payloadPart, signaturePart] = parts as [
    string,
    string,
    string,
  ];
  const header = decodeJsonPart(headerPart);

  if (header.alg !== 'HS256') {
    throw new HubTokenError('ALGORITHM', INVALID_MESSAGE);
  }

  const expected = createHmac('sha256', config.secret)
    .update(`${headerPart}.${payloadPart}`)
    .digest();
  const received = Buffer.from(signaturePart, 'base64url');

  if (
    received.length !== expected.length ||
    !timingSafeEqual(received, expected)
  ) {
    throw new HubTokenError('SIGNATURE', INVALID_MESSAGE);
  }

  const payload = decodeJsonPart(payloadPart);
  const exp = typeof payload.exp === 'number' ? payload.exp : Number.NaN;
  const iat = typeof payload.iat === 'number' ? payload.iat : Number.NaN;

  if (!Number.isFinite(exp) || !Number.isFinite(iat)) {
    throw new HubTokenError('MALFORMED', INVALID_MESSAGE);
  }

  if (exp <= nowSeconds) {
    throw new HubTokenError(
      'EXPIRED',
      'O acesso pelo Hub expirou. Use "Recarregar" no Hub Apps.',
    );
  }

  if (iat > nowSeconds + HUB_CLOCK_SKEW_SECONDS) {
    throw new HubTokenError('NOT_YET_VALID', INVALID_MESSAGE);
  }

  if (exp - iat > HUB_MAX_TOKEN_LIFETIME_SECONDS) {
    throw new HubTokenError('LIFETIME', INVALID_MESSAGE);
  }

  if (payload.appId !== config.appId) {
    throw new HubTokenError(
      'WRONG_APP',
      'Token emitido para outro aplicativo do Hub.',
    );
  }

  const email =
    typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';

  const localPart = email.slice(0, -HUB_ALLOWED_EMAIL_DOMAIN.length);

  if (
    !email.endsWith(HUB_ALLOWED_EMAIL_DOMAIN) ||
    localPart.length === 0 ||
    /[@\s]/.test(localPart)
  ) {
    throw new HubTokenError(
      'DOMAIN',
      'Acesso restrito a contas do domínio sebratel.com.br.',
    );
  }

  const name =
    typeof payload.name === 'string' && payload.name.trim().length > 0
      ? payload.name.trim()
      : null;

  return { email, name, exp };
}
