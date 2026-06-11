# Plan 1 — Fundación (backend + datos + multitenancy con RLS) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Levantar el esqueleto del mono-repo y el backend con PostgreSQL + Prisma, todas las tablas del modelo de datos, **aislamiento multitenant real con Row-Level Security**, validación de config, healthcheck y `docker-compose` (postgres/redis/app/worker).

**Architecture:** Mono-repo pnpm con workspace `backend` (Fastify + TypeScript). PostgreSQL accedido por un rol **no-superusuario** dueño de las tablas, con `FORCE ROW LEVEL SECURITY` y políticas basadas en `current_setting('app.current_tenant')`. El contexto de tenant se fija por transacción con un helper `withTenant`. Redis para BullMQ (worker skeleton). Todo corre como contenedores Docker; el `app` publica un puerto que el Nginx del host enruta.

**Tech Stack:** Node 20+, TypeScript 5, pnpm workspaces, Fastify 5, Prisma 6 + PostgreSQL 16, BullMQ 5 + ioredis, zod, Vitest 2, Docker Compose.

**Referencia:** Spec `docs/superpowers/specs/2026-06-11-hubspot-signnow-mvp-design.md` (§5 modelo de datos, §10 multitenancy, §12 infra). API: `.context/*.md`.

> **Nota de diseño (RLS):** el spec §5 indica "todas las tablas llevan `tenant_id` (salvo `tenants`)". Por eso **toda tabla hija lleva `tenant_id` denormalizado** — habilita una política RLS directa por tabla (más simple y rápida que subconsultas al padre).

> **Decisión asumida:** PostgreSQL (spec §15.Q1, "muy probable"). Si el equipo lo cambia, este plan se rehace.

---

## Estructura de archivos (lo que este plan crea)

```
<repo>/
├── pnpm-workspace.yaml                 # define workspaces
├── package.json                        # scripts raíz
├── .env.example                        # plantilla de variables (sin valores)
├── .env                                # local, GITIGNORED (lo crea el dev)
├── .env.test                           # apunta a DB de test, GITIGNORED
├── docker-compose.yml                  # postgres, redis, app, worker
├── db/init/01-app-role.sql             # crea rol no-superusuario + DBs
└── backend/
    ├── package.json                    # deps del backend
    ├── tsconfig.json
    ├── vitest.config.ts
    ├── Dockerfile
    ├── prisma/
    │   ├── schema.prisma               # todas las tablas + enums
    │   └── migrations/                 # generadas por prisma
    ├── test/
    │   └── global-setup.ts             # aplica migraciones a la DB de test
    └── src/
        ├── config/env.ts               # validación de env con zod
        ├── db/client.ts                # PrismaClient singleton
        ├── db/tenant-context.ts        # helper withTenant (RLS)
        ├── server.ts                   # Fastify app + /health
        ├── index.ts                    # entrypoint del API
        └── worker.ts                   # entrypoint del worker (BullMQ)
```

---

## Task 1: Mono-repo + esqueleto del backend

**Files:**
- Create: `pnpm-workspace.yaml`
- Create: `package.json` (raíz)
- Create: `backend/package.json`
- Create: `backend/tsconfig.json`
- Create: `backend/vitest.config.ts`

- [ ] **Step 1: Crear `pnpm-workspace.yaml`**

```yaml
packages:
  - "backend"
  - "packages/*"
  - "hubspot-app/src/app/extensions"
```

- [ ] **Step 2: Crear `package.json` raíz**

```json
{
  "name": "signnow-hubspot-connector",
  "private": true,
  "version": "0.1.0",
  "scripts": {
    "dev": "pnpm --filter backend dev",
    "test": "pnpm --filter backend test",
    "build": "pnpm --filter backend build"
  },
  "packageManager": "pnpm@9.0.0"
}
```

- [ ] **Step 3: Crear `backend/package.json`**

