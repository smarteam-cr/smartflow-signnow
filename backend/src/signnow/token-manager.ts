import type { Redis as IORedis } from "ioredis";
import { Provider } from "@prisma/client";
import { getConnection, saveConnection } from "../connections/connections-repo.js";
import { withRefreshLock } from "../connections/refresh-lock.js";
import type { SignNowOAuthResult } from "./signnow-auth.js";

export interface EnsureTokenDeps {
  tenantId: string;
  redis: IORedis;
  /** Hace el refresh grant real. Inyectado para testear sin red. */
  refresh: (refreshToken: string) => Promise<SignNowOAuthResult>;
  /** Margen antes de expirar para refrescar proactivamente (ms). Default 5 min. */
  skewMs?: number;
  /** Forzar refresh aunque parezca vigente (p. ej. tras un 401). Default false. */
  forceRefresh?: boolean;
}

function isStillValid(expiresAt: Date | null, skewMs: number): boolean {
  return expiresAt !== null && expiresAt.getTime() - Date.now() > skewMs;
}

/**
 * Devuelve un access token de SignNow vigente para el tenant, refrescando de
 * forma proactiva si está por vencer. El refresh se serializa por tenant con un
 * lock en Redis (refresh token de un solo uso), re-leyendo dentro del lock para
 * no refrescar dos veces si otro proceso ya lo hizo.
 */
export async function ensureSignNowAccessToken(deps: EnsureTokenDeps): Promise<string> {
  const skewMs = deps.skewMs ?? 5 * 60 * 1000;

  const conn = await getConnection(deps.tenantId, Provider.SIGNNOW);
  if (!conn) {
    throw new Error(
      `No hay conexión SignNow para el tenant ${deps.tenantId}. Ejecuta el bootstrap primero.`
    );
  }
  if (!deps.forceRefresh && isStillValid(conn.expiresAt, skewMs)) {
    return conn.accessToken;
  }

  return withRefreshLock(deps.redis, deps.tenantId, async () => {
    // Re-leer dentro del lock: otro proceso pudo haber refrescado ya.
    const fresh = await getConnection(deps.tenantId, Provider.SIGNNOW);
    if (!fresh) {
      throw new Error(`Conexión SignNow desapareció para el tenant ${deps.tenantId}`);
    }
    // Si otro proceso ya refrescó mientras esperábamos el lock, el refresh token
    // habrá cambiado: usar ese access token nuevo en vez de refrescar de nuevo
    // (evita un refresh redundante; el lock ya impide refrescos simultáneos).
    if (fresh.refreshToken !== conn.refreshToken) {
      return fresh.accessToken;
    }
    if (!deps.forceRefresh && isStillValid(fresh.expiresAt, skewMs)) {
      return fresh.accessToken;
    }
    if (!fresh.refreshToken) {
      throw new Error(
        `No hay refresh token para el tenant ${deps.tenantId}; re-autenticar la cuenta SignNow.`
      );
    }

    const result = await deps.refresh(fresh.refreshToken);
    await saveConnection(deps.tenantId, Provider.SIGNNOW, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken ?? fresh.refreshToken,
      expiresAt: result.expiresAt,
      scopes: result.scope,
    });
    return result.accessToken;
  });
}
