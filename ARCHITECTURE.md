# Arquitectura

Documento de arquitectura del conector **SignNow ↔ HubSpot**. Para instalación y ejecución, ver [README.md](./README.md).

---

## Visión general

```
HubSpot (Deal)  ──►  Backend (Fastify API + Worker)  ──►  SignNow
     ▲                      │                                 │
     │                      ▼                                 │
     └──── writeback ─── PostgreSQL (RLS)  +  Redis ◄── webhooks
```

El backend es el **cerebro** de la integración: recibe la intención desde HubSpot, orquesta el envío a firma en SignNow, persiste estado por cliente y devuelve el resultado a HubSpot. Todo está diseñado **multitenant**: varios clientes comparten la misma base de datos, pero cada uno solo ve sus propios datos.

---

## Servicios externos

| Servicio | Para qué | Auth |
|---|---|---|
| **SignNow API** | Plantillas, envío a firma, seguimiento | OAuth 2.0 (Basic token + access/refresh token por tenant) |
| **HubSpot API** | Leer Deal/contacto, escribir el PDF firmado | App privada (Bearer) hoy; OAuth público después |
| **PostgreSQL 16** | Persistencia con aislamiento por tenant (RLS) | rol `app_user` |
| **Redis 7** | Cola de jobs (BullMQ), cache y **locks distribuidos** | — |

---

## Estructura de carpetas

```
.
├── backend/                 # servicio principal (API + worker + lógica)
│   ├── prisma/              # esquema + migraciones (incl. RLS)
│   └── src/
│       ├── config/          # env (zod) + config de integraciones
│       ├── crypto/          # token-cipher: bóveda AES-256-GCM
│       ├── db/              # cliente Prisma + withTenant (frontera RLS)
│       ├── http/            # requestWithRetry: fetch con retry/backoff/timeout
│       ├── connections/     # repositorio de tokens cifrados + refresh-lock (Redis)
│       ├── signnow/         # auth, token-manager, client
│       ├── hubspot/         # client (getDeal)
│       ├── scripts/         # verify.ts (demo end-to-end)
│       ├── server.ts        # Fastify + /health
│       └── worker.ts        # worker BullMQ (esqueleto)
├── db/init/                 # SQL de arranque del contenedor (rol app_user)
├── docker-compose.yml       # postgres, redis, app, worker
├── .context/                # notas de referencia de las APIs externas
└── docs/superpowers/        # specs y planes de implementación
```

---

## Componentes principales (backend)

- **`config/env.ts`** — valida las variables de entorno con zod (`getEnv()` perezoso y cacheado).
- **`db/tenant-context.ts` → `withTenant(tenantId, fn)`** — abre una transacción con el tenant fijado en PostgreSQL (`SET LOCAL app.current_tenant`). Es la **única** puerta para leer/escribir datos de un tenant; toda consulta con datos de cliente pasa por aquí.
- **`crypto/token-cipher.ts`** — cifra/descifra tokens con AES-256-GCM (cifrado autenticado). Un dump de la BD sin la master key es inútil.
- **`http/request.ts` → `requestWithRetry`** — `fetch` con backoff exponencial ante 429/5xx, timeout por intento y reintentos configurables. Todas las llamadas externas pasan por aquí.
- **`connections/connections-repo.ts`** — guarda/lee los tokens de cada proveedor, **cifrados y bajo `withTenant`**.
- **`connections/refresh-lock.ts` → `withRefreshLock`** — lock distribuido en Redis que **serializa el refresh por tenant** (el refresh token de SignNow es de un solo uso; dos refrescos a la vez rompen la cadena).
- **`signnow/`** — `signnow-auth` (password/refresh grant), `token-manager` (refresco proactivo + lock + guard anti-doble-consumo), `signnow-client` (usuario, plantillas).
- **`hubspot/hubspot-client.ts`** — lee un Deal con sus propiedades.

---

## Modelo de datos (PostgreSQL)

El esquema completo del producto ya existe (migraciones aplicadas). Hoy se usan activamente `tenants` y `connections`; el resto está listo para las fases siguientes.

| Tabla | Rol |
|---|---|
| `tenants` | Cada cliente del SaaS. |
| `connections` | Tokens cifrados por `(tenant, provider)`. **En uso.** |
| `template_configs` | Plantilla SignNow habilitada por tenant. |
| `field_mappings` | Mapeo campo SignNow ← dato de HubSpot. |
| `template_roles` | Roles y orden de firmantes. |
| `signing_jobs` | Cada envío a firma (con `idempotency_key`). |
| `job_signers` | Firmantes de un job. |
| `signed_documents` | PDF firmado + hash + referencia al archivo en HubSpot. |
| `webhook_events` | Eventos entrantes (idempotencia por `external_event_id`). |
| `audit_log` | Traza append-only (referencia "suave" al job, sin FK, para sobrevivir borrados). |

Todas las tablas con datos de cliente llevan `tenant_id` y están protegidas por **RLS**.

---

## Multitenancy y seguridad

1. **Aislamiento por RLS** — PostgreSQL filtra cada fila por `tenant_id = current_setting('app.current_tenant')`, con políticas `FORCE`. Aunque el código tuviera un bug, la BD no deja que un tenant vea datos de otro. `withTenant` es la única forma de fijar ese contexto.
2. **Tokens cifrados en reposo** — nunca se guardan en claro; se cifran con AES-256-GCM (`token-cipher`).
3. **Refresh seguro** — `refresh-lock` (Redis) serializa el refresh por tenant; el refresh de SignNow va sin reintentos y con timeout para no exceder el TTL del lock (evita doble consumo del token de un solo uso).
4. **Secretos fuera del repo** — todo va en `.env` (gitignored). En los errores HTTP se truncan/redactan los cuerpos para no filtrar tokens a los logs.
5. **Inyección de dependencias** — `fetch`, `sleep`, `redis` y `refresh` se inyectan, así los tests son deterministas y no tocan red ni timers reales.

---

## Flujo de la demo (`verify`)

1. Crea/halla un tenant `demo`.
2. Bootstrapea SignNow (password grant) y **guarda los tokens cifrados** en `connections`.
3. Lista las plantillas reales de SignNow (refrescando el token vía `token-manager` si hace falta).
4. Guarda el token de HubSpot y **lee un Deal real**.
5. Imprime todo → prueba que la tubería *cifrar → guardar por tenant → refrescar → leer* funciona.

---

## Decisiones de arquitectura

- **Auth SignNow (alcance actual):** el demo usa **password grant** solo para arrancar; el flujo correcto multitenant es `authorization_code` (consentimiento), diferido a una fase posterior. La bóveda + refresh + lock no cambian al migrar.
- **Modelo de tenancy SignNow (a cerrar antes de prod):** opción A = una sola app de Smarteam (Basic token único) y cada cliente autoriza vía OAuth; opción B = una app por cliente (Basic token **por tenant**). La opción B encaja si cada cliente paga su propia cuenta de SignNow, y requiere mover el Basic token del `.env` a almacenamiento cifrado por tenant (cambio pequeño; la infraestructura ya existe). **Pendiente de confirmar con el equipo de partners de SignNow.**
- **Idempotencia:** `signing_jobs.idempotency_key` y `webhook_events.external_event_id` evitan envíos/procesamientos duplicados.
