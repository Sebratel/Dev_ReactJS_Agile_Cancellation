/**
 * Entrada pelo Hub Apps (o sistema aberto dentro do Hub, num iframe).
 *
 * O Hub emite um JWT HS256 de 5 minutos assinado com o SSO_JWT_SECRET dele (o
 * mesmo valor de HUB_SSO_SECRET aqui) e abre o sistema com `?sso_token=`. A API
 * confere o token e devolve a sessao normal do sistema, marcada `via: 'hub'`.
 *
 * HUB_ONLY=true so vale com o segredo preenchido: sem ele nao ha porta de
 * entrada e ligar a trava trancaria todo mundo do lado de fora. Nao existe
 * excecao (master, admin ou lista de e-mails): com a trava ligada, todo acesso
 * passa pelo Hub.
 */

/** Id do card "Cancelamento Agil - Cobranca Sebratel" na tabela `apps` do Hub. */
export const DEFAULT_HUB_APP_ID = '9b699518-72e3-4733-9380-2753feecff5d';

export const DEFAULT_HUB_URL = 'https://hub-apps.sebratel.net.br';

export type HubSsoConfig = {
  /** Segredo compartilhado com o Hub; vazio = entrada pelo Hub desligada. */
  secret: string;
  appId: string;
  /** Entrada pelo Hub disponivel (segredo e app preenchidos). */
  enabled: boolean;
  /** Trava "so pelo Hub" valendo de fato (HUB_ONLY=true E entrada ligada). */
  hubOnly: boolean;
  hubUrl: string;
};

function parseHubUrl(value: string | undefined): string {
  const raw = value?.trim() ?? '';

  return /^https:\/\/[^\s"'<>]+$/i.test(raw) ? raw : DEFAULT_HUB_URL;
}

/** Le a configuracao a cada chamada: o env chega em runtime pelo compose. */
export function getHubSsoConfig(
  env: NodeJS.ProcessEnv = process.env,
): HubSsoConfig {
  const secret = env.HUB_SSO_SECRET?.trim() ?? '';
  const appId = env.HUB_APP_ID?.trim() || DEFAULT_HUB_APP_ID;
  const enabled = secret.length > 0 && appId.length > 0;
  const hubOnlyRequested = env.HUB_ONLY?.trim().toLowerCase() === 'true';

  return {
    secret,
    appId,
    enabled,
    hubOnly: enabled && hubOnlyRequested,
    hubUrl: parseHubUrl(env.HUB_URL),
  };
}

/**
 * Avisos de configuracao para o log do boot (nunca imprime o segredo).
 */
export function describeHubSsoWarnings(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const config = getHubSsoConfig(env);
  const warnings: string[] = [];

  if (env.HUB_ONLY?.trim().toLowerCase() === 'true' && !config.enabled) {
    warnings.push(
      'HUB_ONLY=true ignorado: HUB_SSO_SECRET vazio (sem entrada pelo Hub a trava trancaria todos).',
    );
  }

  if (config.enabled && config.secret === env.JWT_SECRET?.trim()) {
    warnings.push(
      'HUB_SSO_SECRET igual ao JWT_SECRET: use segredos diferentes para o Hub e para a sessao.',
    );
  }

  return warnings;
}
