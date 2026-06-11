 # Integración HubSpot ↔ SignNow — Diseño del MVP (multitenant-ready)

- **Fecha:** 2026-06-11
- **Estado:** Aprobado para pasar a plan de implementación
- **Tipo:** Spec de diseño (Fase 1 / MVP)

---

## 1. Resumen

Integración que permite, **desde una card en el Deal/Contacto de HubSpot**, seleccionar una plantilla de documento (alojada en SignNow), **prellenarla con la data del negocio y sus asociaciones**, y **enviarla a firmar por correo** a uno o varios firmantes. El sistema **sigue los estados** vía webhooks y, al completarse la firma, **guarda el PDF firmado en los Files del portal de HubSpot** del cliente, junto con su rastro de auditoría.

El producto nace con **un solo cliente (tenant)**, pero se diseña **multitenant desde el día 1** para que escalar a un SaaS no implique reescribir. La regla rectora es **configuración sobre código**: lo que cambia entre clientes es *data/config* en la base de datos, nunca un fork del código.

### Objetivo de negocio
- Eliminar el trabajo manual de generar y enviar documentos a firma a partir de data que ya vive en HubSpot.
- Tener una base que escale a múltiples clientes sin retrabajo.

### No-objetivos (Fase 1)
- No es un editor de documentos propio (Método B / Puppeteer) — diferido.
- No es un portal autoservicio para que el tenant se configure solo — diferido.
- No es una app pública de Marketplace todavía — se diseña para serlo, se despliega como privada.

---

## 2. Alcance

### Entra en el MVP
- 1 tenant real (app **privada** de HubSpot) **modelado como multitenant**.
- Conexión por tenant a **SignNow (BYO)** y a **HubSpot**, con tokens cifrados.
- **Descubrimiento dinámico** de plantillas desde SignNow (dropdown en la card).
- **Mapeo** de campos y roles de firmante (incluye **datos por asociación**: contacto, empresa, owner, line items).
- **Envío a firmar por correo**, multi-firmante con roles/orden.
- **Procesamiento asíncrono** del envío y de webhooks vía **BullMQ + Redis**.
- **Webhooks** de SignNow con validación, idempotencia y máquina de estados.
- **Writeback**: PDF firmado → **Files de HubSpot** + metadata de auditoría (hash).
- **Despliegue en Docker** sobre el servidor Hostinger existente.
- **Backups** automáticos de Postgres.

### NO entra (fases posteriores)
- Método B: generación de PDF por backend (Puppeteer/HTML→PDF).
- Interfaces formales (`DocumentSource`, `JobQueue`) — se difieren hasta tener 2ª implementación.
- Rate-limit / fairness por tenant.
- UI de autoservicio / portal del tenant.
- App pública de HubSpot (OAuth Marketplace).
- Billing (Stripe).
- Auto-mapeo por convención de nombres.
- KMS en la nube (se arranca con secret de Docker).
- PgBouncer, HA, multi-región.

---

## 3. Decisiones tomadas (log)

| # | Decisión | Razón |
|---|----------|-------|
| D1 | **BYO**: cada tenant trae su cuenta SignNow | El tenant paga SignNow; nosotros cobramos el software |
| D2 | HubSpot **privada hoy → pública después** | Modelar tokens por tenant desde día 1; cambiar solo la obtención del token al saltar a pública |
| D3 | Firma por **invitación de correo** | Firmantes remotos sin cuenta; roles/orden nativos |
| D4 | **Método A** (plantillas en SignNow) para el MVP | Mucho menos que construir; B se difiere detrás de un límite de módulo |
| D5 | **Node + TypeScript**, **PostgreSQL + Prisma** | Comparte lenguaje con HubSpot UI Extensions; Postgres da RLS e integridad relacional |
| D6 | **Shared DB + `tenant_id` + RLS** | Aislamiento reforzado en la propia BD; un cliente hoy, N mañana sin migración traumática |
| D7 | **Config sobre código** | Plantillas/mapeos/roles son data; lógica divergente → Strategy (diferida) |
| D8 | **Descubrimiento dinámico** de plantillas (GET a SignNow) | No sembrar `template_id` a mano; el catálogo vive en SignNow |
| D9 | Mapeo vive en **BD**, autorado por herramienta interna (no en el repo) | Onboarding sin deploy; sin data de tenant en el código fuente |
| D10 | Writeback a **Files de HubSpot** | Es el dato del tenant, su retención; no necesitamos object storage propio para esto |
| D11 | **BullMQ + Redis desde el día 1** | Gratis en Docker; reliability real (retries) con volumen=1; load-bearing → caro de retrofitear |
| D12 | Self-host en **Hostinger + Docker** | Servidor existente con 15 GiB RAM; MVP a prod con ~$0 de infra nueva |