```json
{
  "name": "backend",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/index.ts",
    "build": "tsc -p tsconfig.json",
    "start": "node dist/index.js",
    "worker": "tsx src/worker.ts",
    "prisma:generate": "prisma generate",
    "migrate:dev": "prisma migrate dev",
    "migrate:deploy": "prisma migrate deploy",
    "migrate:test": "dotenv -e ../.env.test -- prisma migrate deploy",
    "studio": "prisma studio",
    "test": "dotenv -e ../.env.test -- vitest run",
    "typecheck": "tsc --noEmit -p tsconfig.json"
  },
  "dependencies": {
    "@prisma/client": "^6.2.1",
    "fastify": "^5.2.0",
    "bullmq": "^5.34.0",
    "ioredis": "^5.4.2",
    "zod": "^3.24.1"
  },
  "devDependencies": {
    "prisma": "^6.2.1",
    "typescript": "^5.7.2",
    "tsx": "^4.19.2",
    "vitest": "^2.1.8",
    "dotenv-cli": "^7.4.4",
    "@types/node": "^22.10.2"
  }
}
```

- [ ] **Step 4: Crear `backend/tsconfig.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "declaration": false,
    "sourceMap": true
  },
  "include": ["src", "test"]
}
```

- [ ] **Step 5: Crear `backend/vitest.config.ts`**

```ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    pool: "forks",
    fileParallelism: false,
  },
});
```

- [ ] **Step 6: Instalar dependencias y verificar**

Run: `pnpm install`
Expected: instala sin errores; crea `pnpm-lock.yaml`.

- [ ] **Step 7: Commit**

```bash
git add pnpm-workspace.yaml package.json backend/package.json backend/tsconfig.json backend/vitest.config.ts pnpm-lock.yaml
git commit -m "chore: scaffold pnpm monorepo + backend workspace"
```

---

## Task 2: Módulo de config (validación de env con zod)

**Files:**
- Create: `.env.example`
- Create: `backend/src/config/env.ts`
- Test: `backend/src/config/env.test.ts`

- [ ] **Step 1: Crear `.env.example` (plantilla sin valores reales)**

```bash
# --- Base de datos ---
DATABASE_URL=postgresql://app_user:app_password@localhost:5432/signnow

# --- Redis (cola / cache / locks) ---
REDIS_URL=redis://localhost:6379

# --- Servidor ---
PORT=3000
NODE_ENV=development

# --- Cifrado de tokens (master key, 32 bytes en base64) ---
# Generar con: openssl rand -base64 32
TOKEN_ENCRYPTION_KEY=
```

- [ ] **Step 2: Escribir el test que falla — `backend/src/config/env.test.ts`**

```ts
import { describe, it, expect } from "vitest";
import { parseEnv } from "./env.js";

describe("parseEnv", () => {
  const valid = {
    DATABASE_URL: "postgresql://u:p@localhost:5432/db",
    REDIS_URL: "redis://localhost:6379",
    PORT: "3000",
    NODE_ENV: "development",
    TOKEN_ENCRYPTION_KEY: "0123456789012345678901234567890123456789012c=",
  };

  it("parsea env válido y coacciona PORT a número", () => {
    const cfg = parseEnv(valid);
    expect(cfg.PORT).toBe(3000);
    expect(cfg.DATABASE_URL).toContain("postgresql://");
  });

  it("lanza si falta una variable requerida", () => {
    const { DATABASE_URL, ...incomplete } = valid;
    expect(() => parseEnv(incomplete)).toThrow();
  });
});
```

- [ ] **Step 3: Correr el test para verificar que falla**

Run: `cd backend && pnpm exec vitest run src/config/env.test.ts`
Expected: FAIL con "Cannot find module './env.js'" o "parseEnv is not a function".

- [ ] **Step 4: Implementar `backend/src/config/env.ts`**

```ts
import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),
});

export type Env = z.infer<typeof EnvSchema>;

export function parseEnv(source: NodeJS.ProcessEnv | Record<string, unknown> = process.env): Env {
  const result = EnvSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Config inválida: ${result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  }
  return result.data;
}

export const env: Env = parseEnv();
```

