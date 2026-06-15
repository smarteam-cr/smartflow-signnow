import { requestWithRetry, type RetryOptions } from "../http/request.js";

export interface SignNowOAuthResult {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
  scope: string | null;
}

interface SignNowTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

async function postToken(
  baseUrl: string,
  basicAuth: string,
  form: Record<string, string>,
  retry?: RetryOptions
): Promise<SignNowOAuthResult> {
  const res = await requestWithRetry(
    `${baseUrl}/oauth2/token`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${basicAuth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
    },
    retry
  );

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    // Nunca embeber el cuerpo OAuth crudo: podría contener tokens. Truncar + redactar.
    const safe = raw
      .slice(0, 200)
      .replace(/"(access_token|refresh_token)"\s*:\s*"[^"]*"/g, '"$1":"[redacted]"');
    throw new Error(`SignNow OAuth falló (${res.status}): ${safe}`);
  }

  const data = (await res.json()) as SignNowTokenResponse;
  if (typeof data.access_token !== "string" || data.access_token.length === 0) {
    throw new Error("SignNow OAuth: respuesta sin access_token");
  }
  if (typeof data.expires_in !== "number" || !Number.isFinite(data.expires_in)) {
    throw new Error("SignNow OAuth: respuesta sin expires_in válido");
  }
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresAt: new Date(Date.now() + data.expires_in * 1000),
    scope: data.scope ?? null,
  };
}

/** Bootstrap por credenciales de la cuenta (solo para el demo / sandbox). */
export function signnowPasswordGrant(
  params: { baseUrl: string; basicAuth: string; username: string; password: string },
  retry?: RetryOptions
): Promise<SignNowOAuthResult> {
  return postToken(
    params.baseUrl,
    params.basicAuth,
    {
      grant_type: "password",
      username: params.username,
      password: params.password,
      scope: "*",
    },
    retry
  );
}

/** Refresca el access token. El refresh token es de un solo uso → serializar con lock. */
export function signnowRefreshGrant(
  params: { baseUrl: string; basicAuth: string; refreshToken: string },
  retry?: RetryOptions
): Promise<SignNowOAuthResult> {
  // El refresh token es de un solo uso: NO reintentar (un reintento tras enviar
  // bytes podría consumirlo y perder la respuesta) y acotar con timeout para no
  // exceder el TTL del lock de refresh (15s). El caller puede sobreescribir.
  return postToken(
    params.baseUrl,
    params.basicAuth,
    {
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
      scope: "*",
    },
    { retries: 0, timeoutMs: 10_000, ...retry }
  );
}