---

## 4. Arquitectura

### 4.1 Diagrama de componentes

```
┌─ HubSpot (portal del tenant) ──────────────────────────┐
│   UI Extension (card del Deal)        Files (PDF firmado)│
└───────┬───────────────────────────────────▲────────────┘
        │ (1) "enviar a firmar"              │ (7) writeback
        │  + firma HubSpot (sig-v3)          │
┌───────▼────────────────────────────────────┴───────────┐
│  BACKEND (Node/TS, stateless, escala horizontal)        │
│                                                          │
│   API/BFF ──(2) crea job──► [ COLA BullMQ ] ──► WORKERS  │
│      │     ◄─ 202 "queued"                  (retry/      │
│      │                                       backoff)    │
│      ▼                                         │  │      │
│   Postgres+RLS    Redis (cola+cache+locks)     │  │      │
│      ▲                                    (3)  │  │ (4)(5)│
│   Webhooks ◄──(6) eventos──┐          data HubSpot│ crear+│
└─────────────────────────────┼────────────────┼───┼─enviar┘
                              │                ▼   ▼
                        SignNow ◄────────  HubSpot  SignNow
```

### 4.2 Módulos (Single Responsibility)

| Módulo | Única responsabilidad |
|--------|----------------------|
| `connections` | Bóveda de tokens cifrados (HubSpot+SignNow) por tenant; refresh; obtención de token abstraída (privada→pública) |
| `hubspot` | Cliente: leer propiedades del deal, resolver asociaciones (contacts/company/line items), owners, subir a Files |
| `templates` | Descubrir plantillas (GET SignNow) + cache + CRUD de config y mapeos |
| `mapping` | **Resolver**: data del deal + asociaciones + `source` → valores de campos y firmantes |
| `signnow` | Crear doc desde plantilla, prellenar campos, crear invitación por correo |
| `webhooks` | Recibir, validar firma (HMAC), idempotencia, **encolar** y responder rápido |
| `jobs` | Máquina de estados del envío |
| `writeback` | Descargar PDF firmado → Files de HubSpot + metadata/hash de auditoría |
| `audit` | Log inmutable por tenant |
| `worker` | Consumidores BullMQ (envíos y webhooks) con retry/backoff y dead-letter |

> **Nota de altitud:** se usa **BullMQ directo** dentro de `signnow`/`webhooks`/`worker`. No se crea una interfaz `JobQueue` todavía — el límite de módulo localiza un cambio futuro. (Config sobre código; difiere lo barato de agregar después.)

---

## 5. Modelo de datos

Todas las tablas llevan `tenant_id` y **RLS de Postgres** (salvo `tenants`). El `tenant_id` se fija por contexto de sesión en cada request/worker.

