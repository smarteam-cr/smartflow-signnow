# Plan 2 — Conexiones (bóveda de tokens) + clientes de API (SignNow/HubSpot) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Que el backend pueda **autenticarse contra SignNow y HubSpot con credenciales reales**, **guardar sus tokens cifrados por tenant** (con RLS), y **leer datos reales** de ambos: listar las plantillas de SignNow y leer un Deal de HubSpot. Cierra con un comando `verify` que es la primera demo end-to-end probable.

**Architecture:** Módulo `connections` = bóveda de tokens con cifrado autenticado AES-256-GCM (master key del `.env`, fuera de la BD) + repositorio que lee/escribe la tabla `connections` siempre bajo `withTenant` (RLS). Clientes delgados (`signnow`, `hubspot`) sobre un helper HTTP con retry/backoff (429/5xx). Auth SignNow por **password grant** para el bootstrap del demo + **refresh grant** serializado por tenant con un **lock distribuido en Redis** (el refresh token de SignNow es de un solo uso). HubSpot usa el token de **app privada** (Bearer fijo). Todo con inyección de dependencias (`fetchImpl`, `sleep`, `redis`, `refresh`) para tests deterministas sin tocar red ni timers reales.

**Tech Stack:** Node 20+ (global `fetch`/`Response`), TypeScript 5 (NodeNext ESM, imports con `.js`), Prisma 6 + PostgreSQL 16 (RLS), ioredis 5, zod 3, Vitest 2, `node:crypto` (AES-256-GCM).

**Referencia:** Spec `docs/superpowers/specs/2026-06-11-hubspot-signnow-mvp-design.md` (§4.2 módulos, §5 cifrado de tokens, §10 multitenancy/refresh-lock). API: `.context/signnow-api-context.md` (§2 OAuth, §5.2 templates) y `.context/hubspot-api-context.md` (§6.1 leer deal, §8.2 app privada).

> **No hay cambios de esquema en este plan.** La tabla `connections` ya existe (Plan 1) con `access_token_enc`, `refresh_token_enc`, `expires_at`, `scopes`, `provider`, `tenant_id`. No se corren migraciones nuevas.

> **Patrón de auth (alcance de este plan):** el flujo *correcto* multitenant de SignNow es `authorization_code` (sin guardar credenciales del cliente). Para esta primera demo, con **un** tenant y cuenta sandbox propia, se usa **password grant** solo para *bootstrappear* los tokens; a partir de ahí el sistema usa los tokens guardados + refresh. El `authorization_code` y su pantalla de consentimiento entran con el onboarding/app pública (fase posterior). El **refresh + lock + bóveda** que se construyen aquí no cambian al saltar a `authorization_code`: cambia solo *cómo se obtiene el primer token*.

---

## Credenciales — paso a paso (qué le vas a pedir al usuario)

> El usuario coloca estos valores **él mismo** en `backend/../.env` (raíz del repo, gitignored). **Nunca** se pegan secretos en el chat ni se commitean. Estas variables son **opcionales** para el resto del backend (el server/worker arrancan sin ellas); solo el comando `verify` las exige y falla con un mensaje claro si faltan.

**SignNow (cuenta developer / sandbox que el usuario ya tiene):**
1. Entrar al **API Dashboard** de SignNow. Usar la app por defecto ("Test App") o crear una.
2. Copiar el **Basic Authorization Token** (el dashboard lo da ya en base64) → `SIGNNOW_BASIC_AUTH_TOKEN`.
3. Cuenta sandbox/eval → `SIGNNOW_API_BASE=https://api-eval.signnow.com`. (Producción sería `https://api.signnow.com` con credenciales de prod — son entornos distintos, los tokens no se comparten.)
4. Email y contraseña de la cuenta SignNow → `SIGNNOW_DEMO_USERNAME` / `SIGNNOW_DEMO_PASSWORD` (solo para el bootstrap por password grant de esta demo).
5. Tener **al menos una plantilla** creada en la cuenta (carpeta *Templates*) para verla en el demo.

**HubSpot (app privada del portal):**
1. Portal HubSpot → **Settings → Integrations → Private Apps → Create a private app**.
2. Scope mínimo para esta demo: `crm.objects.deals.read`. (Los demás scopes del spec §3 se agregan cuando lleguen sus módulos.)
3. Copiar el **access token** del private app → `HUBSPOT_PRIVATE_APP_TOKEN`.
4. `HUBSPOT_API_BASE=https://api.hubapi.com` (o `https://api-eu1.hubapi.com` si el portal es EU — el token no cruza regiones).
5. Tomar el **ID de un Deal real** (de la URL del deal en HubSpot) → `HUBSPOT_DEMO_DEAL_ID`.

El bloque exacto para el `.env` está en la Task 1 (Step 1) y se reitera en la Task 9.

---

## Estructura de archivos (lo que este plan crea)

```
backend/src/
├── config/
│   └── integrations.ts            # requireSignNowConfig / requireHubSpotConfig (lee de process.env)
├── crypto/
│   └── token-cipher.ts            # AES-256-GCM encrypt/decrypt (master key del .env)
├── http/
│   └── request.ts                 # requestWithRetry: fetch + backoff exponencial (429/5xx)
├── connections/
│   ├── connections-repo.ts        # saveConnection / getConnection (cifrado, bajo withTenant)
│   └── refresh-lock.ts            # withRefreshLock: lock distribuido en Redis por tenant
├── signnow/
│   ├── signnow-auth.ts            # signnowPasswordGrant / signnowRefreshGrant
│   ├── token-manager.ts           # ensureSignNowAccessToken (repo + lock + refresh proactivo)
│   └── signnow-client.ts          # SignNowClient: getUser / listTemplates
├── hubspot/
│   └── hubspot-client.ts          # HubSpotClient: getDeal
└── scripts/
    └── verify.ts                  # DEMO CLI: bootstrap conexiones + listar plantillas + leer deal

(+ tests *.test.ts junto a cada archivo, y .env.example actualizado)
```