- [ ] **Step 5: Correr el test para verificar que pasa**

Run: `cd backend && pnpm exec vitest run src/config/env.test.ts`
Expected: PASS (2 tests).

> Nota: este test no usa la DB, así que no requiere `migrate:test`. Se corrió directo con `vitest run`.

- [ ] **Step 6: Commit**

```bash
git add .env.example backend/src/config/env.ts backend/src/config/env.test.ts
git commit -m "feat(config): validación de env con zod"
```

---

## Task 3: Docker Compose (postgres + redis) + rol no-superusuario

**Files:**
- Create: `docker-compose.yml`
- Create: `db/init/01-app-role.sql`
- Create: `.env` (local, gitignored) y `.env.test` (gitignored)

- [ ] **Step 1: Crear `db/init/01-app-role.sql`**

> Este script lo ejecuta el contenedor de Postgres **solo en la primera inicialización** (volumen vacío), como superusuario. Crea el rol `app_user` (no-superusuario, dueño de las DBs) para que RLS aplique. Crea DB de dev y de test.

```sql
-- Rol de aplicación: NO superusuario => sujeto a RLS
CREATE ROLE app_user LOGIN PASSWORD 'app_password';

-- La DB 'signnow' ya fue creada por POSTGRES_DB; transferir propiedad
ALTER DATABASE signnow OWNER TO app_user;

-- DB de test
CREATE DATABASE signnow_test OWNER app_user;

-- En cada DB, app_user debe ser dueño del schema public para correr migraciones
\connect signnow
ALTER SCHEMA public OWNER TO app_user;
GRANT ALL ON SCHEMA public TO app_user;

\connect signnow_test
ALTER SCHEMA public OWNER TO app_user;
GRANT ALL ON SCHEMA public TO app_user;
```

- [ ] **Step 2: Crear `docker-compose.yml`** (solo postgres + redis por ahora; app/worker se agregan en Task 8)

```yaml
services:
  postgres:
    image: postgres:16
    environment:
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      POSTGRES_DB: signnow
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
      - ./db/init:/docker-entrypoint-initdb.d:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres"]
      interval: 5s
      timeout: 3s
      retries: 10

  redis:
    image: redis:7
    ports:
      - "6379:6379"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgdata:
```

- [ ] **Step 3: Crear `.env` (local) y `.env.test`**

`.env`:
```bash
DATABASE_URL=postgresql://app_user:app_password@localhost:5432/signnow
REDIS_URL=redis://localhost:6379
PORT=3000
NODE_ENV=development
TOKEN_ENCRYPTION_KEY=REEMPLAZAR_CON_openssl_rand_base64_32
```

`.env.test`:
```bash
DATABASE_URL=postgresql://app_user:app_password@localhost:5432/signnow_test
REDIS_URL=redis://localhost:6379
PORT=3001
NODE_ENV=test
TOKEN_ENCRYPTION_KEY=dGVzdC1rZXktMzItYnl0ZXMtMDAwMDAwMDAwMDAwMDA=
```

- [ ] **Step 4: Levantar y verificar la conexión del rol app_user**

Run:
```bash
docker compose up -d postgres redis
sleep 5
docker compose exec -T postgres psql -U app_user -d signnow -c "SELECT current_user, current_database();"
```
Expected: tabla mostrando `app_user | signnow`. Si falla con "role app_user does not exist", el volumen ya existía: `docker compose down -v` y reintentar.

- [ ] **Step 5: Commit**

```bash
git add docker-compose.yml db/init/01-app-role.sql
git commit -m "feat(infra): docker-compose postgres+redis con rol no-superusuario para RLS"
```

> `.env` y `.env.test` NO se commitean (gitignored). Confirmar con `git status` que no aparecen.

---

## Task 4: Prisma schema + migración inicial (todas las tablas)

**Files:**
- Create: `backend/prisma/schema.prisma`
- Create: `backend/prisma/migrations/**` (generado)

- [ ] **Step 1: Crear `backend/prisma/schema.prisma`**

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