```
tenants            (id, name, status, created_at)

connections        (id, tenant_id, provider['hubspot'|'signnow'],
                    access_token_cifrado, refresh_token_cifrado, expires_at, scopes)

template_configs   (id, tenant_id, signnow_template_id, name_cache,
                    status['active'|'inactive'], created_at)

field_mappings     (id, template_config_id, signnow_field, source JSONB)
                    -- source = expresión de origen (ver §6)

template_roles     (id, template_config_id, role, signing_order, signer_source JSONB)

signing_jobs       (id, tenant_id, template_config_id, hubspot_object_type,
                    hubspot_object_id, status, signnow_document_id,
                    idempotency_key UNIQUE, created_by, created_at, updated_at)

job_signers        (id, job_id, role, email, signing_order, status)

signed_documents   (id, job_id, hubspot_file_id, sha256_hash, completed_at)
                    -- el binario vive en HubSpot Files; aquí solo metadata/auditoría

webhook_events     (id, tenant_id, provider, external_event_id UNIQUE,
                    payload JSONB, processed_at)   -- idempotencia

audit_log          (id, tenant_id, job_id, event_type, payload JSONB, created_at)
                    -- inmutable (append-only)
```

**Cifrado de tokens:** envelope encryption a nivel de aplicación. La master key vive **fuera de la BD**, en el **`.env` del backend** para el MVP (KMS en la nube como hardening posterior). Si roban un dump de la BD, sin la key los tokens son inútiles.

> **`.env` vs Docker secret y multitenancy:** usar `.env` **no afecta el multitenant**. El `.env` solo guarda secretos **a nivel de app** (master key, URLs de BD/Redis, el `client_id`/`secret` de la API app de SignNow, el token de la app privada de HubSpot y su client secret para validar la firma). Los secretos **por tenant** (refresh tokens de SignNow/HubSpot) viven **cifrados en la BD**, no en `.env`. Requisitos del `.env`: gitignored, `chmod 600`, master key aleatoria fuerte, y **excluirlo de logs y de Sentry**.

---

## 6. Modelo de mapeo (campos y asociaciones)

### 6.1 Idea central

El nombre del campo de SignNow es **solo un dato en una fila**. No existe una lista global de campos. La granularidad es **(tenant → plantilla → campo)**; cada nivel es solo filas. El motor es un **intérprete genérico**: lee pares `(signnow_field, source)` y los ejecuta. Agregar plantilla o tenant = agregar filas, **sin código**.

### 6.2 La "expresión de origen" (`source`)

La data de un documento no vive solo en el deal: gran parte llega por **asociación** (contactos, empresa, owner, line items). Por eso `source` es un descriptor, no un nombre plano:

```jsonc
{
  "from": "contact",          // deal | contact | company | owner | line_items
  "select": "primary",        // primary | "label:<etiqueta>" | first   (cuando hay varios)
  "property": ["firstname", "lastname"],
  "transform": "join:' '",    // join | date:DD/MM/YYYY | currency:USD | upper | ...
  "fallback": ""              // valor por defecto si viene vacío
}
```

Ejemplos:

| Campo en el doc | `source` |
|---|---|
| Monto | `{from:deal, property:amount, transform:currency:USD}` |
| Fecha | `{from:deal, property:closedate, transform:date:DD/MM/YYYY}` |
| Nombre cliente | `{from:contact, select:primary, property:[firstname,lastname], transform:join:' '}` |
| Empresa | `{from:company, select:primary, property:name}` |
| Asesor | `{from:owner, property:firstname}` |
| Firmante por etiqueta | `{from:contact, select:"label:Firmante", property:email}` |

### 6.3 Roles de firmante: mismo modelo

```jsonc
{ "role": "Cliente",  "signer_source": {from:contact, select:primary, property:email} }
{ "role": "Vendedor", "signer_source": {from:owner, property:email} }
```

*Quién firma* se resuelve con el mismo motor que *con qué se llena*.

### 6.4 El resolver (runtime)

```
dado deal_id + el mapeo de la plantilla:
  1. lee las propiedades necesarias del deal
  2. trae asociaciones (HubSpot Associations API v4): deal→contacts, deal→company, deal→line_items
  3. trae el owner por hubspot_owner_id (Owners API)
  4. arma el contexto: { deal, contacts[], company, owner, lineItems[] }
  5. por cada mapeo: select del registro → lee property → aplica transform → valor
  6. produce { signnow_field: valor, ... } → prellena SignNow
  7. por cada role: resuelve el email del firmante igual
```

