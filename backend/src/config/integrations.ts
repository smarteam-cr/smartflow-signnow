/**
 * Config de integraciones externas (SignNow/HubSpot). Lee de `process.env` por
 * defecto, pero acepta un `source` inyectado para tests deterministas.
 * Estas variables NO viven en el EnvSchema del backend (config/env.ts): son
 * opcionales para el server/worker y solo las exige el comando `verify`.
 */
export interface SignNowConfig {
  baseUrl: string;
  basicAuth: string;
  username: string;
  password: string;
}

export interface HubSpotConfig {
  baseUrl: string;
  token: string;
  dealId: string;
}

function requireVars<K extends string>(
  vars: Record<K, string | undefined>
): Record<K, string> {
  const missing = (Object.keys(vars) as K[]).filter((k) => vars[k] == null || vars[k] === "");
  if (missing.length > 0) {
    throw new Error(
      `Faltan variables de entorno para esta operación: ${missing.join(", ")}. ` +
        `Agrégalas a tu .env (ver .env.example).`
    );
  }
  return vars as Record<K, string>;
}

export function requireSignNowConfig(
  source: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): SignNowConfig {
  const v = requireVars({
    SIGNNOW_API_BASE: source.SIGNNOW_API_BASE,
    SIGNNOW_BASIC_AUTH_TOKEN: source.SIGNNOW_BASIC_AUTH_TOKEN,
    SIGNNOW_DEMO_USERNAME: source.SIGNNOW_DEMO_USERNAME,
    SIGNNOW_DEMO_PASSWORD: source.SIGNNOW_DEMO_PASSWORD,
  });
  // OJO: contiene credenciales — nunca loguear este objeto.
  return {
    baseUrl: v.SIGNNOW_API_BASE,
    basicAuth: v.SIGNNOW_BASIC_AUTH_TOKEN,
    username: v.SIGNNOW_DEMO_USERNAME,
    password: v.SIGNNOW_DEMO_PASSWORD,
  };
}

export function requireHubSpotConfig(
  source: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): HubSpotConfig {
  const v = requireVars({
    HUBSPOT_API_BASE: source.HUBSPOT_API_BASE,
    HUBSPOT_PRIVATE_APP_TOKEN: source.HUBSPOT_PRIVATE_APP_TOKEN,
    HUBSPOT_DEMO_DEAL_ID: source.HUBSPOT_DEMO_DEAL_ID,
  });
  // OJO: contiene credenciales — nunca loguear este objeto.
  return {
    baseUrl: v.HUBSPOT_API_BASE,
    token: v.HUBSPOT_PRIVATE_APP_TOKEN,
    dealId: v.HUBSPOT_DEMO_DEAL_ID,
  };
}
