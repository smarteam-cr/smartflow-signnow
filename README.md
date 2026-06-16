# SignNow ↔ HubSpot Connector

Integración multitenant que conecta **HubSpot** con **SignNow** para enviar documentos a firma desde un Deal de HubSpot, hacerles seguimiento y devolver el PDF firmado a HubSpot. Está pensada como SaaS multicliente desde el día 1 (un cliente hoy, varios mañana), con aislamiento por tenant a nivel de base de datos.

> Estado: **fundación + conexiones a API** funcionando (ver [Estado actual](#estado-actual)). El flujo completo de firma se construye en fases posteriores.

---

## ¿Qué hace hoy?

- Levanta una API (Fastify) con `GET /health`.
- Guarda tokens de SignNow/HubSpot **cifrados y aislados por cliente** en PostgreSQL (Row-Level Security).
- Se autentica contra **SignNow** (OAuth) y **HubSpot** (app privada) y **lee datos reales**: lista las plantillas de SignNow y lee un Deal de HubSpot.
- Incluye un comando `verify` que prueba esa conexión end-to-end.

---

## Stack y dependencias externas

| Componente | Tecnología |
|---|---|
| Lenguaje | Node.js 20+ · TypeScript 5 (ESM / NodeNext) |
| Gestor de paquetes | pnpm 9 (monorepo / workspaces) |
| API HTTP | Fastify 5 |
| Base de datos | PostgreSQL 16 + Prisma 6 (con Row-Level Security) |
| Cola / cache / locks | Redis 7 + BullMQ |
| Validación | zod |
| Tests | Vitest 2 |
| Infra local | Docker Compose |
| Servicios externos | **SignNow API**, **HubSpot API** |

No usa WordPress ni ningún CMS.

---

## Requisitos previos

- **Node.js 20+** y **pnpm 9** (`npm i -g pnpm`).
- **Docker** + Docker Compose (para PostgreSQL y Redis).
- Para el demo `verify`: una cuenta **developer de SignNow** y un **portal de HubSpot** (ver [Variables de entorno](#variables-de-entorno)).

---

## Instalación

```bash
pnpm install                 # instala dependencias del monorepo
cp .env.example .env         # crea tu .env local (NO se commitea)
# genera la master key de cifrado y pégala en TOKEN_ENCRYPTION_KEY:
openssl rand -base64 32
docker compose up -d postgres redis   # levanta BD y Redis
cd backend && pnpm prisma:generate    # genera el cliente Prisma
pnpm migrate:deploy                   # aplica las migraciones (incl. RLS)
```

---

## Variables de entorno

Se configuran en `.env` (en la raíz; **gitignored**, nunca se sube). La plantilla está en `.env.example`.

| Variable | Obligatoria | Descripción |
|---|---|---|
| `DATABASE_URL` | Sí | Conexión PostgreSQL (el app usa el rol `app_user`, sujeto a RLS). |
| `REDIS_URL` | Sí | Conexión Redis. |
| `PORT` | Sí | Puerto del API (default 3000). |
| `NODE_ENV` | Sí | `development` / `production`. |
| `TOKEN_ENCRYPTION_KEY` | Sí | Master key de 32 bytes en base64 para cifrar tokens. Generar con `openssl rand -base64 32`. |
| `SIGNNOW_API_BASE` | Solo `verify` | Base de la API SignNow (`https://api.signnow.com`). |
| `SIGNNOW_BASIC_AUTH_TOKEN` | Solo `verify` | Basic Authorization Token del API Dashboard de SignNow. |
| `SIGNNOW_DEMO_USERNAME` / `SIGNNOW_DEMO_PASSWORD` | Solo `verify` | Credenciales de la cuenta SignNow (solo para el bootstrap del demo). |
| `HUBSPOT_API_BASE` | Solo `verify` | Base de la API HubSpot (`https://api.hubapi.com`, o `api-eu1` si el portal es EU). |
| `HUBSPOT_PRIVATE_APP_TOKEN` | Solo `verify` | Access token de una app privada de HubSpot (scope `crm.objects.deals.read`). |
| `HUBSPOT_DEMO_DEAL_ID` | Solo `verify` | ID de un Deal real del portal para la demo. |

> Las variables del API (server/worker) son obligatorias; las de SignNow/HubSpot **solo las exige el comando `verify`** — el server y el worker arrancan sin ellas.

---

## Ejecución

Todos los scripts se corren desde `backend/` (o con `pnpm --filter backend <script>` desde la raíz).

```bash
cd backend
pnpm dev          # API en modo watch (http://localhost:3000/health)
pnpm worker       # worker de BullMQ
pnpm test         # corre toda la suite de tests (necesita postgres+redis arriba)
pnpm typecheck    # chequeo de tipos
pnpm verify       # DEMO: conecta a SignNow+HubSpot reales y lee datos (requiere .env lleno)
```

Con Docker (API + worker + BD + Redis):

```bash
docker compose up --build
```

### Ambientes

- **development** — local, con `docker compose` (PostgreSQL en el puerto host **5433**, Redis 6379).
- **test** — usa `.env.test`; la suite levanta la BD de prueba vía Prisma.
- **production** — empaquetado con `backend/Dockerfile`; las variables vienen del entorno (no del repo).

---

## Estado actual

✅ **Hecho**
- API Fastify + `/health` (responde 503 si la BD está caída).
- Esquema de datos completo + migraciones, con **RLS** y el helper `withTenant` como única frontera de tenant.
- Bóveda de tokens (AES-256-GCM) y repositorio de conexiones cifrado por tenant.
- Auth SignNow (password + refresh grant) con **lock distribuido en Redis** (el refresh token es de un solo uso).
- Clientes SignNow (usuario, plantillas) y HubSpot (leer deal).
- Comando `verify` (demo end-to-end). Suite de **44 tests** + typecheck en verde.

⏳ **Pendiente** (fases siguientes) — ver [Pendientes y recomendaciones](#pendientes-riesgos-y-recomendaciones).

Para el detalle de arquitectura, ver **[ARCHITECTURE.md](./ARCHITECTURE.md)**.

---

## Pendientes, riesgos y recomendaciones

### Tareas pendientes
- **Card de HubSpot (UI Extension)** sobre el Deal para disparar el envío a firma.
- **Configuración de plantillas**: mapeo de campos, roles/orden de firmantes (`template_configs`, `field_mappings`, `template_roles` ya están en el esquema, sin lógica aún).
- **Flujo de firma**: crear el documento en SignNow desde una plantilla, prellenar, invitar a firmar (`signing_jobs`, `job_signers`).
- **Webhooks** de SignNow para seguir el estado de firma + **writeback** del PDF firmado a HubSpot Files.
- **OAuth `authorization_code`** (pantalla de consentimiento) para el onboarding real de clientes; hoy el demo usa password grant.
- **Validación de firma `X-HubSpot-Signature-v3`** en los endpoints que reciban llamadas del card.

### Riesgos / incidencias conocidas
- El **modelo de tenancy de SignNow en producción** aún debe cerrarse con el equipo de partners de SignNow (quién paga el plan de API y si la app vive en la cuenta del cliente). Impacta dónde se guarda el Basic token. Ver ARCHITECTURE.md → *Decisiones pendientes*.
- Los **rate limits de producción de SignNow** no están documentados; por eso todas las llamadas pasan por un helper con retry/backoff.
- El cifrado usa una **master key en `.env`** (MVP). Para producción se recomienda migrar a un KMS.

### Dependencias con terceros
- **SignNow API** (cuenta + plan de API). **HubSpot API** (portal + app privada/pública).

---

## Documentación interna

- `docs/superpowers/specs/` — diseño detallado del MVP.
- `docs/superpowers/plans/` — planes de implementación por fase.
- `.context/` — notas de referencia de las APIs de SignNow y HubSpot.
