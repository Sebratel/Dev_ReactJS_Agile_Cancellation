import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authStorageKey } from '@/features/auth/auth.constants';
import {
  clearDirectLoginSession,
  clearStoredSession,
  persistSession,
  readStoredSession,
} from '@/features/auth/auth.storage';
import {
  resetHubAuthState,
  setHubAuthConfig,
} from '@/features/auth/hub/hub-auth-state';
import { createMockSession } from '@/test/auth-test-utils';

describe('auth.storage', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    resetHubAuthState();
  });

  afterEach(() => {
    resetHubAuthState();
  });

  it('sessao do Hub vai para o sessionStorage (vale so no quadro)', () => {
    persistSession({ ...createMockSession(), via: 'hub' });

    expect(window.sessionStorage.getItem(authStorageKey)).not.toBeNull();
    expect(window.localStorage.getItem(authStorageKey)).toBeNull();
    expect(readStoredSession()?.via).toBe('hub');
  });

  it('login direto continua no localStorage quando a trava esta desligada', () => {
    persistSession(createMockSession());

    expect(window.localStorage.getItem(authStorageKey)).not.toBeNull();
    expect(readStoredSession()?.user.email).toBe('admin@ger.local');
  });

  it('com HUB_ONLY a sessao do login direto e ignorada', () => {
    persistSession(createMockSession());
    setHubAuthConfig({ hubSso: true, hubOnly: true });

    expect(readStoredSession()).toBeNull();
  });

  it('a sessao do Hub tem prioridade sobre a do login direto', () => {
    persistSession(createMockSession());
    persistSession({
      ...createMockSession({
        user: {
          id: 'user-hub',
          name: 'Pessoa do Hub',
          email: 'pessoa@sebratel.com.br',
          roles: ['VIEWER'],
          role: 'VIEWER',
        },
      }),
      via: 'hub',
    });

    expect(readStoredSession()?.user.id).toBe('user-hub');
  });

  it('limpa as duas sessoes e descarta JSON quebrado', () => {
    persistSession(createMockSession());
    persistSession({ ...createMockSession(), via: 'hub' });
    clearDirectLoginSession();
    expect(window.localStorage.getItem(authStorageKey)).toBeNull();
    expect(window.sessionStorage.getItem(authStorageKey)).not.toBeNull();

    clearStoredSession();
    expect(window.sessionStorage.getItem(authStorageKey)).toBeNull();

    window.sessionStorage.setItem(authStorageKey, '{quebrado');
    expect(readStoredSession()).toBeNull();
    expect(window.sessionStorage.getItem(authStorageKey)).toBeNull();
  });
});
