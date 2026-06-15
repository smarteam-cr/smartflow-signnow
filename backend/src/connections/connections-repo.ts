import { Provider } from "@prisma/client";
import { withTenant } from "../db/tenant-context.js";
import { encryptToken, decryptToken } from "../crypto/token-cipher.js";

export interface ConnectionTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string | null;
}

/** Guarda (upsert) los tokens cifrados de un proveedor para un tenant. */
export async function saveConnection(
  tenantId: string,
  provider: Provider,
  tokens: ConnectionTokens
): Promise<void> {
  const accessTokenEnc = encryptToken(tokens.accessToken);
  const refreshTokenEnc = tokens.refreshToken != null ? encryptToken(tokens.refreshToken) : null;

  await withTenant(tenantId, (tx) =>
    tx.connection.upsert({
      where: { tenantId_provider: { tenantId, provider } },
      create: {
        tenantId,
        provider,
        accessTokenEnc,
        refreshTokenEnc,
        expiresAt: tokens.expiresAt,
        scopes: tokens.scopes,
      },
      update: {
        accessTokenEnc,
        refreshTokenEnc,
        expiresAt: tokens.expiresAt,
        scopes: tokens.scopes,
      },
    })
  );
}

/** Lee y descifra los tokens de un proveedor para un tenant. Null si no existe. */
export async function getConnection(
  tenantId: string,
  provider: Provider
): Promise<ConnectionTokens | null> {
  const row = await withTenant(tenantId, (tx) =>
    tx.connection.findUnique({
      where: { tenantId_provider: { tenantId, provider } },
    })
  );
  if (!row || !row.accessTokenEnc) return null;
  return {
    accessToken: decryptToken(row.accessTokenEnc),
    refreshToken: row.refreshTokenEnc ? decryptToken(row.refreshTokenEnc) : null,
    expiresAt: row.expiresAt,
    scopes: row.scopes,
  };
}
