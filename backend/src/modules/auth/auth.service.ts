import { HttpStatus, Inject, Injectable, Optional } from '@nestjs/common';
import { isDevLoginEnabled } from '@/modules/auth/utils/dev-login.util';
import { JwtService } from '@nestjs/jwt';
import { AuditAction, UserStatus } from '@prisma/client';
import { MOCK_AUTH_USER_DEFINITIONS } from '@/modules/auth/mocks/mock-auth-users';
import {
  AUTH_REPOSITORY,
  GOOGLE_TOKEN_VERIFIER,
} from '@/common/data-source/data-source.constants';
import { AppException } from '@/common/exceptions/app.exception';
import { createApiResponse } from '@/common/responses/api-response';
import { getHubSsoConfig } from '@/config/hub-sso.config';
import { AuditService } from '@/modules/audit/audit.service';
import type { GoogleLoginDto } from '@/modules/auth/dto/google-login.dto';
import type { HubLoginDto } from '@/modules/auth/dto/hub-login.dto';
import type { LogoutDto } from '@/modules/auth/dto/logout.dto';
import type { RefreshTokenDto } from '@/modules/auth/dto/refresh-token.dto';
import type {
  AuthConfigResponse,
  AuthUserResponse,
  LoginResponse,
  LogoutResponse,
  RefreshResponse,
} from '@/modules/auth/dto/auth.response';
import { HubTokenUsageStore } from '@/modules/auth/hub/hub-token-usage.store';
import {
  HubTokenError,
  type HubIdentity,
  verifyHubToken,
} from '@/modules/auth/hub/hub-token.verifier';
import type { AuthRepository } from '@/modules/auth/repositories/auth.repository';
import type { GoogleTokenVerifier } from '@/modules/auth/services/google-token-verifier';
import type {
  AuthenticatedUser,
  JwtPayload,
  SessionOrigin,
} from '@/modules/auth/types/authenticated-user.type';
import {
  generateRefreshToken,
  hashRefreshToken,
  parseRefreshToken,
  verifyRefreshToken,
} from '@/modules/auth/utils/refresh-token.util';

/**
 * Sessao aberta pelo Hub Apps: so o access token, sem refresh token. Vive no
 * sessionStorage do quadro do Hub; quando vence, o "Recarregar" do Hub emite
 * um token novo. Papel e status sao relidos do banco a cada requisicao.
 */
export const HUB_SESSION_EXPIRES_IN = '8h';

export const HUB_ONLY_ERROR_CODE = 'HUB_ONLY';

