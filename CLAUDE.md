# CLAUDE.md

Guía para trabajar en este repositorio. Para visión de producto ver [README.md](./README.md); para diseño ver [ARCHITECTURE.md](./ARCHITECTURE.md).

## Qué es

Conector multitenant **SignNow ↔ HubSpot**. Backend Node/TypeScript que conecta un Deal de HubSpot con SignNow para enviar documentos a firma, seguir su estado y devolver el PDF firmado. Multicliente desde el día 1, con aislamiento por tenant en la base de datos.

## Stack

Node 20+ · TypeScript (ESM / **NodeNext**) · pnpm 9 (monorepo) · Fastify · Prisma + PostgreSQL 16 (RLS) · Redis + BullMQ · zod · Vitest · Docker Compose.

## Comandos (desde `backend/`)

```bash
pnpm dev          # API en watch
pnpm worker       # worker BullMQ
pnpm test         # toda la suite (requiere postgres+redis arriba)
pnpm typecheck    # tsc --noEmit
pnpm verify       # demo end-to-end contra SignNow/HubSpot reales (requiere .env lleno)
pnpm migrate:deploy   # aplica migraciones
```

Infra local: `docker compose up -d postgres redis` (PostgreSQL en puerto host **5433**, Redis 6379).

## Convenciones (importantes)

- **Imports ESM con extensión `.js`** (NodeNext), aunque el archivo sea `.ts`.
- **TDD**: test que falla → implementar → test que pasa. Tests junto al código (`*.test.ts`).
- **`pnpm test` NO chequea tipos** (Vitest transpila). Correr `pnpm typecheck` aparte antes de dar algo por terminado.
- **Inyección de dependencias** para todo lo externo (`fetch`, `sleep`, `redis`, `refresh`) → tests deterministas.
- **Toda lectura/escritura de datos de tenant pasa por `withTenant`** (frontera RLS). Nunca consultar tablas con `tenant_id` por fuera.
- **Tokens siempre cifrados** vía `crypto/token-cipher` antes de persistir.

## Seguridad (reglas duras)

- **Secretos solo en `.env`** (gitignored). Nunca commitear credenciales ni pegarlas en texto. Validar `git status` antes de cada commit.
- **No usar nombres de clientes ni dominios** que no se hayan dado explícitamente.
- **Commits de una línea** (máx. 2). **Nunca** agregar coautoría de Claude/IA ni "Generated with…".
- No exponer tokens en mensajes de error/logs (se truncan/redactan).

## Base de datos / migraciones

- `prisma migrate dev` puede bloquear/pedir reset → usar **SQL aditivo + `migrate deploy`**. Un reset necesita consentimiento explícito.
- Esquema completo del producto ya migrado; hoy se usan `tenants` y `connections`.

## Estado y mapa del código

- **Hecho:** fundación (API/`/health`, RLS, worker skeleton) + conexiones (bóveda de tokens, refresh-lock, auth/clientes SignNow y HubSpot, `verify`). 44 tests verdes.
- **Pendiente:** card de HubSpot, config de plantillas/mapeos/roles, flujo de firma, webhooks, writeback, OAuth `authorization_code`, validación `X-HubSpot-Signature-v3`. Ver README → *Pendientes*.
- **Módulos clave:** `db/tenant-context.ts` (RLS), `crypto/token-cipher.ts` (cifrado), `http/request.ts` (retry/backoff), `connections/` (tokens + lock), `signnow/`, `hubspot/`.

## Referencias

- `docs/superpowers/specs/` — diseño del MVP.
- `docs/superpowers/plans/` — planes por fase.
- `.context/` — referencia de las APIs SignNow/HubSpot (fuente de verdad de endpoints).