---

## Task 1: Config de integraciones + plantilla de `.env`

**Files:**
- Create: `backend/src/config/integrations.ts`
- Test: `backend/src/config/integrations.test.ts`
- Modify: `.env.example`

- [ ] **Step 1: Agregar el bloque de variables a `.env.example`** (sin valores; documentación)

Añadir al final de `.env.example`:

```bash

# === Integraciones (Plan 2) — opcionales; solo las exige el comando `verify` ===

# --- SignNow (API app de Smarteam; cuenta developer/sandbox para el demo) ---
# Sandbox: https://api-eval.signnow.com  |  Producción: https://api.signnow.com
SIGNNOW_API_BASE=https://api-eval.signnow.com
# Basic Authorization Token (base64) del API Dashboard de SignNow
SIGNNOW_BASIC_AUTH_TOKEN=
# Credenciales de la cuenta SignNow — SOLO para el bootstrap del demo (password grant)
SIGNNOW_DEMO_USERNAME=
SIGNNOW_DEMO_PASSWORD=

# --- HubSpot (app privada del portal) ---
# US: https://api.hubapi.com  |  EU: https://api-eu1.hubapi.com
HUBSPOT_API_BASE=https://api.hubapi.com
# Access token de la app privada (scope mínimo demo: crm.objects.deals.read)
HUBSPOT_PRIVATE_APP_TOKEN=
# ID de un Deal real del portal para la demo
HUBSPOT_DEMO_DEAL_ID=
```

- [ ] **Step 2: Escribir el test que falla — `backend/src/config/integrations.test.ts`**

```ts
import { describe, it, expect } from "vitest";
import { requireSignNowConfig, requireHubSpotConfig } from "./integrations.js";

const snEnv = {
  SIGNNOW_API_BASE: "https://api-eval.signnow.com",
  SIGNNOW_BASIC_AUTH_TOKEN: "Zm9vOmJhcg==",
  SIGNNOW_DEMO_USERNAME: "user@example.com",
  SIGNNOW_DEMO_PASSWORD: "secret",
};

const hsEnv = {
  HUBSPOT_API_BASE: "https://api.hubapi.com",
  HUBSPOT_PRIVATE_APP_TOKEN: "pat-na1-abc",
  HUBSPOT_DEMO_DEAL_ID: "12345",
};

describe("requireSignNowConfig", () => {
  it("devuelve la config cuando todas las variables están presentes", () => {
    const cfg = requireSignNowConfig(snEnv);
    expect(cfg).toEqual({
      baseUrl: "https://api-eval.signnow.com",
      basicAuth: "Zm9vOmJhcg==",
      username: "user@example.com",
      password: "secret",
    });
  });

  it("lanza listando las variables que faltan", () => {
    expect(() => requireSignNowConfig({})).toThrow(/SIGNNOW_API_BASE/);
  });
});

describe("requireHubSpotConfig", () => {
  it("devuelve la config cuando todas están presentes", () => {
    const cfg = requireHubSpotConfig(hsEnv);
    expect(cfg).toEqual({
      baseUrl: "https://api.hubapi.com",
      token: "pat-na1-abc",
      dealId: "12345",
    });
  });

  it("lanza si falta el token", () => {
    const { HUBSPOT_PRIVATE_APP_TOKEN, ...rest } = hsEnv;
    expect(() => requireHubSpotConfig(rest)).toThrow(/HUBSPOT_PRIVATE_APP_TOKEN/);
  });
});
```

- [ ] **Step 3: Correr el test para verificar que falla**

Run: `cd backend && pnpm exec vitest run src/config/integrations.test.ts`
Expected: FAIL con "Cannot find module './integrations.js'".

- [ ] **Step 4: Implementar `backend/src/config/integrations.ts`**

```ts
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
  const missing = (Object.keys(vars) as K[]).filter((k) => !vars[k]);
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
  return {
    baseUrl: v.HUBSPOT_API_BASE,
    token: v.HUBSPOT_PRIVATE_APP_TOKEN,
    dealId: v.HUBSPOT_DEMO_DEAL_ID,
  };
}
```

- [ ] **Step 5: Correr el test para verificar que pasa**

Run: `cd backend && pnpm exec vitest run src/config/integrations.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 6: Commit**

```bash
git add .env.example backend/src/config/integrations.ts backend/src/config/integrations.test.ts
git commit -m "feat(config): config de integraciones SignNow/HubSpot + plantilla .env"
```

---

## Task 2: Bóveda de tokens — cifrado AES-256-GCM

**Files:**
- Create: `backend/src/crypto/token-cipher.ts`
- Test: `backend/src/crypto/token-cipher.test.ts`

> Cifrado autenticado (AES-256-GCM) con la master key de 32 bytes del `.env` (`TOKEN_ENCRYPTION_KEY`, ya validada en `config/env.ts`). Formato del ciphertext: `base64(iv[12] ‖ authTag[16] ‖ ciphertext)`. Es la forma MVP del "envelope encryption" del spec §5; KMS / DEKs por registro quedan como hardening posterior. Propiedad clave: un dump de la BD sin la key es inútil, y un ciphertext alterado **falla** al descifrar (GCM autentica).

- [ ] **Step 1: Escribir el test que falla — `backend/src/crypto/token-cipher.test.ts`**

```ts
import { describe, it, expect } from "vitest";
import { encryptToken, decryptToken } from "./token-cipher.js";