const HUB_ONLY_MESSAGE =
  'Acesse pelo Hub Apps. O acesso direto a este sistema está desligado.';

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_REPOSITORY)
    private readonly authRepository: AuthRepository,
    @Inject(GOOGLE_TOKEN_VERIFIER)
    private readonly googleTokenVerifier: GoogleTokenVerifier,
    private readonly jwtService: JwtService,
    // Opcional: sem o serviço de auditoria (testes), nada é gravado.
    @Optional() private readonly auditService?: AuditService,
    // Uso único do token do Hub (em memória: a API roda um contêiner só).
    @Optional()
    private readonly hubTokenUsage: HubTokenUsageStore = new HubTokenUsageStore(),
  ) {}

  getAuthConfig() {
    const hub = getHubSsoConfig();
    const response: AuthConfigResponse = {
      hubSso: hub.enabled,
      hubOnly: hub.hubOnly,
      hubUrl: hub.hubUrl,
    };

    return createApiResponse(response);
  }

  /**
   * Troca o token de lançamento do Hub (HS256, 5 min, uso único) pela sessão
   * do sistema. O usuário precisa estar cadastrado e ativo, como no login
   * Google; os papéis vêm do banco, nunca do token.
   */
  async loginWithHub(dto: HubLoginDto) {
    const hub = getHubSsoConfig();

    if (!hub.enabled) {
      throw new AppException(
        'A entrada pelo Hub Apps não está configurada neste servidor.',
        HttpStatus.SERVICE_UNAVAILABLE,
        { code: 'HUB_SSO_DISABLED' },
      );
    }

    let identity: HubIdentity;

    try {
      identity = verifyHubToken(dto.token, hub);
    } catch (error) {
      throw new AppException(
        error instanceof HubTokenError
          ? error.message
          : 'Token do Hub inválido.',
        HttpStatus.UNAUTHORIZED,
        { code: 'HUB_TOKEN_INVALID' },
      );
    }

    if (!this.hubTokenUsage.consume(dto.token, identity.exp)) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: identity.email,
        performedByUserId: null,
        metadata: {
          outcome: 'DENIED',
          reason: 'HUB_TOKEN_REUSED',
          method: 'HUB',
          email: identity.email,
        },
      });
      throw new AppException(
        'Este acesso do Hub já foi usado. Use "Recarregar" no Hub Apps.',
        HttpStatus.UNAUTHORIZED,
        { code: 'HUB_TOKEN_REUSED' },
      );
    }

    const user = await this.authRepository.findByEmail(identity.email);

    if (!user) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: identity.email,
        performedByUserId: null,
        metadata: {
          outcome: 'DENIED',
          reason: 'NOT_REGISTERED',
          method: 'HUB',
          email: identity.email,
        },
      });
      throw new AppException(
        'Seu e-mail não está cadastrado na plataforma. Solicite acesso a um administrador.',
        HttpStatus.FORBIDDEN,
        { code: 'NOT_REGISTERED' },
      );
    }

    if (user.status !== UserStatus.ACTIVE) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: user.id,
        performedByUserId: user.id,
        metadata: {
          outcome: 'DENIED',
          reason: 'INACTIVE',
          method: 'HUB',
          email: identity.email,
        },
      });
      throw new AppException(
        'Usuário inativo ou bloqueado.',
        HttpStatus.UNAUTHORIZED,
        { code: 'INACTIVE' },
      );
    }

    const authenticatedUser = this.toAuthenticatedUser(user);
    const accessToken = await this.createAccessToken(authenticatedUser, 'hub');

    await this.authRepository.updateLastLogin(user.id, new Date());

    if (identity.name && identity.name !== user.name) {
      await this.authRepository.updateGoogleProfile(user.id, {
        name: identity.name,
      });
    }

    await this.recordAccess({
      action: AuditAction.LOGIN,
      entityId: user.id,
      performedByUserId: user.id,
      metadata: { outcome: 'SUCCESS', method: 'HUB' },
    });

    const response: LoginResponse = {
      accessToken,
      // Sessão do Hub não tem refresh: vence em 8 h e o Hub emite outra.
      refreshToken: '',
      user: this.toAuthUserResponse({
        ...authenticatedUser,
        name: identity.name ?? authenticatedUser.name,
      }),
    };

    return createApiResponse(response);
  }

  async devLogin(email: string) {
    this.assertDirectLoginAllowed();

    if (!isDevLoginEnabled()) {
      throw new AppException(
        'Não disponível neste ambiente.',
        HttpStatus.FORBIDDEN,
      );
    }

    // Tenta usuario mock primeiro; se nao encontrar, busca no banco real
    const mockDef = MOCK_AUTH_USER_DEFINITIONS.find(
      (u) => u.email === email && u.status === 'ACTIVE',
    );

    let authenticatedUser: AuthenticatedUser;

    if (mockDef) {
      authenticatedUser = {
        id: mockDef.id,
        email: mockDef.email,
        name: mockDef.name,
        avatarUrl: null,
        roles: mockDef.roleCodes,
      };
    } else {
      const dbUser = await this.authRepository.findByEmail(email);

      if (!dbUser) {
        throw new AppException(
          `Usuário "${email}" não encontrado.`,
          HttpStatus.NOT_FOUND,
        );
      }

      if (dbUser.status !== UserStatus.ACTIVE) {
        throw new AppException(
          'Usuário inativo ou bloqueado.',
          HttpStatus.UNAUTHORIZED,
        );
      }

      authenticatedUser = this.toAuthenticatedUser(dbUser);
    }

    const payload: JwtPayload = {
      sub: authenticatedUser.id,
      email: authenticatedUser.email,
      roles: authenticatedUser.roles,
      devSession: true,
    };

    const accessToken = await this.jwtService.signAsync(payload, {
      expiresIn: '8h',
    });

    if (!mockDef) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: authenticatedUser.id,
        performedByUserId: authenticatedUser.id,
        metadata: { outcome: 'SUCCESS', method: 'DEV' },
      });
    }

    const response: LoginResponse = {
      accessToken,
      refreshToken: `dev:${authenticatedUser.id}`,
      user: this.toAuthUserResponse(authenticatedUser),
    };

    return createApiResponse(response);
  }

  async loginWithGoogle(dto: GoogleLoginDto) {
    this.assertDirectLoginAllowed();

    const googlePayload = await this.googleTokenVerifier.verifyIdToken(
      dto.idToken,
    );

    if (this.isMockGoogleAuthMode()) {
      const dbUser = await this.authRepository
        .findByEmail(googlePayload.email)
        .catch(() => null);

      if (dbUser?.status === UserStatus.ACTIVE) {
        const authenticatedUser = this.toAuthenticatedUser(dbUser);
        const tokens = await this.issueAuthTokens(authenticatedUser);

        return createApiResponse<LoginResponse>({
          ...tokens,
          user: this.toAuthUserResponse(authenticatedUser),
        });
      }

      const mockUser = MOCK_AUTH_USER_DEFINITIONS.find(
        (definition) =>
          definition.email.toLowerCase() === googlePayload.email.toLowerCase(),
      );

      if (!mockUser) {
        throw new AppException(
          'Seu e-mail nÃ£o estÃ¡ cadastrado na plataforma. Solicite acesso a um administrador.',
          HttpStatus.FORBIDDEN,
        );
      }

      if (mockUser.status !== 'ACTIVE') {
        throw new AppException(
          'UsuÃ¡rio inativo ou bloqueado.',
          HttpStatus.UNAUTHORIZED,
        );
      }

      const authenticatedUser: AuthenticatedUser = {
        id: mockUser.id,
        email: mockUser.email,
        name: mockUser.name,
        avatarUrl: null,
        roles: mockUser.roleCodes,
      };

      const payload: JwtPayload = {
        sub: authenticatedUser.id,
        email: authenticatedUser.email,
        roles: authenticatedUser.roles,
        devSession: true,
      };

      const accessToken = await this.jwtService.signAsync(payload, {
        expiresIn: '8h',
      });

      return createApiResponse<LoginResponse>({
        accessToken,
        refreshToken: `dev:${authenticatedUser.id}`,
        user: this.toAuthUserResponse(authenticatedUser),
      });
    }

    const user = await this.authRepository.findByEmail(googlePayload.email);

    if (!user) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: googlePayload.email,
        performedByUserId: null,
        metadata: {
          outcome: 'DENIED',
          reason: 'NOT_REGISTERED',
          method: 'GOOGLE',
          email: googlePayload.email,
        },
      });
      throw new AppException(
        'Seu e-mail não está cadastrado na plataforma. Solicite acesso a um administrador.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (user.status !== UserStatus.ACTIVE) {
      await this.recordAccess({
        action: AuditAction.LOGIN,
        entityId: user.id,
        performedByUserId: user.id,
        metadata: {
          outcome: 'DENIED',
          reason: 'INACTIVE',
          method: 'GOOGLE',
          email: googlePayload.email,
        },
      });
      throw new AppException(
        'Usuário inativo ou bloqueado.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const authenticatedUser = this.toAuthenticatedUser(user);
    const tokens = await this.issueAuthTokens(authenticatedUser);
    const lastLoginAt = new Date();

    await Promise.all([
      this.authRepository.updateLastLogin(user.id, lastLoginAt),
      this.authRepository.updateGoogleProfile(user.id, {
        name: googlePayload.name,
        avatarUrl: googlePayload.picture,
      }),
    ]);

    await this.recordAccess({
      action: AuditAction.LOGIN,
      entityId: user.id,
      performedByUserId: user.id,
      metadata: { outcome: 'SUCCESS', method: 'GOOGLE' },
    });

    const response: LoginResponse = {
      ...tokens,
      user: this.toAuthUserResponse({
        ...authenticatedUser,
        name: googlePayload.name,
        avatarUrl: googlePayload.picture ?? authenticatedUser.avatarUrl,
      }),
    };

    return createApiResponse(response);
  }

  async refresh(dto: RefreshTokenDto) {
    // Sessão do Hub não tem refresh token: com a trava ligada, todo refresh é
    // de uma sessão que não veio do Hub (Google, dev) e deixa de valer.
    if (getHubSsoConfig().hubOnly) {
      throw this.hubOnlyException(HttpStatus.UNAUTHORIZED);
    }

    if (dto.refreshToken.startsWith('dev:') && isDevLoginEnabled()) {
      const userId = dto.refreshToken.slice(4);

      const mockUser = MOCK_AUTH_USER_DEFINITIONS.find(
        (u) => u.id === userId && u.status === 'ACTIVE',
      );

      const devUser: AuthenticatedUser | null = mockUser
        ? {
            id: mockUser.id,
            email: mockUser.email,
            name: mockUser.name,
            avatarUrl: null,
            roles: mockUser.roleCodes,
          }
        : await this.authRepository
            .findById(userId)
            .then((u) =>
              u && u.status === UserStatus.ACTIVE
                ? this.toAuthenticatedUser(u)
                : null,
            );

      if (devUser) {
        const payload: JwtPayload = {
          sub: devUser.id,
          email: devUser.email,
          roles: devUser.roles,
          devSession: true,
        };
        const accessToken = await this.jwtService.signAsync(payload, {
          expiresIn: '8h',
        });
        return createApiResponse<RefreshResponse>({
          accessToken,
          refreshToken: dto.refreshToken,
        });
      }
    }

    const authenticatedUser = await this.validateRefreshToken(dto.refreshToken);

    if (!authenticatedUser) {
      throw new AppException(
        'Refresh token inválido ou expirado.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    const tokens = await this.issueAuthTokens(authenticatedUser);
    const response: RefreshResponse = tokens;

    return createApiResponse(response);
  }

  async logout(dto: LogoutDto, authorization?: string) {
    const userId = await this.resolveLogoutUserId(dto, authorization);

    if (userId) {
      await this.authRepository.updateRefreshTokenHash(userId, null);
      await this.recordAccess({
        action: AuditAction.LOGOUT,
        entityId: userId,
        performedByUserId: userId,
        metadata: { outcome: 'SUCCESS' },
      });
    }

    const response: LogoutResponse = { success: true };
    return createApiResponse(response);
  }

  me(user: AuthenticatedUser) {
    return createApiResponse(this.toAuthUserResponse(user));
  }

  async validateJwtPayload(
    payload: JwtPayload,
  ): Promise<AuthenticatedUser | null> {
    // O token de lançamento do Hub (tem appId) nunca vale como sessão, mesmo
    // que alguém configure o mesmo segredo nos dois lados.
    if ('appId' in payload) {
      return null;
    }

    // Só pelo Hub, sem exceção (nem ADMIN): sessão Google/dev — inclusive as
    // emitidas antes de a trava ser ligada — para de valer.
    if (getHubSsoConfig().hubOnly && payload.via !== 'hub') {
      throw this.hubOnlyException(HttpStatus.UNAUTHORIZED);
    }

    if (payload.devSession && isDevLoginEnabled()) {
      const dbUser = await this.authRepository
        .findByEmail(payload.email)
        .catch(() => null);

      if (dbUser?.status === UserStatus.ACTIVE) {
        return this.toAuthenticatedUser(dbUser);
      }

      const mockUser = MOCK_AUTH_USER_DEFINITIONS.find(
        (u) => u.id === payload.sub && u.status === 'ACTIVE',
      );
      if (mockUser) {
        return {
          id: mockUser.id,
          email: mockUser.email,
          name: mockUser.name,
          avatarUrl: null,
          roles: mockUser.roleCodes,
        };
      }
      // Usuario real com token dev — cai no lookup normal abaixo
    }

    const user = await this.authRepository.findById(payload.sub);

    if (!user || user.status !== UserStatus.ACTIVE) {
      return null;
    }

    return this.toAuthenticatedUser(user);
  }

  private async issueAuthTokens(user: AuthenticatedUser) {
    const accessToken = await this.createAccessToken(user);
    const refreshToken = generateRefreshToken(user.id);
    const refreshTokenHash = await hashRefreshToken(refreshToken);

    await this.authRepository.updateRefreshTokenHash(user.id, refreshTokenHash);

    return {
      accessToken,
      refreshToken,
    };
  }

  private async validateRefreshToken(
    refreshToken: string,
  ): Promise<AuthenticatedUser | null> {
    const parsed = parseRefreshToken(refreshToken);

    if (!parsed) {
      return null;
    }

    const user = await this.authRepository.findById(parsed.userId);

    if (!user || user.status !== UserStatus.ACTIVE || !user.refreshTokenHash) {
      return null;
    }

    const isValid = await verifyRefreshToken(
      user.refreshTokenHash,
      refreshToken,
    );

    if (!isValid) {
      return null;
    }

    return this.toAuthenticatedUser(user);
  }

  // Acesso (login/logout) na auditoria. A renovação automática da sessão
  // (refresh) NÃO é registrada: acontece o tempo todo.
  private async recordAccess(input: {
    action: AuditAction;
    entityId: string;
    performedByUserId: string | null;
    metadata: Record<string, string>;
  }) {
    await this.auditService?.record({
      action: input.action,
      entityType: 'AUTH',
      entityId: input.entityId,
      performedByUserId: input.performedByUserId,
      metadata: input.metadata,
    });
  }

  private async resolveLogoutUserId(
    dto: LogoutDto,
    authorization?: string,
  ): Promise<string | null> {
    if (dto.refreshToken) {
      const authenticatedUser = await this.validateRefreshToken(
        dto.refreshToken,
      );

      if (authenticatedUser) {
        return authenticatedUser.id;
      }
    }

    if (authorization?.startsWith('Bearer ')) {
      const accessToken = authorization.slice('Bearer '.length).trim();

      try {
        const payload =
          await this.jwtService.verifyAsync<JwtPayload>(accessToken);
        return payload.sub;
      } catch {
        return null;
      }
    }

    return null;
  }

  private async createAccessToken(
    user: AuthenticatedUser,
    via?: SessionOrigin,
  ): Promise<string> {
    const payload: JwtPayload = {
      sub: user.id,
      email: user.email,
      roles: user.roles,
    };

    if (via) {
      payload.via = via;
      return this.jwtService.signAsync(payload, {
        expiresIn: HUB_SESSION_EXPIRES_IN,
      });
    }

    return this.jwtService.signAsync(payload);
  }

  /** Login direto (Google, dev) recusado quando a trava "só pelo Hub" vale. */
  private assertDirectLoginAllowed() {
    if (getHubSsoConfig().hubOnly) {
      throw this.hubOnlyException(HttpStatus.FORBIDDEN);
    }
  }

  private hubOnlyException(status: HttpStatus) {
    return new AppException(HUB_ONLY_MESSAGE, status, {
      code: HUB_ONLY_ERROR_CODE,
    });
  }

  private toAuthenticatedUser(user: {
    id: string;
    email: string;
    name: string;
    avatarUrl: string | null;
    roles: AuthenticatedUser['roles'];
  }): AuthenticatedUser {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      roles: user.roles,
    };
  }

  private toAuthUserResponse(user: AuthenticatedUser): AuthUserResponse {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
      roles: user.roles,
    };
  }

  // Mock so existe com a lista de permissao de dev (ver dev-login.util).
  private isMockGoogleAuthMode(): boolean {
    return isDevLoginEnabled() && process.env.GOOGLE_AUTH_MODE === 'mock';
  }
}