enum Provider {
  HUBSPOT
  SIGNNOW
}

enum TemplateStatus {
  ACTIVE
  INACTIVE
}

enum JobStatus {
  DRAFT
  QUEUED
  SENT
  SIGNED
  DECLINED
  COMPLETED
  WRITTEN_BACK
  FAILED
}

enum SignerStatus {
  PENDING
  SIGNED
  DECLINED
}

model Tenant {
  id        String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  name      String
  status    String   @default("active")
  createdAt DateTime @default(now()) @map("created_at")

  connections     Connection[]
  templateConfigs TemplateConfig[]
  signingJobs     SigningJob[]

  @@map("tenants")
}

model Connection {
  id                String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId          String   @map("tenant_id") @db.Uuid
  provider          Provider
  accessTokenEnc    String?  @map("access_token_enc")
  refreshTokenEnc   String?  @map("refresh_token_enc")
  expiresAt         DateTime? @map("expires_at")
  scopes            String?
  createdAt         DateTime @default(now()) @map("created_at")
  updatedAt         DateTime @updatedAt @map("updated_at")

  tenant Tenant @relation(fields: [tenantId], references: [id], onDelete: Cascade)

  @@unique([tenantId, provider])
  @@map("connections")
}

model TemplateConfig {
  id                String         @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId          String         @map("tenant_id") @db.Uuid
  signnowTemplateId String         @map("signnow_template_id")
  nameCache         String?        @map("name_cache")
  status            TemplateStatus @default(INACTIVE)
  createdAt         DateTime       @default(now()) @map("created_at")

  tenant        Tenant         @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  fieldMappings FieldMapping[]
  roles         TemplateRole[]
  signingJobs   SigningJob[]

  @@map("template_configs")
}

model FieldMapping {
  id               String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId         String @map("tenant_id") @db.Uuid
  templateConfigId String @map("template_config_id") @db.Uuid
  signnowField     String @map("signnow_field")
  source           Json

  templateConfig TemplateConfig @relation(fields: [templateConfigId], references: [id], onDelete: Cascade)

  @@map("field_mappings")
}

model TemplateRole {
  id               String @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId         String @map("tenant_id") @db.Uuid
  templateConfigId String @map("template_config_id") @db.Uuid
  role             String
  signingOrder     Int    @map("signing_order")
  signerSource     Json   @map("signer_source")

  templateConfig TemplateConfig @relation(fields: [templateConfigId], references: [id], onDelete: Cascade)

  @@map("template_roles")
}

model SigningJob {
  id                String    @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId          String    @map("tenant_id") @db.Uuid
  templateConfigId  String    @map("template_config_id") @db.Uuid
  hubspotObjectType String    @map("hubspot_object_type")
  hubspotObjectId   String    @map("hubspot_object_id")
  status            JobStatus @default(DRAFT)
  signnowDocumentId String?   @map("signnow_document_id")
  idempotencyKey    String    @unique @map("idempotency_key")
  createdBy         String?   @map("created_by")
  createdAt         DateTime  @default(now()) @map("created_at")
  updatedAt         DateTime  @updatedAt @map("updated_at")

  tenant         Tenant          @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  templateConfig TemplateConfig  @relation(fields: [templateConfigId], references: [id])
  signers        JobSigner[]
  signedDocument SignedDocument?

  @@map("signing_jobs")
}

model JobSigner {
  id           String       @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId     String       @map("tenant_id") @db.Uuid
  jobId        String       @map("job_id") @db.Uuid
  role         String
  email        String
  signingOrder Int          @map("signing_order")
  status       SignerStatus @default(PENDING)

  job SigningJob @relation(fields: [jobId], references: [id], onDelete: Cascade)

  @@map("job_signers")
}

model SignedDocument {
  id            String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId      String   @map("tenant_id") @db.Uuid
  jobId         String   @unique @map("job_id") @db.Uuid
  hubspotFileId String?  @map("hubspot_file_id")
  sha256Hash    String?  @map("sha256_hash")
  completedAt   DateTime? @map("completed_at")

  job SigningJob @relation(fields: [jobId], references: [id], onDelete: Cascade)

  @@map("signed_documents")
}