describe("token-cipher (AES-256-GCM)", () => {
  it("roundtrip: descifrar(cifrar(x)) === x", () => {
    const plain = "refresh-token-abc123";
    const enc = encryptToken(plain);
    expect(enc).not.toBe(plain);
    expect(decryptToken(enc)).toBe(plain);
  });

  it("el ciphertext es distinto en cada cifrado (IV aleatorio)", () => {
    const a = encryptToken("mismo-valor");
    const b = encryptToken("mismo-valor");
    expect(a).not.toBe(b);
    expect(decryptToken(a)).toBe("mismo-valor");
    expect(decryptToken(b)).toBe("mismo-valor");
  });

  it("un ciphertext alterado falla al descifrar (autenticación GCM)", () => {
    const enc = encryptToken("dato-sensible");
    const raw = Buffer.from(enc, "base64");
    raw[raw.length - 1] = raw[raw.length - 1] ^ 0xff; // corrompe el último byte
    const tampered = raw.toString("base64");
    expect(() => decryptToken(tampered)).toThrow();
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/crypto/token-cipher.test.ts`
Expected: FAIL con "Cannot find module './token-cipher.js'".

> Nota: este test no usa la DB, pero corre vía `pnpm test` (carga `.env.test`, que ya tiene un `TOKEN_ENCRYPTION_KEY` válido de 32 bytes).

- [ ] **Step 3: Implementar `backend/src/crypto/token-cipher.ts`**

```ts
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { getEnv } from "../config/env.js";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Master key de 32 bytes, derivada del .env (ya validada en config/env.ts). */
function getKey(): Buffer {
  const key = Buffer.from(getEnv().TOKEN_ENCRYPTION_KEY, "base64");
  if (key.length !== 32) {
    throw new Error("TOKEN_ENCRYPTION_KEY debe decodificar a 32 bytes");
  }
  return key;
}

/** Cifra un string UTF-8 → base64(iv ‖ tag ‖ ciphertext). */
export function encryptToken(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString("base64");
}

/** Descifra base64(iv ‖ tag ‖ ciphertext) → string UTF-8. Lanza si fue alterado. */
export function decryptToken(encoded: string): string {
  const raw = Buffer.from(encoded, "base64");
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = raw.subarray(IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv(ALGORITHM, getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/crypto/token-cipher.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/crypto/token-cipher.ts backend/src/crypto/token-cipher.test.ts
git commit -m "feat(crypto): bóveda de tokens con AES-256-GCM"
```

---

## Task 3: Helper HTTP con retry/backoff

**Files:**
- Create: `backend/src/http/request.ts`
- Test: `backend/src/http/request.test.ts`

> `requestWithRetry` envuelve `fetch` con backoff exponencial ante **429** y **5xx** (y errores de red), porque los rate limits de producción de SignNow no están documentados (`.context` §3) y hay que defenderse. Inyecta `fetchImpl` y `sleep` para tests deterministas (sin red ni timers reales). No lanza por status: devuelve la `Response` y el cliente decide.

- [ ] **Step 1: Escribir el test que falla — `backend/src/http/request.test.ts`**

```ts
import { describe, it, expect, vi } from "vitest";
import { requestWithRetry } from "./request.js";

const noSleep = () => Promise.resolve();

function resp(status: number, body = ""): Response {
  return new Response(body, { status });
}

describe("requestWithRetry", () => {
  it("devuelve de inmediato cuando la respuesta es 200", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reintenta ante 429 y luego tiene éxito", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(resp(429))
      .mockResolvedValueOnce(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("agota los reintentos ante 503 persistente y devuelve la última respuesta", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(resp(503));
    const res = await requestWithRetry(
      "https://x.test/a",
      {},
      { fetchImpl, sleep: noSleep, retries: 2 }
    );
    expect(res.status).toBe(503);
    expect(fetchImpl).toHaveBeenCalledTimes(3); // intento inicial + 2 reintentos
  });

  it("reintenta ante error de red y luego tiene éxito", async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(resp(200, "ok"));
    const res = await requestWithRetry("https://x.test/a", {}, { fetchImpl, sleep: noSleep });
    expect(res.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/http/request.test.ts`
Expected: FAIL con "Cannot find module './request.js'".

- [ ] **Step 3: Implementar `backend/src/http/request.ts`**

```ts
export interface RetryOptions {
  /** Reintentos además del intento inicial. Default 3. */
  retries?: number;
  /** Base del backoff exponencial en ms (delay = baseDelayMs * 2^intento). Default 200. */
  baseDelayMs?: number;
  /** Implementación de fetch (inyectable para tests). Default: global fetch. */
  fetchImpl?: typeof fetch;
  /** Función de espera (inyectable para tests). Default: setTimeout. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * fetch con backoff exponencial ante 429/5xx y errores de red.
 * No lanza por status HTTP: devuelve la Response (el cliente decide qué hacer).
 * Sí relanza el último error de red si se agotan los reintentos.
 */
export async function requestWithRetry(
  url: string,
  init: RequestInit = {},
  opts: RetryOptions = {}
): Promise<Response> {
  const retries = opts.retries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 200;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, init);
      if (!isRetryableStatus(res.status) || attempt === retries) {
        return res;
      }
    } catch (err) {
      lastError = err;
      if (attempt === retries) break;
    }
    await sleep(baseDelayMs * 2 ** attempt);
  }
  throw lastError ?? new Error("requestWithRetry: se agotaron los reintentos");
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/http/request.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/http/request.ts backend/src/http/request.test.ts
git commit -m "feat(http): cliente HTTP con retry/backoff exponencial"
```

---

## Task 4: Repositorio de conexiones (tokens cifrados, bajo RLS)

**Files:**
- Create: `backend/src/connections/connections-repo.ts`
- Test: `backend/src/connections/connections-repo.test.ts`

> Guarda y lee tokens cifrados en `connections`, **siempre bajo `withTenant`** (RLS). `upsert` por `(tenant_id, provider)`. Cifra con la bóveda (Task 2). El test prueba: roundtrip descifrado, que lo persistido en la columna está **cifrado** (≠ plaintext), y aislamiento entre tenants. Requiere Postgres arriba (`docker compose up -d postgres redis`).

- [ ] **Step 1: Escribir el test que falla — `backend/src/connections/connections-repo.test.ts`**

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Provider } from "@prisma/client";
import { prisma } from "../db/client.js";
import { withTenant } from "../db/tenant-context.js";
import { saveConnection, getConnection } from "./connections-repo.js";

describe("connections-repo", () => {
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    const a = await prisma.tenant.create({ data: { name: "Conn Tenant A" } });
    const b = await prisma.tenant.create({ data: { name: "Conn Tenant B" } });
    tenantA = a.id;
    tenantB = b.id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await prisma.$disconnect();
  });

  it("roundtrip: guarda y recupera el token descifrado", async () => {
    await saveConnection(tenantA, Provider.SIGNNOW, {
      accessToken: "access-A",
      refreshToken: "refresh-A",
      expiresAt: new Date("2030-01-01T00:00:00Z"),
      scopes: "*",
    });
    const conn = await getConnection(tenantA, Provider.SIGNNOW);
    expect(conn).not.toBeNull();
    expect(conn!.accessToken).toBe("access-A");
    expect(conn!.refreshToken).toBe("refresh-A");
    expect(conn!.scopes).toBe("*");
  });

  it("lo persistido en la columna está cifrado (≠ plaintext)", async () => {
    await saveConnection(tenantA, Provider.SIGNNOW, {
      accessToken: "plaintext-secreto",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const raw = await withTenant(tenantA, (tx) =>
      tx.connection.findUnique({
        where: { tenantId_provider: { tenantId: tenantA, provider: Provider.SIGNNOW } },
      })
    );
    expect(raw!.accessTokenEnc).not.toBe("plaintext-secreto");
    expect(raw!.accessTokenEnc).toBeTruthy();
  });

  it("upsert: vuelve a guardar el mismo (tenant, provider) sin duplicar", async () => {
    await saveConnection(tenantA, Provider.HUBSPOT, {
      accessToken: "v1",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    await saveConnection(tenantA, Provider.HUBSPOT, {
      accessToken: "v2",
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const conn = await getConnection(tenantA, Provider.HUBSPOT);
    expect(conn!.accessToken).toBe("v2");
  });

  it("aislamiento: el tenant B no ve la conexión del tenant A", async () => {
    const conn = await getConnection(tenantB, Provider.SIGNNOW);
    expect(conn).toBeNull();
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/connections/connections-repo.test.ts`
Expected: FAIL con "Cannot find module './connections-repo.js'".

- [ ] **Step 3: Implementar `backend/src/connections/connections-repo.ts`**

```ts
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
  const refreshTokenEnc = tokens.refreshToken ? encryptToken(tokens.refreshToken) : null;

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
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/connections/connections-repo.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/connections/connections-repo.ts backend/src/connections/connections-repo.test.ts
git commit -m "feat(connections): repositorio de tokens cifrados bajo RLS"
```

---

## Task 5: Lock distribuido de refresh (Redis)

**Files:**
- Create: `backend/src/connections/refresh-lock.ts`
- Test: `backend/src/connections/refresh-lock.test.ts`

> El refresh token de SignNow es **de un solo uso** (`.context` §2.2/§7): dos procesos refrescando a la vez rompen la cadena. `withRefreshLock` serializa por tenant con `SET key val NX PX ttl` + liberación segura por Lua (compare-and-del, solo borra si el token es nuestro). Recibe el cliente Redis por inyección (DI). Requiere Redis arriba.

- [ ] **Step 1: Escribir el test que falla — `backend/src/connections/refresh-lock.test.ts`**

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import IORedis from "ioredis";
import { getEnv } from "../config/env.js";
import { withRefreshLock } from "./refresh-lock.js";

describe("withRefreshLock", () => {
  let redis: IORedis;

  beforeAll(() => {
    redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
  });

  afterAll(async () => {
    await redis.quit();
  });

  it("serializa dos secciones críticas concurrentes sobre el mismo tenant", async () => {
    const tenant = "lock-tenant-1";
    const events: string[] = [];

    async function critical(label: string) {
      return withRefreshLock(redis, tenant, async () => {
        events.push(`${label}-start`);
        await new Promise((r) => setTimeout(r, 50));
        events.push(`${label}-end`);
      });
    }

    await Promise.all([critical("A"), critical("B")]);

    // No deben intercalarse: cada start va seguido de su propio end.
    expect(events).toHaveLength(4);
    expect(events[0].endsWith("-start")).toBe(true);
    expect(events[1]).toBe(events[0].replace("-start", "-end"));
    expect(events[2].endsWith("-start")).toBe(true);
    expect(events[3]).toBe(events[2].replace("-start", "-end"));
  });

  it("devuelve el valor de la función y libera el lock", async () => {
    const tenant = "lock-tenant-2";
    const result = await withRefreshLock(redis, tenant, async () => 42);
    expect(result).toBe(42);
    // El lock quedó libre: una segunda adquisición funciona.
    const again = await withRefreshLock(redis, tenant, async () => "ok");
    expect(again).toBe("ok");
  });

  it("libera el lock aunque la función lance", async () => {
    const tenant = "lock-tenant-3";
    await expect(
      withRefreshLock(redis, tenant, async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    const after = await withRefreshLock(redis, tenant, async () => "libre");
    expect(after).toBe("libre");
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/connections/refresh-lock.test.ts`
Expected: FAIL con "Cannot find module './refresh-lock.js'".

- [ ] **Step 3: Implementar `backend/src/connections/refresh-lock.ts`**

```ts
import type IORedis from "ioredis";
import { randomUUID } from "node:crypto";

export interface LockOptions {
  /** TTL del lock en ms (auto-expira si el proceso muere). Default 15000. */
  ttlMs?: number;
  /** Espera entre intentos de adquisición en ms. Default 100. */
  retryDelayMs?: number;
  /** Tiempo máximo total esperando el lock en ms. Default 15000. */
  maxWaitMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Libera solo si el valor del lock sigue siendo el nuestro (evita borrar el de otro).
const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end`;

/**
 * Ejecuta `fn` en exclusión mutua por tenant, usando un lock distribuido en Redis.
 * Serializa el refresh de tokens (de un solo uso) entre workers/procesos.
 */
export async function withRefreshLock<T>(
  redis: IORedis,
  tenantId: string,
  fn: () => Promise<T>,
  opts: LockOptions = {}
): Promise<T> {
  const ttlMs = opts.ttlMs ?? 15000;
  const retryDelayMs = opts.retryDelayMs ?? 100;
  const maxWaitMs = opts.maxWaitMs ?? 15000;

  const key = `lock:refresh:${tenantId}`;
  const token = randomUUID();

  const deadline = Date.now() + maxWaitMs;
  let acquired = false;
  while (Date.now() < deadline) {
    const ok = await redis.set(key, token, "PX", ttlMs, "NX");
    if (ok === "OK") {
      acquired = true;
      break;
    }
    await sleep(retryDelayMs);
  }
  if (!acquired) {
    throw new Error(`No se pudo adquirir el lock de refresh para el tenant ${tenantId}`);
  }

  try {
    return await fn();
  } finally {
    await redis.eval(RELEASE_SCRIPT, 1, key, token);
  }
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/connections/refresh-lock.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/connections/refresh-lock.ts backend/src/connections/refresh-lock.test.ts
git commit -m "feat(connections): lock distribuido de refresh en Redis"
```

---

## Task 6: Auth SignNow (password + refresh grant) + token manager

**Files:**
- Create: `backend/src/signnow/signnow-auth.ts`
- Create: `backend/src/signnow/token-manager.ts`
- Test: `backend/src/signnow/signnow-auth.test.ts`
- Test: `backend/src/signnow/token-manager.test.ts`

> `signnow-auth` hace los `POST /oauth2/token` (password y refresh grants) sobre el helper HTTP, parseando `access_token`/`refresh_token`/`expires_in` (`.context` §2.1/§2.2). `token-manager` decide cuándo refrescar (proactivo, con `skew`) y serializa el refresh con el lock (Task 5), re-leyendo bajo el lock para no refrescar dos veces. `refresh` se inyecta como función → el manager se testea con DB+Redis reales y un refresh mockeado.

- [ ] **Step 1: Escribir el test que falla — `backend/src/signnow/signnow-auth.test.ts`**

```ts
import { describe, it, expect, vi } from "vitest";
import { signnowPasswordGrant, signnowRefreshGrant } from "./signnow-auth.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const tokenBody = {
  access_token: "acc-123",
  refresh_token: "ref-456",
  expires_in: 2592000,
  scope: "*",
};

describe("signnowPasswordGrant", () => {
  it("hace POST a /oauth2/token con Basic y grant_type=password", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp(tokenBody));
    const result = await signnowPasswordGrant(
      {
        baseUrl: "https://api-eval.signnow.com",
        basicAuth: "BASIC123",
        username: "u@e.com",
        password: "pw",
      },
      { fetchImpl, sleep: noSleep }
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api-eval.signnow.com/oauth2/token");
    expect((init as RequestInit).method).toBe("POST");
    const headers = (init as RequestInit).headers as Record<string, string>;
    expect(headers.Authorization).toBe("Basic BASIC123");
    const body = String((init as RequestInit).body);
    expect(body).toContain("grant_type=password");
    expect(body).toContain("username=u%40e.com");

    expect(result.accessToken).toBe("acc-123");
    expect(result.refreshToken).toBe("ref-456");
    expect(result.scope).toBe("*");
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("lanza con detalle si la respuesta no es ok", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ error: "invalid_grant" }, 401));
    await expect(
      signnowPasswordGrant(
        { baseUrl: "https://api-eval.signnow.com", basicAuth: "B", username: "u", password: "p" },
        { fetchImpl, sleep: noSleep }
      )
    ).rejects.toThrow(/SignNow.*401/);
  });
});

describe("signnowRefreshGrant", () => {
  it("hace POST con grant_type=refresh_token", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp(tokenBody));
    const result = await signnowRefreshGrant(
      { baseUrl: "https://api-eval.signnow.com", basicAuth: "B", refreshToken: "old-ref" },
      { fetchImpl, sleep: noSleep }
    );
    const body = String((fetchImpl.mock.calls[0][1] as RequestInit).body);
    expect(body).toContain("grant_type=refresh_token");
    expect(body).toContain("refresh_token=old-ref");
    expect(result.accessToken).toBe("acc-123");
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/signnow/signnow-auth.test.ts`
Expected: FAIL con "Cannot find module './signnow-auth.js'".

- [ ] **Step 3: Implementar `backend/src/signnow/signnow-auth.ts`**

```ts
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
    const text = await res.text().catch(() => "");
    throw new Error(`SignNow OAuth falló (${res.status}): ${text}`);
  }

  const data = (await res.json()) as SignNowTokenResponse;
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
  return postToken(
    params.baseUrl,
    params.basicAuth,
    {
      grant_type: "refresh_token",
      refresh_token: params.refreshToken,
      scope: "*",
    },
    retry
  );
}
```

- [ ] **Step 4: Correr el test de auth para verificar que pasa**

Run: `cd backend && pnpm test src/signnow/signnow-auth.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Escribir el test que falla del token manager — `backend/src/signnow/token-manager.test.ts`**

```ts
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Provider } from "@prisma/client";
import IORedis from "ioredis";
import { prisma } from "../db/client.js";
import { getEnv } from "../config/env.js";
import { saveConnection, getConnection } from "../connections/connections-repo.js";
import { ensureSignNowAccessToken } from "./token-manager.js";
import type { SignNowOAuthResult } from "./signnow-auth.js";

describe("ensureSignNowAccessToken", () => {
  let redis: IORedis;
  let tenantFresh: string;
  let tenantStale: string;

  beforeAll(async () => {
    redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });
    const f = await prisma.tenant.create({ data: { name: "Tok Fresh" } });
    const s = await prisma.tenant.create({ data: { name: "Tok Stale" } });
    tenantFresh = f.id;
    tenantStale = s.id;

    await saveConnection(tenantFresh, Provider.SIGNNOW, {
      accessToken: "fresh-access",
      refreshToken: "fresh-refresh",
      expiresAt: new Date(Date.now() + 60 * 60 * 1000), // dentro de 1h
      scopes: "*",
    });
    await saveConnection(tenantStale, Provider.SIGNNOW, {
      accessToken: "stale-access",
      refreshToken: "stale-refresh",
      expiresAt: new Date(Date.now() - 1000), // ya vencido
      scopes: "*",
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantFresh, tenantStale] } } });
    await redis.quit();
    await prisma.$disconnect();
  });

  it("devuelve el token vigente sin refrescar", async () => {
    const refresh = vi.fn();
    const token = await ensureSignNowAccessToken({ tenantId: tenantFresh, redis, refresh });
    expect(token).toBe("fresh-access");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refresca cuando el token está vencido y persiste el nuevo", async () => {
    const refresh = vi.fn(
      async (rt: string): Promise<SignNowOAuthResult> => ({
        accessToken: "nuevo-access",
        refreshToken: "nuevo-refresh",
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        scope: "*",
      })
    );
    const token = await ensureSignNowAccessToken({ tenantId: tenantStale, redis, refresh });
    expect(token).toBe("nuevo-access");
    expect(refresh).toHaveBeenCalledWith("stale-refresh");

    const stored = await getConnection(tenantStale, Provider.SIGNNOW);
    expect(stored!.accessToken).toBe("nuevo-access");
    expect(stored!.refreshToken).toBe("nuevo-refresh");
  });
});
```

- [ ] **Step 6: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/signnow/token-manager.test.ts`
Expected: FAIL con "Cannot find module './token-manager.js'".

- [ ] **Step 7: Implementar `backend/src/signnow/token-manager.ts`**

```ts
import type IORedis from "ioredis";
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
```

- [ ] **Step 8: Correr el test del manager para verificar que pasa**

Run: `cd backend && pnpm test src/signnow/token-manager.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 9: Commit**

```bash
git add backend/src/signnow/signnow-auth.ts backend/src/signnow/signnow-auth.test.ts backend/src/signnow/token-manager.ts backend/src/signnow/token-manager.test.ts
git commit -m "feat(signnow): auth password/refresh grant + token manager con lock"
```

---

## Task 7: Cliente SignNow (getUser, listTemplates)

**Files:**
- Create: `backend/src/signnow/signnow-client.ts`
- Test: `backend/src/signnow/signnow-client.test.ts`

> Cliente delgado sobre el helper HTTP. `getToken` se inyecta (lo provee el token manager). `getUser` confirma la cuenta; `listTemplates` busca la carpeta *Templates* (`GET /user/folder`) y lista sus documentos con `template: true` (`GET /folder/{id}`). Los tests mockean el HTTP; la forma exacta de los campos se confirma en la demo en vivo (Task 9). En 401, fuerza un refresh vía `getToken({ forceRefresh: true })` y reintenta una vez (`.context` §4).

- [ ] **Step 1: Escribir el test que falla — `backend/src/signnow/signnow-client.test.ts`**

```ts
import { describe, it, expect, vi } from "vitest";
import { SignNowClient } from "./signnow-client.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(fetchImpl: ReturnType<typeof vi.fn>) {
  return new SignNowClient({
    baseUrl: "https://api-eval.signnow.com",
    getToken: async () => "tok-123",
    retry: { fetchImpl, sleep: noSleep },
  });
}

describe("SignNowClient.getUser", () => {
  it("hace GET /user con Bearer y devuelve el email", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ email: "me@signnow.com" }));
    const client = clientWith(fetchImpl);
    const user = await client.getUser();
    expect(user.email).toBe("me@signnow.com");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api-eval.signnow.com/user");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer tok-123" });
  });
});

describe("SignNowClient.listTemplates", () => {
  it("busca la carpeta Templates y devuelve sus plantillas", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResp({ folders: [{ id: "f-tpl", name: "Templates" }, { id: "f-doc", name: "Documents" }] })
      )
      .mockResolvedValueOnce(
        jsonResp({
          documents: [
            { id: "t1", document_name: "Contrato", template: true },
            { id: "d1", document_name: "No-plantilla", template: false },
          ],
        })
      );
    const client = clientWith(fetchImpl);
    const templates = await client.listTemplates();
    expect(templates).toEqual([{ id: "t1", name: "Contrato" }]);
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api-eval.signnow.com/user/folder");
    expect(fetchImpl.mock.calls[1][0]).toBe("https://api-eval.signnow.com/folder/f-tpl");
  });

  it("devuelve [] si no hay carpeta Templates", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ folders: [{ id: "f", name: "Documents" }] }));
    const client = clientWith(fetchImpl);
    expect(await client.listTemplates()).toEqual([]);
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/signnow/signnow-client.test.ts`
Expected: FAIL con "Cannot find module './signnow-client.js'".

- [ ] **Step 3: Implementar `backend/src/signnow/signnow-client.ts`**

```ts
import { requestWithRetry, type RetryOptions } from "../http/request.js";

export interface SignNowUser {
  email: string;
  [key: string]: unknown;
}

export interface SignNowTemplate {
  id: string;
  name: string;
}

interface FolderListResponse {
  folders?: Array<{ id: string; name: string }>;
}

interface FolderResponse {
  documents?: Array<{ id: string; document_name: string; template?: boolean }>;
}

export interface SignNowClientOptions {
  baseUrl: string;
  /** Provee un access token vigente; en forceRefresh fuerza el refresh. */
  getToken: (opts?: { forceRefresh?: boolean }) => Promise<string>;
  retry?: RetryOptions;
}

export class SignNowClient {
  constructor(private readonly opts: SignNowClientOptions) {}

  private async get<T>(path: string): Promise<T> {
    const doFetch = async (forceRefresh: boolean): Promise<Response> => {
      const token = await this.opts.getToken(forceRefresh ? { forceRefresh: true } : undefined);
      return requestWithRetry(
        `${this.opts.baseUrl}${path}`,
        { method: "GET", headers: { Authorization: `Bearer ${token}` } },
        this.opts.retry
      );
    };

    let res = await doFetch(false);
    if (res.status === 401) {
      res = await doFetch(true); // token vencido: refrescar y reintentar una vez
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`SignNow GET ${path} falló (${res.status}): ${text}`);
    }
    return (await res.json()) as T;
  }

  async getUser(): Promise<SignNowUser> {
    return this.get<SignNowUser>("/user");
  }

  async listTemplates(): Promise<SignNowTemplate[]> {
    const root = await this.get<FolderListResponse>("/user/folder");
    const templatesFolder = root.folders?.find((f) => f.name === "Templates");
    if (!templatesFolder) return [];

    const folder = await this.get<FolderResponse>(`/folder/${templatesFolder.id}`);
    return (folder.documents ?? [])
      .filter((d) => d.template === true)
      .map((d) => ({ id: d.id, name: d.document_name }));
  }
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/signnow/signnow-client.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/signnow/signnow-client.ts backend/src/signnow/signnow-client.test.ts
git commit -m "feat(signnow): cliente con getUser y listTemplates"
```

---

## Task 8: Cliente HubSpot (getDeal)

**Files:**
- Create: `backend/src/hubspot/hubspot-client.ts`
- Test: `backend/src/hubspot/hubspot-client.test.ts`

> Cliente delgado con el token de app privada (Bearer fijo). `getDeal` lee propiedades del deal (`.context` HubSpot §6.1). Mapea 404 a un error claro. Tests mockean el HTTP.

- [ ] **Step 1: Escribir el test que falla — `backend/src/hubspot/hubspot-client.test.ts`**

```ts
import { describe, it, expect, vi } from "vitest";
import { HubSpotClient } from "./hubspot-client.js";

const noSleep = () => Promise.resolve();

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function clientWith(fetchImpl: ReturnType<typeof vi.fn>) {
  return new HubSpotClient({
    baseUrl: "https://api.hubapi.com",
    token: "pat-na1-abc",
    retry: { fetchImpl, sleep: noSleep },
  });
}

describe("HubSpotClient.getDeal", () => {
  it("hace GET con Bearer e incluye las properties pedidas en el query", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResp({ id: "777", properties: { dealname: "Mi Deal", amount: "1000" } })
    );
    const client = clientWith(fetchImpl);
    const deal = await client.getDeal("777", ["dealname", "amount"]);

    expect(deal.id).toBe("777");
    expect(deal.properties.dealname).toBe("Mi Deal");

    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toContain("https://api.hubapi.com/crm/v3/objects/deals/777");
    expect(url).toContain("properties=dealname%2Camount");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer pat-na1-abc" });
  });

  it("lanza error claro si el deal no existe (404)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(jsonResp({ message: "not found" }, 404));
    const client = clientWith(fetchImpl);
    await expect(client.getDeal("999", ["dealname"])).rejects.toThrow(/404/);
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/hubspot/hubspot-client.test.ts`
Expected: FAIL con "Cannot find module './hubspot-client.js'".

- [ ] **Step 3: Implementar `backend/src/hubspot/hubspot-client.ts`**

```ts
import { requestWithRetry, type RetryOptions } from "../http/request.js";

export interface HubSpotDeal {
  id: string;
  properties: Record<string, string>;
}

export interface HubSpotClientOptions {
  baseUrl: string;
  /** Token de app privada (Bearer fijo). */
  token: string;
  retry?: RetryOptions;
}

export class HubSpotClient {
  constructor(private readonly opts: HubSpotClientOptions) {}

  async getDeal(dealId: string, properties: string[]): Promise<HubSpotDeal> {
    const query = new URLSearchParams({ properties: properties.join(",") }).toString();
    const url = `${this.opts.baseUrl}/crm/v3/objects/deals/${dealId}?${query}`;

    const res = await requestWithRetry(
      url,
      { method: "GET", headers: { Authorization: `Bearer ${this.opts.token}` } },
      this.opts.retry
    );

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HubSpot GET deal ${dealId} falló (${res.status}): ${text}`);
    }

    const data = (await res.json()) as { id: string; properties?: Record<string, string> };
    return { id: data.id, properties: data.properties ?? {} };
  }
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/hubspot/hubspot-client.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add backend/src/hubspot/hubspot-client.ts backend/src/hubspot/hubspot-client.test.ts
git commit -m "feat(hubspot): cliente con getDeal"
```

---

## Task 9: Comando `verify` (la demo) + verificación final

**Files:**
- Create: `backend/src/scripts/verify.ts`
- Modify: `backend/package.json` (agregar script `verify`)

> Orquesta todo contra credenciales reales: crea/halla un tenant "demo", bootstrappea SignNow por password grant y guarda los tokens cifrados, lista las plantillas reales, guarda el token de HubSpot y lee un Deal real. Es la **demo probable** del Plan 2 — no es un test automatizado (toca red real), se corre a mano cuando el usuario ya llenó el `.env`.

- [ ] **Step 1: Agregar el script `verify` a `backend/package.json`**

Agregar dentro de `"scripts"`:

```json
    "verify": "dotenv -e ../.env -- tsx src/scripts/verify.ts",
```

- [ ] **Step 2: Implementar `backend/src/scripts/verify.ts`**

```ts
import IORedis from "ioredis";
import { Provider } from "@prisma/client";
import { getEnv } from "../config/env.js";
import { requireSignNowConfig, requireHubSpotConfig } from "../config/integrations.js";
import { prisma } from "../db/client.js";
import { saveConnection } from "../connections/connections-repo.js";
import { signnowPasswordGrant, signnowRefreshGrant } from "../signnow/signnow-auth.js";
import { ensureSignNowAccessToken } from "../signnow/token-manager.js";
import { SignNowClient } from "../signnow/signnow-client.js";
import { HubSpotClient } from "../hubspot/hubspot-client.js";

const DEMO_TENANT_NAME = "demo";

async function main(): Promise<void> {
  const sn = requireSignNowConfig();
  const hs = requireHubSpotConfig();
  const redis = new IORedis(getEnv().REDIS_URL, { maxRetriesPerRequest: null });

  try {
    // 1) Tenant demo (find-or-create; tenants no tiene RLS)
    const existing = await prisma.tenant.findFirst({ where: { name: DEMO_TENANT_NAME } });
    const tenant = existing ?? (await prisma.tenant.create({ data: { name: DEMO_TENANT_NAME } }));
    console.log(`• Tenant demo: ${tenant.id}`);

    // 2) SignNow: bootstrap por password grant → guardar tokens cifrados
    const bootstrap = await signnowPasswordGrant(sn);
    await saveConnection(tenant.id, Provider.SIGNNOW, {
      accessToken: bootstrap.accessToken,
      refreshToken: bootstrap.refreshToken,
      expiresAt: bootstrap.expiresAt,
      scopes: bootstrap.scope,
    });
    console.log("✔ SignNow conectado; tokens cifrados y guardados");

    const signnow = new SignNowClient({
      baseUrl: sn.baseUrl,
      getToken: (opts) =>
        ensureSignNowAccessToken({
          tenantId: tenant.id,
          redis,
          refresh: (refreshToken) =>
            signnowRefreshGrant({ baseUrl: sn.baseUrl, basicAuth: sn.basicAuth, refreshToken }),
          forceRefresh: opts?.forceRefresh,
        }),
    });

    const user = await signnow.getUser();
    console.log(`✔ Cuenta SignNow: ${user.email}`);

    const templates = await signnow.listTemplates();
    console.log(`✔ Plantillas SignNow (${templates.length}):`);
    for (const t of templates) console.log(`    - ${t.name} (${t.id})`);

    // 3) HubSpot: guardar token de app privada → leer un Deal real
    await saveConnection(tenant.id, Provider.HUBSPOT, {
      accessToken: hs.token,
      refreshToken: null,
      expiresAt: null,
      scopes: null,
    });
    const hubspot = new HubSpotClient({ baseUrl: hs.baseUrl, token: hs.token });
    const deal = await hubspot.getDeal(hs.dealId, ["dealname", "amount", "closedate"]);
    console.log(`✔ Deal HubSpot ${deal.id}:`);
    console.log(`    nombre: ${deal.properties.dealname ?? "(sin dealname)"}`);
    console.log(`    monto:  ${deal.properties.amount ?? "(sin amount)"}`);
    console.log(`    cierre: ${deal.properties.closedate ?? "(sin closedate)"}`);

    console.log(
      "\n✅ Demo Plan 2 OK: veo mis plantillas reales de SignNow y un deal real de HubSpot."
    );
  } finally {
    await redis.quit();
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("❌ verify falló:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
```

- [ ] **Step 3: (Usuario) Llenar el `.env` con las credenciales reales**

> Pausa para el usuario. Pedirle que complete en `backend/../.env` el bloque del `.env.example` (Task 1, Step 1) con sus valores reales (ver "Credenciales — paso a paso" arriba). El usuario los coloca él mismo; no se pegan en el chat ni se commitean.

- [ ] **Step 4: Correr la demo contra las APIs reales**

Run (con postgres+redis arriba y el `.env` lleno):
```bash
docker compose up -d postgres redis
cd backend && pnpm verify
```
Expected: imprime el tenant demo, la cuenta SignNow, la lista de plantillas reales, y los datos del Deal real, terminando en "✅ Demo Plan 2 OK".

> Si SignNow responde 401 en el password grant: revisar `SIGNNOW_BASIC_AUTH_TOKEN` y que `SIGNNOW_API_BASE` corresponda al entorno de las credenciales (sandbox vs prod). Si HubSpot da 401: revisar el token de app privada y el host (`api` vs `api-eu1`). Si la lista de plantillas viene vacía: confirmar que hay plantillas en la carpeta *Templates* y, si la forma del JSON difiere, ajustar `listTemplates` (los campos están marcados como "confirmar en vivo").

- [ ] **Step 5: Verificación final de la suite automatizada**

Run:
```bash
docker compose up -d postgres redis
cd backend && pnpm test && pnpm typecheck
```
Expected: toda la suite pasa — Plan 1 (config 2 + RLS 3 + health 1) + Plan 2 (integrations 4 + cipher 3 + http 4 + connections-repo 4 + refresh-lock 3 + signnow-auth 3 + token-manager 2 + signnow-client 3 + hubspot-client 2) = **34 tests**. Typecheck sin errores.

- [ ] **Step 6: Commit**

```bash
git add backend/src/scripts/verify.ts backend/package.json
git commit -m "feat(scripts): comando verify (demo conexiones + plantillas + deal)"
```

---

## Verificación final del Plan 2

- [ ] **Suite completa pasa** (`pnpm test` con postgres+redis arriba) — 34 tests.
- [ ] **Typecheck limpio** (`pnpm typecheck`).
- [ ] **Demo `verify` corre** contra credenciales reales e imprime plantillas de SignNow + datos de un Deal de HubSpot.
- [ ] **No se commitearon secretos**: confirmar con `git status`/`git diff` que `.env` no aparece y que solo `.env.example` (sin valores) cambió.

**Entregable:** el backend se autentica contra SignNow y HubSpot reales, guarda tokens cifrados por tenant con RLS, refresca SignNow de forma segura (lock distribuido), y lee datos reales de ambos. La demo `verify` prueba el flujo end-to-end de conexiones. Base lista para el Plan 3 (módulo `templates`: descubrimiento + cache + config de plantillas/mapeos/roles).
