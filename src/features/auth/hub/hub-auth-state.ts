import { useSyncExternalStore } from 'react';

/**
 * Estado da entrada pelo Hub Apps no navegador: o que a API informou em
 * GET /auth/config e o motivo da última entrada pelo Hub que falhou.
 *
 * Só controla a tela: quem recusa outro login e sessão fora do Hub é a API.
 * O segredo do Hub nunca chega aqui.
 */

export const DEFAULT_HUB_URL = 'https://hub-apps.sebratel.net.br';

export type HubAuthConfig = {
  /** Entrada pelo Hub disponível na API. */
  hubSso: boolean;
  /** Trava "só pelo Hub" valendo: a tela de login só aponta para o Hub. */
  hubOnly: boolean;
  hubUrl: string;
};

export type HubAuthState = HubAuthConfig & {
  /** Motivo da última entrada pelo Hub que falhou (token vencido, já usado...). */
  hubError: string | null;
};

const initialState: HubAuthState = {
  hubSso: false,
  hubOnly: false,
  hubUrl: DEFAULT_HUB_URL,
  hubError: null,
};

let state: HubAuthState = initialState;
const listeners = new Set<() => void>();

function emit(next: HubAuthState) {
  state = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Só aceita endereço https para o botão "Abrir o Hub Apps". */
function safeHubUrl(value: unknown): string {
  return typeof value === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(value)
    ? value
    : DEFAULT_HUB_URL;
}

export function getHubAuthState(): HubAuthState {
  return state;
}

export function setHubAuthConfig(config: Partial<HubAuthConfig>) {
  emit({
    ...state,
    hubSso: config.hubSso === true,
    hubOnly: config.hubOnly === true,
    hubUrl: safeHubUrl(config.hubUrl),
  });
}

/** A API respondeu `HUB_ONLY`: daqui em diante a tela só aponta para o Hub. */
export function markHubOnly() {
  if (!state.hubOnly) {
    emit({ ...state, hubSso: true, hubOnly: true });
  }
}

export function setHubError(message: string | null) {
  emit({ ...state, hubError: message });
}

/** Só para os testes. */
export function resetHubAuthState() {
  emit(initialState);
}

export function useHubAuthState(): HubAuthState {
  return useSyncExternalStore(subscribe, getHubAuthState, getHubAuthState);
}