model WebhookEvent {
  id              String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId        String?  @map("tenant_id") @db.Uuid
  provider        Provider
  externalEventId String   @unique @map("external_event_id")
  payload         Json
  processedAt     DateTime? @map("processed_at")
  createdAt       DateTime @default(now()) @map("created_at")

  @@map("webhook_events")
}

model AuditLog {
  id        String   @id @default(dbgenerated("gen_random_uuid()")) @db.Uuid
  tenantId  String   @map("tenant_id") @db.Uuid
  jobId     String?  @map("job_id") @db.Uuid
  eventType String   @map("event_type")
  payload   Json
  createdAt DateTime @default(now()) @map("created_at")

  @@map("audit_log")
}
```

- [ ] **Step 2: Generar la migración inicial contra la DB de dev**

Run:
```bash
cd backend && pnpm exec dotenv -e ../.env -- prisma migrate dev --name init
```
Expected: crea `prisma/migrations/<timestamp>_init/migration.sql`, aplica a `signnow`, y genera el client. Sin errores.

- [ ] **Step 3: Verificar que las tablas existen**

Run:
```bash
docker compose exec -T postgres psql -U app_user -d signnow -c "\dt"
```
Expected: lista con `tenants`, `connections`, `template_configs`, `field_mappings`, `template_roles`, `signing_jobs`, `job_signers`, `signed_documents`, `webhook_events`, `audit_log`.

- [ ] **Step 4: Commit**

```bash
git add backend/prisma/schema.prisma backend/prisma/migrations
git commit -m "feat(db): prisma schema con todas las tablas + migración inicial"
```

---

## Task 5: Migración de RLS (políticas + FORCE)

**Files:**
- Create: `backend/prisma/migrations/<timestamp>_rls/migration.sql` (vía `--create-only`)

- [ ] **Step 1: Crear una migración vacía para editarla**

Run:
```bash
cd backend && pnpm exec dotenv -e ../.env -- prisma migrate dev --name rls --create-only
```
Expected: crea la carpeta `prisma/migrations/<timestamp>_rls/migration.sql` vacía, **sin aplicar** todavía.

- [ ] **Step 2: Escribir el SQL de RLS en ese `migration.sql`**

> Habilita RLS + FORCE en cada tabla con `tenant_id` y crea la política. `tenants` queda **sin** RLS (es el registro). `current_setting('app.current_tenant', true)` devuelve NULL si no está seteado (no falla).

```sql
-- Función helper: el tenant actual de la sesión/transacción
CREATE OR REPLACE FUNCTION current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT NULLIF(current_setting('app.current_tenant', true), '')::uuid
$$;

-- Macro manual por tabla: habilitar RLS, forzarlo (aplica al dueño) y política FOR ALL
-- connections
ALTER TABLE connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE connections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON connections
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- template_configs
ALTER TABLE template_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_configs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON template_configs
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- field_mappings
ALTER TABLE field_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE field_mappings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON field_mappings
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- template_roles
ALTER TABLE template_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE template_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON template_roles
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- signing_jobs
ALTER TABLE signing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE signing_jobs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON signing_jobs
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- job_signers
ALTER TABLE job_signers ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_signers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON job_signers
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- signed_documents
ALTER TABLE signed_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE signed_documents FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON signed_documents
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- audit_log
ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (tenant_id = current_tenant_id())
  WITH CHECK (tenant_id = current_tenant_id());

-- webhook_events: tenant_id es NULLABLE (puede llegar antes de resolver el tenant).
-- Política: visible si coincide el tenant O si tenant_id IS NULL (sin resolver aún).
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON webhook_events
  USING (tenant_id = current_tenant_id() OR tenant_id IS NULL)
  WITH CHECK (tenant_id = current_tenant_id() OR tenant_id IS NULL);