### 6.5 Limitación honesta del Método A

Los **line items son una lista (1..N)**. Una plantilla fija de SignNow soporta un **número fijo** de slots, no una tabla dinámica de N filas. Para tablas verdaderamente variables → **Método B** (diferido). En el MVP: campos escalares de deal/contact/company/owner, y opcionalmente slots fijos de line items si la plantilla los define.

### 6.6 Ejemplo multitenant (prueba de que escala)

Dos tenants, cuatro plantillas, nombres y necesidades distintas conviven sin colisión:

```
template_configs:
  acme · A1 "Contrato de arrendamiento" · sn_aaa
  acme · A2 "Promesa de compraventa"    · sn_bbb
  beta · B1 "Propuesta de servicios"    · sn_ccc
  beta · B2 "NDA"                       · sn_ddd

field_mappings (template_id · signnow_field · source):
  A1 · arrendatario       · {from:contact, select:primary, property:[firstname,lastname], transform:join}
  A1 · valor_canon        · {from:deal, property:amount, transform:currency}
  A1 · direccion_inmueble · {from:deal, property:direccion__c}            (custom de ACME)
  A2 · comprador          · {from:contact, select:"label:Comprador", property:[firstname,lastname]}
  A2 · matricula          · {from:deal, property:matricula__c}
  B1 · cliente            · {from:company, select:primary, property:name}
  B1 · plazo_dias         · {from:deal, property:plazo_entrega__c}        (custom de BETA)
  B2 · parte_receptora    · {from:contact, select:primary, property:[firstname,lastname]}
```

Nombres arbitrarios por plantilla, propiedades custom por tenant, aislamiento por `tenant_id`+RLS. El motor nunca conoce esos nombres de antemano: los lee de las filas. Los nombres de campo **se descubren desde SignNow** al configurar (GET de la plantilla), no se teclean a mano.

---

## 7. Flujos end-to-end

### 7.1 Onboarding de un tenant (Fase 1, herramienta interna)
1. Crear `tenant`.
2. Conectar HubSpot y SignNow → guardar tokens cifrados.
3. Por cada plantilla: GET a SignNow → traer sus campos → adjuntar un `source` a cada uno (mapeo) → definir roles → marcar `active`.
4. Autorado con **Prisma Studio / admin interno** (no archivos en el repo, no SQL a mano).

### 7.2 Envío a firmar (asíncrono)
1. Asesor abre un Deal → la card lista plantillas `active` del tenant (cache de §4).
2. Confirma firmantes → dispara "Enviar a firmar" → llama al backend con **`hubspot.fetch()`** (único método permitido en la card; la URL va allowlisteada en `permittedUrls`).
3. Backend **valida la firma de HubSpot** (`X-HubSpot-Signature-v3`, HMAC-SHA256) → resuelve el tenant → crea `signing_job` (`queued`) con `idempotency_key`, responde **202**.
4. Worker toma el job → resolver (§6.4) → `POST /template/{id}/copy` → `PUT /v2/documents/{id}/prefill-texts` (solo campos `text`) → `POST /document/{id}/invite` (por rol/orden) → `status=sent` + audit.

### 7.3 Webhooks
0. Suscripción **a nivel de app** (auth Basic) vía `POST /api/v2/events` con `event: document.complete`, `action: callback`, `attributes.callback` (HTTPS) y `secret_key`. Se suscribe **una vez**, no por documento.
1. SignNow envía eventos → endpoint **valida el `secret_key`/firma** → dedup por `external_event_id` → **encola** → responde **2xx rápido** (SignNow reintenta ante no-2xx).
2. Worker procesa el evento → resuelve `document_id → signing_job/Deal` → actualiza la máquina de estados.

