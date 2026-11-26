import type { RoleCode } from '@/modules/auth/constants/role-codes.constants';

export type AuthUserResponse = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  roles: RoleCode[];
};

export type AuthTokensResponse = {
  accessToken: string;
  refreshToken: string;
};

export type LoginResponse = AuthTokensResponse & {
  user: AuthUserResponse;
};

export type RefreshResponse = AuthTokensResponse;

export type LogoutResponse = {
  success: true;
};

/** Configuracao publica do login (GET /auth/config). Nunca leva segredo. */
export type AuthConfigResponse = {
  /** Entrada pelo Hub Apps disponivel. */
  hubSso: boolean;
  /** Trava "so pelo Hub" valendo: nenhum outro login e aceito. */
  hubOnly: boolean;
  hubUrl: string;
};
