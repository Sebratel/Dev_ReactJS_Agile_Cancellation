import { fetchAuthConfig, loginWithHub } from '@/features/auth/auth.service';
import {
  clearDirectLoginSession,
  clearStoredSession,
  persistSession,
} from '@/features/auth/auth.storage';
import {
  getHubAuthState,
  setHubAuthConfig,
  setHubError,
} from '@/features/auth/hub/hub-auth-state';
import { ApiError } from '@/services/api/api-error';

/**
 * Entrada pelo Hub Apps. O Hub abre este sistema num iframe com
 * `?sso_token=<jwt de 5 min>`; aqui o token sai da URL e é trocado na API
 * (POST /auth/hub) pela sessão, ANTES de o React montar — assim o guarda de
 * rota já encontra a sessão e não manda para o login.
 */

export const SSO_TOKEN_PARAM = 'sso_token';

const NOT_FRAMED_MESSAGE =
  'Este sistema abre só dentro do Hub Apps. Entre no Hub e clique no aplicativo.';

/**
 * Tira o `sso_token` da barra de endereço (antes de tudo) e o devolve: ele não
 * fica no histórico nem vai junto quando alguém copia o link.
 */
export function takeSsoTokenFromUrl(): string | null {
  const url = new URL(window.location.href);
  const token = url.searchParams.get(SSO_TOKEN_PARAM);

  if (!url.searchParams.has(SSO_TOKEN_PARAM)) {
    return null;
  }

  url.searchParams.delete(SSO_TOKEN_PARAM);
  window.history.replaceState(
    window.history.state,
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );

  return token && token.trim() !== '' ? token.trim() : null;
}

/** Está dentro de um quadro (o Hub)? Na dúvida (topo inacessível), sim. */
export function isFramed(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

async function loadAuthConfig() {
  try {
    setHubAuthConfig(await fetchAuthConfig());
  } catch {
    // Sem a config, a tela segue o padrão; a API continua recusando o que
    // não pode (e o cliente HTTP liga a tela do Hub ao receber HUB_ONLY).
  }
}

async function runEnterFromHub(): Promise<void> {
  const token = takeSsoTokenFromUrl();

  await loadAuthConfig();

  if (getHubAuthState().hubOnly) {
    // Sessão do login direto não vale mais: nem tenta usar.
    clearDirectLoginSession();

    // Só dentro do quadro do Hub: numa aba solta, nada de sessão.
    if (!isFramed()) {
      clearStoredSession();
      if (token) {
        setHubError(NOT_FRAMED_MESSAGE);
      }
      return;
    }
  }

  if (!token) {
    return;
  }

  try {
    const session = await loginWithHub(token);
    clearStoredSession();
    persistSession(session);
    setHubError(null);
  } catch (error) {
    // Um token novo foi apresentado: a sessão anterior deste quadro não vale
    // mais (pode ser de outra pessoa).
    clearStoredSession();
    setHubError(
      error instanceof ApiError
        ? error.message
        : 'Não foi possível entrar pelo Hub Apps. Use "Recarregar" no Hub.',
    );
  }
}

let entering: Promise<void> | null = null;

/**
 * Roda uma vez por carga da página (protege contra montagem dupla do
 * StrictMode: o token é de uso único e a segunda troca falharia).
 */
export function enterFromHub(): Promise<void> {
  entering ??= runEnterFromHub();
  return entering;
}
