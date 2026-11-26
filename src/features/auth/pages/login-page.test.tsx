import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetHubAuthState,
  setHubAuthConfig,
  setHubError,
} from '@/features/auth/hub/hub-auth-state';
import LoginPage from '@/features/auth/pages/login-page';
import { renderWithProviders } from '@/test/test-utils';

describe('LoginPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('renderiza a tela de acesso corporativo', () => {
    renderWithProviders(<LoginPage />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Acessar plataforma' }),
    ).toBeInTheDocument();
    expect(screen.getByText('@sebratel.com.br')).toBeInTheDocument();
  });

  it('com HUB_ONLY mostra so a saida para o Hub, sem outro login', () => {
    setHubAuthConfig({
      hubSso: true,
      hubOnly: true,
      hubUrl: 'https://hub-apps.sebratel.net.br',
    });

    try {
      renderWithProviders(<LoginPage />);

      expect(
        screen.getByRole('heading', { level: 1, name: 'Acesse pelo Hub Apps' }),
      ).toBeInTheDocument();
      const link = screen.getByRole('link', { name: 'Abrir o Hub Apps' });
      expect(link).toHaveAttribute('target', '_top');
      expect(link).toHaveAttribute('href', 'https://hub-apps.sebratel.net.br');
      expect(screen.queryByText(/Google/i)).not.toBeInTheDocument();
      expect(screen.queryByText('@sebratel.com.br')).not.toBeInTheDocument();
    } finally {
      resetHubAuthState();
    }
  });

  it('mostra o motivo da entrada pelo Hub que falhou', () => {
    setHubError('Este acesso do Hub já foi usado.');

    try {
      renderWithProviders(<LoginPage />);

      expect(
        screen.getByText('Este acesso do Hub já foi usado.'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { level: 1, name: 'Acesse pelo Hub Apps' }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'Abrir o Hub Apps' }),
      ).toBeInTheDocument();
    } finally {
      resetHubAuthState();
    }
  });

  it('nao exibe contas ficticias quando Google nao esta configurado', () => {
    renderWithProviders(<LoginPage />);

    expect(screen.queryByText('Paulo Nogueira')).not.toBeInTheDocument();
    expect(screen.queryByText('collection@ger.local')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Login Google nao configurado/i),
    ).toBeInTheDocument();
  });
});