```

- [ ] **Step 3: Aplicar la migración**

Run:
```bash
cd backend && pnpm exec dotenv -e ../.env -- prisma migrate dev
```
Expected: aplica la migración `rls` sin errores.

- [ ] **Step 4: Verificar que las políticas existen**

Run:
```bash
docker compose exec -T postgres psql -U app_user -d signnow -c "SELECT tablename, policyname FROM pg_policies ORDER BY tablename;"
```
Expected: 9 filas con `policyname = tenant_isolation` (todas menos `tenants`).

- [ ] **Step 5: Commit**

```bash
git add backend/prisma/migrations
git commit -m "feat(db): RLS + FORCE + políticas de aislamiento por tenant"
```

---

## Task 6: Contexto de tenant (`withTenant`) + test de aislamiento RLS

**Files:**
- Create: `backend/src/db/client.ts`
- Create: `backend/src/db/tenant-context.ts`
- Create: `backend/test/global-setup.ts`
- Test: `backend/src/db/tenant-context.test.ts`

- [ ] **Step 1: Crear el global-setup y registrarlo en vitest**

Crear `backend/test/global-setup.ts` (aplica migraciones a la DB de test antes de la suite; `DATABASE_URL` viene de `.env.test` vía el script `test`):

```ts
import { execSync } from "node:child_process";

export default function setup() {
  execSync("pnpm exec prisma migrate deploy", { stdio: "inherit" });
}
```

Y registrar el globalSetup agregando esta línea dentro de `test:` en `backend/vitest.config.ts` (se añade ahora, cuando ya existen tests con DB; antes habría roto el test de config que no usa DB):

```ts
    globalSetup: "./test/global-setup.ts",
```

- [ ] **Step 2: Crear el cliente Prisma — `backend/src/db/client.ts`**

```ts
import { PrismaClient } from "@prisma/client";

export const prisma = new PrismaClient();
```

- [ ] **Step 3: Escribir el test de aislamiento que falla — `backend/src/db/tenant-context.test.ts`**

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "./client.js";
import { withTenant } from "./tenant-context.js";

describe("RLS / withTenant", () => {
  let tenantA: string;
  let tenantB: string;

  beforeAll(async () => {
    // tenants NO tiene RLS: se insertan directo
    const a = await prisma.tenant.create({ data: { name: "Tenant A" } });
    const b = await prisma.tenant.create({ data: { name: "Tenant B" } });
    tenantA = a.id;
    tenantB = b.id;

    // Cada template_config se crea bajo el contexto de su tenant
    await withTenant(tenantA, (tx) =>
      tx.templateConfig.create({ data: { tenantId: tenantA, signnowTemplateId: "tplA" } })
    );
    await withTenant(tenantB, (tx) =>
      tx.templateConfig.create({ data: { tenantId: tenantB, signnowTemplateId: "tplB" } })
    );
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await prisma.$disconnect();
  });

  it("bajo el contexto de A solo se ven las filas de A", async () => {
    const rows = await withTenant(tenantA, (tx) => tx.templateConfig.findMany());
    expect(rows).toHaveLength(1);
    expect(rows[0].signnowTemplateId).toBe("tplA");
  });

  it("el contexto de B no ve las filas de A", async () => {
    const rows = await withTenant(tenantB, (tx) => tx.templateConfig.findMany());
    expect(rows.every((r) => r.tenantId === tenantB)).toBe(true);
    expect(rows.find((r) => r.signnowTemplateId === "tplA")).toBeUndefined();
  });

  it("intentar escribir con tenant_id de otro tenant es bloqueado por WITH CHECK", async () => {
    await expect(
      withTenant(tenantA, (tx) =>
        tx.templateConfig.create({ data: { tenantId: tenantB, signnowTemplateId: "hack" } })
      )
    ).rejects.toThrow();
  });
});
```

- [ ] **Step 4: Correr el test para verificar que falla**

Run: `cd backend && pnpm test`
Expected: FAIL con "Cannot find module './tenant-context.js'".