### 7.4 Writeback
1. Al evento `document.complete`: worker descarga el PDF (`GET /document/{id}/download?type=collapsed`) → **sube a Files** (`POST /files/v3/files`) → **crea una nota asociada al Deal** con `hs_attachment_ids` (`POST /crm/v3/objects/notes`, associationTypeId nota→deal ≈ **214**, confirmar vía endpoint de labels) → opcional: `PATCH` propiedad custom `estado_firma` del Deal → guarda `signed_documents` (file_id + **hash SHA-256**) → `status=completed → written_back`.

### 7.5 Máquina de estados
```
draft → queued → sent → (signed | declined) → completed → written_back
                   └────────────► failed (agota reintentos; re-enviable)
```

---

## 8. Concurrencia y procesamiento asíncrono

El trabajo lento son las **llamadas a APIs externas con rate limit** (HubSpot + SignNow), no la BD. Por eso el envío es **asíncrono**: la API solo hace un INSERT rápido y responde `202`; los workers procesan a ritmo controlado.

- **Backpressure**: la cola absorbe picos (varios asesores / varios tenants a la vez) sin rebasar rate limits ni agotar el pool de conexiones.
- **Retries con backoff**: ante 429/5xx transitorios, no se pierde un envío.
- **Idempotencia**:
  - Envío: `idempotency_key = hash(deal_id + template + token)` con UNIQUE en `signing_jobs` (evita doble-click / doble-worker).
  - Webhooks: UNIQUE en `external_event_id`.
- **Webhooks fast-ack**: recibir → encolar → 200 inmediato (SignNow reintenta si tardas).
- **Dead-letter**: job que agota reintentos → `failed`, visible y re-enviable; nunca se pierde en silencio.

Diferido (entra con el 2º tenant): rate-limit/fairness por tenant (BullMQ groups), PgBouncer.

---

## 9. Seguridad y OWASP

| Riesgo (OWASP Top 10) | Mitigación |
|---|---|
| A01 Broken Access Control | `tenant_id` + **RLS**; queries con contexto de tenant; authz en endpoints admin |
| A02 Cryptographic Failures | Tokens **envelope-encrypted**; master key fuera de la BD (`.env` → KMS); TLS |
| A03 Injection | Prisma parametrizado; validación de input con **zod** |
| A04 Insecure Design | Máquina de estados; **idempotencia**; scopes OAuth mínimos |
| A05 Misconfiguration | **Sin secretos ni data de tenant en el repo**; env/secret; security headers |
| A07 Auth Failures | OAuth delegado a HubSpot/SignNow; **validación de `X-HubSpot-Signature-v3`** en la card; `secret_key`/firma en webhooks SignNow |
| A08 Data Integrity | Validación de firma de webhook; **hash SHA-256** del PDF firmado |
| A09 Logging/Monitoring | Audit log inmutable; logs estructurados; Sentry |
| A10 SSRF | Relevante al activar Método B (Puppeteer); se blinda entonces |

**Reglas de oro:**
- El repo solo contiene **código genérico** + referencias (no valores) de secretos.
- Lo que cambia por cliente → **BD**. Lo secreto → **cifrado**, key en secret/KMS.
- Aislamiento por `tenant_id` + RLS en todas las tablas.

---

## 10. Multitenancy

- **Aislamiento**: `tenant_id` en todo + RLS (defensa en profundidad en la BD).
- **BYO**: tokens por tenant; cada uno opera contra su propia cuenta SignNow/HubSpot.
- **Auth SignNow (refinado de `.context`)**: **una sola API app de Smarteam** (`client_id`/`secret`) + flujo **authorization_code** por tenant → se guarda un `refresh_token` cifrado por tenant (no se guardan usuario/contraseña del cliente). Access token ≈ **30 días**; refrescar proactivamente.
- ⚠️ **Refresh token de un solo uso**: en workers/multitenant hay que **serializar el refresh por tenant** con un **lock distribuido (Redis)** — refresh concurrente rompe la cadena y obliga a re-autenticar.
- ⚠️ **Vecino ruidoso**: la cuota de rate limit de SignNow es **por API app** (compartida entre tenants). Refuerza la necesidad del **rate-limiter por tenant** (diferido a Fase 2, pero el riesgo queda anotado).
- **Privada → pública (HubSpot)**: la obtención del token está aislada en `connections`; pasar a OAuth (v3) cambia *cómo se obtiene*, no cómo se guarda ni se usa.
- **Onboarding sin deploy**: dar de alta un tenant/plantilla es agregar *data*, no código.

