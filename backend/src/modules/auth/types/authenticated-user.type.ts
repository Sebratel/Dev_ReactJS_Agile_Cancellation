import type { RoleCode } from '@/modules/auth/constants/role-codes.constants';

export type AuthenticatedUser = {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  roles: RoleCode[];
};

/** Origem da sessao: `hub` = trocada pelo token do Hub Apps (POST /auth/hub). */
export type SessionOrigin = 'hub';

export type JwtPayload = {
  sub: string;
  email: string;
  roles: RoleCode[];
  devSession?: true;
  via?: SessionOrigin;
};