- [ ] **Step 5: Implementar `backend/src/db/tenant-context.ts`**

```ts
import { Prisma } from "@prisma/client";
import { prisma } from "./client.js";

/**
 * Ejecuta `fn` dentro de una transacción con el contexto de tenant fijado.
 * `set_config(..., true)` lo limita a la transacción, por lo que las políticas
 * RLS basadas en current_tenant_id() filtran por este tenant.
 */
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT set_config('app.current_tenant', ${tenantId}, true)`;
    return fn(tx);
  });
}
```

- [ ] **Step 6: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test`
Expected: PASS (3 tests de RLS + 2 de config = 5 en total).

- [ ] **Step 7: Commit**

```bash
git add backend/src/db/client.ts backend/src/db/tenant-context.ts backend/src/db/tenant-context.test.ts backend/test/global-setup.ts
git commit -m "feat(db): helper withTenant + test de aislamiento RLS"
```

---

## Task 7: Fastify app + endpoint /health

**Files:**
- Create: `backend/src/server.ts`
- Create: `backend/src/index.ts`
- Test: `backend/src/server.test.ts`

- [ ] **Step 1: Escribir el test que falla — `backend/src/server.test.ts`**

```ts
import { describe, it, expect, afterAll } from "vitest";
import { buildServer } from "./server.js";

const app = buildServer();

afterAll(async () => {
  await app.close();
});

describe("GET /health", () => {
  it("responde 200 con status ok y chequeo de DB", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe("ok");
    expect(body.db).toBe("up");
  });
});
```

- [ ] **Step 2: Correr el test para verificar que falla**

Run: `cd backend && pnpm test src/server.test.ts`
Expected: FAIL con "Cannot find module './server.js'".

- [ ] **Step 3: Implementar `backend/src/server.ts`**

```ts
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "./db/client.js";

export function buildServer(): FastifyInstance {
  const app = Fastify({ logger: true });

  app.get("/health", async () => {
    let db = "down";
    try {
      await prisma.$queryRaw`SELECT 1`;
      db = "up";
    } catch {
      db = "down";
    }
    return { status: "ok", db };
  });

  return app;
}
```

- [ ] **Step 4: Correr el test para verificar que pasa**

Run: `cd backend && pnpm test src/server.test.ts`
Expected: PASS.

- [ ] **Step 5: Implementar el entrypoint `backend/src/index.ts`**

```ts
import { buildServer } from "./server.js";
import { env } from "./config/env.js";

const app = buildServer();

app
  .listen({ port: env.PORT, host: "0.0.0.0" })
  .then((addr) => app.log.info(`API escuchando en ${addr}`))
  .catch((err) => {
    app.log.error(err);
    process.exit(1);
  });
```

- [ ] **Step 6: Verificar arranque manual del servidor**

Run (con postgres/redis arriba y `.env` presente):
```bash
cd backend && pnpm exec dotenv -e ../.env -- tsx src/index.ts &
sleep 2 && curl -s localhost:3000/health && echo "" && kill %1
```
Expected: `{"status":"ok","db":"up"}`.

- [ ] **Step 7: Commit**

```bash
git add backend/src/server.ts backend/src/index.ts backend/src/server.test.ts
git commit -m "feat(api): Fastify server + endpoint /health"
```

---

## Task 8: Worker skeleton (BullMQ) + Dockerfile + servicios app/worker en compose

**Files:**
- Create: `backend/src/worker.ts`
- Create: `backend/Dockerfile`
- Modify: `docker-compose.yml` (agregar `app` y `worker`)

- [ ] **Step 1: Implementar el worker skeleton — `backend/src/worker.ts`**

