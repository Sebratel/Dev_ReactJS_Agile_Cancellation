/** `HUB_ONLY` = a API só aceita sessão aberta pelo Hub Apps. */
export type UnauthorizedReason = 'HUB_ONLY';

let accessTokenGetter: () => string | null = () => null;
let refreshTokenGetter: () => string | null = () => null;
let sessionTokensUpdater:
  | ((tokens: { accessToken: string; refreshToken: string }) => void)
  | null = null;
let unauthorizedHandler: ((reason?: UnauthorizedReason) => void) | null = null;

export function setAccessTokenGetter(getter: () => string | null) {
  accessTokenGetter = getter;
}

export function setRefreshTokenGetter(getter: () => string | null) {
  refreshTokenGetter = getter;
}

export function setSessionTokensUpdater(
  updater: (tokens: { accessToken: string; refreshToken: string }) => void,
) {
  sessionTokensUpdater = updater;
}

export function getAccessToken() {
  return accessTokenGetter();
}

export function getRefreshToken() {
  return refreshTokenGetter();
}

export function updateSessionTokens(tokens: {
  accessToken: string;
  refreshToken: string;
}) {
  sessionTokensUpdater?.(tokens);
}

export function setUnauthorizedHandler(
  handler: (reason?: UnauthorizedReason) => void,
) {
  unauthorizedHandler = handler;
}

export function notifyUnauthorized(reason?: UnauthorizedReason) {
  if (reason) {
    unauthorizedHandler?.(reason);
    return;
  }

  unauthorizedHandler?.();
}
