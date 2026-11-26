import { authStorageKey } from '@/features/auth/auth.constants';
import { getHubAuthState } from '@/features/auth/hub/hub-auth-state';
import { type AuthSession } from '@/types/auth';

// Sessão do Hub Apps no sessionStorage: vale só para o quadro do Hub (some com
// a aba e não passa para uma aba solta). O login Google antigo segue no
// localStorage; com a trava "só pelo Hub" ele é ignorado e apagado.

function getStorage(kind: 'local' | 'session'): Storage | null {
  if (typeof window === 'undefined') {
    return null;
  }

  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function readFrom(storage: Storage | null): AuthSession | null {
  if (!storage) {
    return null;
  }

  const rawValue = storage.getItem(authStorageKey);

  if (!rawValue) {
    return null;
  }

  try {
    return JSON.parse(rawValue) as AuthSession;
  } catch {
    storage.removeItem(authStorageKey);
    return null;
  }
}

export function readStoredSession(): AuthSession | null {
  const hubSession = readFrom(getStorage('session'));

  if (hubSession) {
    return hubSession;
  }

  if (getHubAuthState().hubOnly) {
    return null;
  }

  return readFrom(getStorage('local'));
}

export function persistSession(session: AuthSession) {
  const target = getStorage(session.via === 'hub' ? 'session' : 'local');

  if (!target) {
    return;
  }

  target.setItem(authStorageKey, JSON.stringify(session));
}

export function clearStoredSession() {
  getStorage('session')?.removeItem(authStorageKey);
  getStorage('local')?.removeItem(authStorageKey);
}

/** Apaga só a sessão do login direto (localStorage), que o Hub não aceita. */
export function clearDirectLoginSession() {
  getStorage('local')?.removeItem(authStorageKey);
}