```ts
import { Worker } from "bullmq";
import IORedis from "ioredis";
import { env } from "./config/env.js";

const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });

// Cola placeholder "noop" — en el Plan 4 se reemplaza por las colas reales.
const worker = new Worker(
  "noop",
  async (job) => {
    console.log(`[worker] procesando job ${job.id}`);
    return { ok: true };
  },
  { connection }
);

worker.on("ready", () => console.log("[worker] listo, conectado a Redis"));
worker.on("failed", (job, err) => console.error(`[worker] job ${job?.id} falló:`, err));

process.on("SIGTERM", async () => {
  await worker.close();
  await connection.quit();
  process.exit(0);
});
```

- [ ] **Step 2: Verificar que el worker arranca y conecta a Redis**

Run (con redis arriba):
```bash
cd backend && pnpm exec dotenv -e ../.env -- tsx src/worker.ts &
sleep 2
# Esperado en logs: "[worker] listo, conectado a Redis"
kill %1
```
Expected: imprime `[worker] listo, conectado a Redis`.

- [ ] **Step 3: Crear `backend/Dockerfile`**

```dockerfile
FROM node:20-slim AS base
RUN corepack enable && apt-get update && apt-get install -y openssl && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# Instalar deps del workspace backend
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY backend/package.json ./backend/
RUN pnpm install --filter backend --frozen-lockfile

# Copiar el código y generar Prisma client + build
COPY backend ./backend
RUN pnpm --filter backend prisma:generate && pnpm --filter backend build

WORKDIR /app/backend
# El comando por defecto arranca el API; el worker se overridea en compose
CMD ["node", "dist/index.js"]
```

- [ ] **Step 4: Agregar servicios `app` y `worker` a `docker-compose.yml`**

Agregar bajo `services:` (después de `redis`):

```yaml
  app:
    build:
      context: .
      dockerfile: backend/Dockerfile
    env_file: .env
    environment:
      DATABASE_URL: postgresql://app_user:app_password@postgres:5432/signnow
      REDIS_URL: redis://redis:6379
    command: sh -c "pnpm --filter backend migrate:deploy && node dist/index.js"
    working_dir: /app
    ports:
      - "3000:3000"
    depends_on:
      postgres:
        condition: service_healthy
      redis:
        condition: service_healthy

  worker:
    build:
      context: .
      dockerfile: backend/Dockerfile
    env_file: .env
    environment:
      DATABASE_URL: postgresql://app_user:app_password@postgres:5432/signnow
      REDIS_URL: redis://redis:6379
    command: node dist/worker.js
    working_dir: /app/backend
    depends_on:
      redis:
        condition: service_healthy
```

> Nota: `app` y `worker` usan hostnames internos (`postgres`, `redis`), no `localhost`. El `app` publica el puerto 3000 que el **Nginx del host** enruta (no hay contenedor proxy, ver spec §12).

- [ ] **Step 5: Verificar el build de las imágenes**

Run:
```bash
docker compose build app worker
```
Expected: ambas imágenes buildean sin errores.

- [ ] **Step 6: Verificar el stack completo levantado**

Run:
```bash
docker compose up -d
sleep 10
curl -s localhost:3000/health && echo ""
docker compose logs worker | grep "listo, conectado a Redis"
```
Expected: `{"status":"ok","db":"up"}` y el log del worker. Luego `docker compose down` para limpiar.

- [ ] **Step 7: Commit**

```bash
git add backend/src/worker.ts backend/Dockerfile docker-compose.yml
git commit -m "feat(infra): worker BullMQ skeleton + Dockerfile + servicios app/worker"
```

---

## Verificación final del Plan 1

- [ ] **Suite de tests completa pasa**

Run: `cd backend && pnpm test`
Expected: PASS — config (2) + RLS (3) + health (1) = 6 tests.

- [ ] **Typecheck limpio**

Run: `cd backend && pnpm typecheck`
Expected: sin errores.

- [ ] **Stack completo arranca por Docker** (Task 8, Step 6 confirmado).

**Entregable:** backend Fastify corriendo con PostgreSQL + Prisma, todas las tablas, **aislamiento multitenant verificado por test de RLS**, healthcheck, worker conectado a Redis, y `docker-compose` que levanta todo. Base lista para el Plan 2 (conexiones + clientes de API).