---

## 11. Personalización sin forks (config sobre código)

Lo particular de cada cliente se resuelve en tres capas, sin tocar el núcleo:
1. **Config por tenant** (settings/JSONB): branding, flags, opciones.
2. **Data configurable**: plantillas, mapeos (`source`), roles. (El grueso de "lo distinto".)
3. **Puntos de extensión (Strategy)** para lógica genuinamente divergente — **diferidos** hasta que aparezca el primer caso real (ej. `DocumentSource` cuando entre el Método B). Open/Closed Principle.

Señal de alarma a evitar: copiar el repo o regar `if (tenant === 'X')`. Lo particular va a config o a una estrategia aislada.

---

## 12. Infraestructura y despliegue

Self-host en el servidor **Hostinger** existente (15 GiB RAM, 13 GiB libres), con **Docker** (práctica estándar del equipo). Costo de infra nueva para el MVP: **~$0**.

```
docker-compose (expone solo un puerto; el Nginx del servidor hace TLS y proxy):
  app       (API/BFF + webhooks)    Node/TS — publica un puerto (ej. 3000)
  worker    (consumidores BullMQ)   escala con réplicas — sin puerto
  postgres  (BD + RLS)              contenedor
  redis     (cola + cache + locks)  contenedor
```

- **Proxy/TLS — usamos el Nginx del servidor (no un contenedor proxy):** igual que tus otros proyectos, el `app` **publica un puerto** y el **Nginx del host** termina TLS y enruta el dominio (a definir al subir a prod) → ese puerto. **No se incluye proxy en el compose.** Único requisito: el endpoint de webhooks (`/webhooks/signnow`) debe quedar **públicamente accesible** por Nginx, porque SignNow lo llama.
- **Secretos vía `.env`** (no Docker secrets): ver nota en §5. No afecta multitenancy.
- **Backups (obligatorio)**: `pg_dump` automático nightly a storage externo — se guardan contratos firmados y el audit trail legal; perder la BD = perder la trazabilidad.
- **Swapfile** pequeño recomendado (el servidor tiene Swap en 0).
- **Escalado**: app/worker stateless → más réplicas; Postgres/Redis self-host → migrables a gestionado (Neon/Upstash) cuando los ingresos lo justifiquen, sin reescribir.

---

## 13. Stack técnico

- **Lenguaje:** Node + TypeScript
- **Backend/API:** **Fastify** (API/BFF + endpoint de webhooks)
- **ORM/BD:** Prisma + PostgreSQL (a confirmar formalmente, ver §15)
- **Cola/locks/cache:** BullMQ + Redis (Redis también para el **lock de refresh** por tenant)
- **Validación:** zod
- **HubSpot:** UI Extensions (React, `@hubspot/ui-extensions`) · CLI `@hubspot/cli` · backend `@hubspot/api-client` (Associations v4 ≥ v9) · **`platformVersion: 2026.03`**
- **SignNow:** REST directo o `@signnow/api-sdk` (cliente delgado tipado)
- **Errores:** Sentry (free tier)
- **Infra:** Docker / docker-compose en Hostinger; TLS/proxy por Nginx del host; dominio a definir al subir a prod
- **Testing:** unit (mapeo/resolver) · integración (HubSpot/SignNow con sandbox/mocks) · E2E (Playwright en la card)

### 13.1 Estructura del repo — **mono-repo con workspaces (pnpm)**

```
<repo>/                          # un solo repo git
├── pnpm-workspace.yaml
├── packages/shared/             # tipos TS compartidos card ↔ backend (DTO /sign/send, source/mapping)
├── hubspot-app/                 # Project de HubSpot (lo que sube `hs project upload`)
│   ├── hsproject.json
│   └── src/app/  (app-hsmeta.json, extensions/DealCard.jsx)
└── backend/                     # el conector (deploy por Docker, aparte)
    ├── src/  (connections/ hubspot/ templates/ mapping/ signnow/
    │          webhooks/ jobs/ writeback/ audit/ worker/ api/)
    ├── prisma/  · Dockerfile · docker-compose.yml
```

- **Tipos compartidos** en `packages/shared` → una sola fuente de verdad card↔backend, sin drift.
- El CLI de HubSpot solo mira `hubspot-app/`; el backend se despliega por Docker aparte. **No anidar** el backend dentro del Project.

> **Referencia de API viva:** `.context/signnow-api-context.md` y `.context/hubspot-api-context.md` contienen endpoints, curls y gotchas confirmados. Son la guía de implementación de los módulos `signnow`/`hubspot`/`webhooks`/`writeback`.

---

## 14. Roadmap por fases

| Fase | Contenido |
|---|---|
| **1 — MVP (este spec)** | 1 tenant (app privada, modelado multitenant); conexiones BYO; descubrimiento + mapeo (admin interno); envío por correo multi-firmante; cola async; webhooks + estados; writeback a Files; backups; Docker |
| **2 — Multitenant operativo** | App pública HubSpot (OAuth); rate-limit/fairness por tenant; UI de autoservicio de mapeos/plantillas; observabilidad ampliada |
| **3 — Documentos avanzados** | Método B (Puppeteer/HTML→PDF) detrás de `DocumentSource`; tablas dinámicas / line items variables |
| **4 — Negocio** | Billing (Stripe); branding/white-label por tenant; KMS en la nube; HA/PgBouncer |

---

## 15. Preguntas abiertas / a confirmar

1. **Postgres**: confirmación formal del equipo (probable sí).
2. **Lista real de campos del primer cliente**: depende de su documento. Se define en el onboarding; se introspecta su HubSpot real con el **MCP de HubSpot** para construir el primer mapeo.
3. **Firma de la card**: confirmar el algoritmo/versión exactos de **`X-HubSpot-Signature-v3`** (utilidades en `@hubspot/api-client`).
4. **Webhooks SignNow**: confirmar nombres exactos de eventos (Webhooks 2.0) y el mecanismo de validación del `secret_key`.
5. **Credenciales**: app privada de HubSpot (token + client secret) y API app de SignNow (`client_id`/`secret`/Basic) del primer tenant + cuentas sandbox.
6. **`associationTypeId` nota→deal** (≈214): confirmar vía `GET /crm/v4/associations/notes/deals/labels`.
7. **Nombres exactos de scopes** de HubSpot y **OAuth v3 path** (para Fase 2 pública).
8. ✅ *(resuelto)* Adjuntar PDF al Deal = **Files + nota con `hs_attachment_ids` asociada al deal** (§7.4).

---

## 16. Checklist de principios transversales

- [x] **Modularidad / SRP** — cada módulo una responsabilidad
- [x] **DRY** — un motor genérico; lo distinto es data/config
- [x] **Config sobre código** — plantillas/mapeos/roles en BD
- [x] **Multitenant** — `tenant_id` + RLS; tokens por tenant
- [x] **SaaS** — onboarding sin deploy; privada→pública
- [x] **Escalabilidad** — stateless + cola + cache; self-host → gestionado sin reescribir
- [x] **Seguridad / OWASP** — cifrado, RLS, HMAC, idempotencia, audit, sin secretos en repo
- [x] **YAGNI** — diferido lo especulativo (Método B, interfaces, fairness, billing)
