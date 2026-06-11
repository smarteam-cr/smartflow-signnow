
# HubSpot API + CLI/UI Extensions — Contexto para agente de IA

> **Propósito.** Contexto de referencia para un agente de IA que implementa el **lado HubSpot** del conector HubSpot ↔ SignNow descrito en `plan.md`. Es el complemento del `signnow-api-context.md`: aquel cubre SignNow, este cubre HubSpot (auth, CRM/Associations/Files, la card por CLI y la arquitectura). Prosa en español; lo técnico (endpoints, JSON, curls, comandos) en inglés.
>
> **Confianza.** ✅ = confirmado contra docs/SDKs oficiales. ⚠️ = inferido o con variantes (typeIds, paths de OAuth v3, firma exacta) → confirmar contra `https://developers.hubspot.com/docs` antes de producción. Fuente de verdad alterna: el **MCP oficial de HubSpot** (ver §11).
>
> **Base URL de todas las APIs REST:** `https://api.hubapi.com` (región US). Cuentas EU usan `api-eu1.hubapi.com`. ⚠️ El token está atado a su *hublet*/región: usar el host correcto o da 401.

---

## 0. Las dos mitades y dónde encaja esto

El conector tiene dos puentes de auth distintos, no confundirlos:

1. **Card → tu backend** = la **firma de HubSpot** que adjunta `hubspot.fetch()`. Tu backend la valida. (→ §4.4, §8.1)
2. **Tu backend → API de HubSpot** = token de **app privada** (hoy) o **OAuth de app pública** (después). (→ §3, §8.2)

El flujo de datos del `plan.md` (resolver §6, writeback §7.4) vive en el puente 2: tu backend lee el Deal + asociaciones y sube el PDF firmado a Files.

---

## 1. Plataforma de desarrollo (Projects) — qué versión usar ✅

HubSpot migró a la plataforma basada en **Projects** (todo como código, vía CLI). Versiones (`platformVersion` en `hsproject.json`):

| Versión | Estado | Serverless functions | `hubspot.fetch()` |
|---|---|---|---|
| 2025.1 | **Soporte termina 1-ago-2026** | Sí (HubSpot-hosted) | — |
| 2025.2 | Vigente | **No** (removidas) | Sí (backend externo) |
| **2026.03** | **Recomendada** | Sí (App Functions, restauradas) | Sí |

- **Recomendación para este proyecto: `platformVersion: 2026.03`.** Tiene `hubspot.fetch()` (para llamar tu VPS) **y** serverless functions por si querés lógica liviana en HubSpot, más App Pages/Settings y código compartido entre extensiones.
- Como tu backend es externo (VPS), `hubspot.fetch()` te alcanza incluso en 2025.2; pero 2026.03 es la actual y evita el sunset de 2025.1.
- **App Cards** (UI Extensions, React) reemplazan a las **CRM Cards legacy** (deprecadas en 2025, **sunset octubre 2026**). Tu plan ya usa UI Extensions → correcto.
- Creación de apps públicas **legacy** deshabilitada (jun-2026): apps nuevas de Marketplace van **sí o sí por Projects/CLI**.

---

## 2. App privada vs pública (BYO / multitenant) ✅

- **App privada** (hoy, `plan.md` D2): token de acceso fijo (Bearer) por portal. Single-portal. Para empezar con 1 tenant.
- **App pública** (después): OAuth, instalable por portal, **requisito de Marketplace y de multitenant real**. Cada portal que instala = un tenant con sus tokens.
- **Clave de diseño (`plan.md` §10):** aislá la *obtención* del token en el módulo `connections`. Pasar de privada a pública cambia **cómo se obtiene** el token, no cómo se guarda ni se usa. El resto del código no se entera.

---

## 3. Scopes necesarios (mínimos para este flujo) ⚠️ confirmar nombres exactos

```
crm.objects.deals.read
crm.objects.contacts.read
crm.objects.companies.read
crm.objects.line_items.read
crm.objects.owners.read           # owners (asesor)
crm.objects.notes.write           # crear la nota que adjunta el PDF
files                             # subir a Files
crm.objects.deals.write           # escribir propiedad de estado en el Deal (opcional)
```
> Documentá todos los objetos de tus scopes en la "Shared data table" del listing (requisito de Marketplace).

---

## 4. CLI y estructura del Project (la card)

### 4.1 Instalación y setup ✅
```bash
npm install -g @hubspot/cli@latest
hs init            # crea config para tu cuenta padre
hs auth            # autentica tu cuenta (o: hs accounts use <name>)
```

### 4.2 Comandos del proyecto ✅
```bash
hs project create            # scaffold de un proyecto nuevo
hs project add               # añadir componentes (App Card, Pages, Functions…)
hs project install-deps      # instala dependencias del proyecto
hs project dev               # dev server local con hot-reload de la card en HubSpot
hs project upload            # sube el proyecto a HubSpot (build + deploy)
hs project deploy            # deploy de un build subido
hs project logs              # logs (functions)
hs api <path>                # llamada HTTP autenticada a cualquier endpoint de HubSpot (test rápido)
```
- `hs project dev` levanta el server local; los cambios en React se reflejan **sin re-subir**. Las `hubspot.fetch()` igual van a tu backend hosteado vía el servicio de fetch de HubSpot.

### 4.3 Estructura de carpetas del Project (2025.2 / 2026.03) ✅
```
my-project/
├── hsproject.json                 # { "name", "srcDir": "src", "platformVersion": "2026.03" }
└── src/
    └── app/                       # OBLIGATORIO que el app esté dentro de src/app
        ├── app-hsmeta.json        # config del app (auth, scopes, permittedUrls, distribution)
        ├── extensions/            # la(s) card(s) UI Extension (front-end React)
        │   ├── DealCard.jsx       # componente React de la card
        │   └── package.json       # deps del front: @hubspot/ui-extensions, react
        └── functions/             # App Functions (serverless, solo 2025.1/2026.03)
            └── my-fn-hsmeta.json  # una función por archivo (formato *-hsmeta.json)
```
- `srcDir` lo define `hsproject.json`. El `app-hsmeta.json` **debe** estar en `src/app/` (si no, el CLI no lo detecta).
- Las funciones usan `*-hsmeta.json` (una por archivo) — el `serverless.json` único de 2025.1 quedó atrás.

### 4.4 La card y cómo llama a tu backend ✅ (crítico)

- La card se construye con **React** + el SDK `@hubspot/ui-extensions` (componentes: `Button`, `Text`, `Table`, `Select`, etc.).
- **No podés usar `fetch()`/`axios`/XHR nativos** en la card — el iframe sandbox los bloquea por CSP (`connect-src none`). **Solo `hubspot.fetch()`**.
- Para llamar tu VPS:
  1. Allowlisteá la URL en `app-hsmeta.json`:
     ```jsonc
     "permittedUrls": {
       "fetch": ["https://smartds.smarteamcr.com/"],   // HTTPS válido, NO localhost
       "img": [], "iframe": []
     }
     ```
  2. En la card:
     ```jsx
     const res = await hubspot.fetch(`${BACKEND}/sign/send`, {
       method: 'POST',
       timeout: 5000,
       body: { templateConfigId, dealId, signers },
     });
     ```
  3. **`hubspot.fetch()` adjunta una firma de HubSpot a la request.** Tu backend **valida esa firma** (= tu "JWT firmado" del plan) para autenticar el origen y resolver el tenant/portal. Ver §8.1.
- No guardes secretos en el código React. El patrón seguro: la card pide; el **backend valida la firma** y hace las llamadas a SignNow/HubSpot con los tokens (que viven solo en el backend).

---

## 5. Los SDKs de HubSpot (responde "¿hay un SDK?") ✅

Son **tres paquetes distintos para tres capas distintas** — no los mezcles:

| Paquete | Capa | Para qué |
|---|---|---|
| `@hubspot/cli` | Tooling | Crear/dev/upload/deploy del Project (la card) |
| `@hubspot/ui-extensions` (+ `-react`) | Front-end (card) | Componentes React + `hubspot.fetch`, contexto del CRM |
| `@hubspot/api-client` | Back-end | Cliente Node de las APIs REST de HubSpot (CRM, Files, Associations…) |

> El cliente Node (`@hubspot/api-client`) soporta **Associations v4 desde la v9.0.0**. Para tu backend podés usarlo o ir con HTTP crudo (mismo criterio que discutimos con SignNow: con tu cola/retries/multitenant, un cliente delgado tipado suele encajar bien; el SDK ayuda con auth/paginación/tipos).

---

## 6. CRM API — la capa de datos del resolver (con curls)

> Header en todas: `Authorization: Bearer {access_token}` (token de app privada hoy; OAuth después).

### 6.1 Leer el Deal + propiedades + asociaciones (en una) ✅
```bash
curl -G 'https://api.hubapi.com/crm/v3/objects/deals/{dealId}' \
  -H 'Authorization: Bearer {token}' \
  --data-urlencode 'properties=amount,closedate,dealname,direccion__c' \
  --data-urlencode 'associations=contacts,companies,line_items'
```
- El param `associations` devuelve los **IDs** de los registros asociados (no sus propiedades). Para los datos, hacés un batch read aparte (§6.3).

### 6.2 Asociaciones v4 (detalle + labels) ✅
Para granularidad y **labels** (tu `select: "label:Firmante"` del plan = association labels):
```bash
# Listar asociaciones desde un deal hacia un tipo
curl -X GET 'https://api.hubapi.com/crm/v4/objects/deals/{dealId}/associations/contacts' \
  -H 'Authorization: Bearer {token}'
# Batch read
curl -X POST 'https://api.hubapi.com/crm/v4/associations/deals/contacts/batch/read' \
  -H 'Authorization: Bearer {token}' -H 'Content-Type: application/json' \
  -d '{ "inputs": [ { "id": "{dealId}" } ] }'
```
- Tipos: **Primary** (la empresa/registro principal) y **Unlabeled**, más labels custom por cuenta. El `select: primary` de tu resolver mapea al tipo Primary; `select: "label:X"` al label custom.

### 6.3 Leer propiedades de los registros asociados (batch) ✅
```bash
curl -X POST 'https://api.hubapi.com/crm/v3/objects/contacts/batch/read' \
  -H 'Authorization: Bearer {token}' -H 'Content-Type: application/json' \
  -d '{ "properties": ["firstname","lastname","email"],
        "inputs": [ { "id": "{contactId}" } ] }'
```
(igual para `companies`, `line_items`).

### 6.4 Owner (el asesor) ✅
```bash
curl -X GET 'https://api.hubapi.com/crm/v3/owners/{ownerId}' \
  -H 'Authorization: Bearer {token}'
# {ownerId} viene de la propiedad hubspot_owner_id del deal
```

### 6.5 Escribir el estado en el Deal (writeback de estado para la card) ✅
```bash
curl -X PATCH 'https://api.hubapi.com/crm/v3/objects/deals/{dealId}' \
  -H 'Authorization: Bearer {token}' -H 'Content-Type: application/json' \
  -d '{ "properties": { "estado_firma": "enviado" } }'
```
> Creá una **propiedad custom** de tipo enumeración (`estado_firma`: enviando/enviado/firmado/error). La card la lee y muestra el progreso por Deal.

---

## 7. Files API + writeback del PDF firmado ✅

HubSpot adjunta archivos a un registro creando una **nota con el archivo**. Secuencia:

**1) Subir el archivo a Files** (multipart):
```bash
curl -X POST 'https://api.hubapi.com/files/v3/files' \
  -H 'Authorization: Bearer {token}' \
  -F 'file=@contrato-firmado.pdf' \
  -F 'folderPath=/firmados' \
  -F 'options={"access":"PRIVATE"}'
# Respuesta: { "id": "FILE_ID", ... }
```
(alternativa desde URL: `POST /files/v3/files/import-from-url/async`)

**2) Crear una nota asociada al Deal con el archivo adjunto:**
```bash
curl -X POST 'https://api.hubapi.com/crm/v3/objects/notes' \
  -H 'Authorization: Bearer {token}' -H 'Content-Type: application/json' \
  -d '{
    "properties": {
      "hs_note_body": "Contrato firmado",
      "hs_timestamp": "2026-06-11T15:00:00Z",
      "hs_attachment_ids": "{FILE_ID}"
    },
    "associations": [
      { "to": { "id": "{dealId}" },
        "types": [ { "associationCategory": "HUBSPOT_DEFINED", "associationTypeId": 214 } ] }
    ]
  }'
```
> ⚠️ El `associationTypeId` nota→deal por defecto suele ser **214**, pero confirmá con `GET /crm/v4/associations/notes/deals/labels` (los typeIds varían por dirección y objeto). Esto resuelve la pregunta abierta §15.Q5 del plan: el patrón es **nota + `hs_attachment_ids` + asociación al deal**.

---

## 8. Autenticación a fondo

### 8.1 Validar la firma de la card en tu backend ✅/⚠️
- `hubspot.fetch()` firma la request. Tu backend **debe** validarla antes de procesar (es tu control de origen + identidad del portal).
- ⚠️ Mecanismo: HubSpot usa el header `X-HubSpot-Signature-v3` (HMAC-SHA256 sobre client secret + método + URI + body + `X-HubSpot-Request-Timestamp`). Confirmá el algoritmo exacto y la versión de firma en la doc "Validating requests"; `@hubspot/api-client` trae utilidades de validación de firma.
- Patrón recomendado (doc oficial): el backend valida la firma → si OK, opcionalmente devuelve un **token corto** propio a la card para llamadas siguientes. Nunca exponés tokens de HubSpot/SignNow al front.

### 8.2 Backend → API de HubSpot
- **Hoy (app privada):** `Authorization: Bearer {private_app_token}` (token fijo de la config de la app privada).
- **Después (app pública, OAuth):** flujo authorization code →
  - Redirigir a la URL de autorización (`/oauth/authorize?client_id=...&scope=...&redirect_uri=...`).
  - Intercambiar `code` por tokens en el endpoint de token. ⚠️ **Las apps nuevas de Marketplace deben usar los endpoints de OAuth v3** — confirmá el path exacto (`/oauth/v3/token`) en la doc de OAuth.
  - Guardar `access_token` + `refresh_token` **cifrados por tenant**; refrescar antes de expirar.
- ⚠️ **Region/hublet:** usá `api.hubapi.com` o `api-eu1.hubapi.com` según la cuenta; el token no cruza regiones.

---

## 9. Arquitectura del repo (responde "¿mismo repo o separado?") ✅

Tu sistema tiene dos deployables: (a) el **Project de HubSpot** (CLI: la card) y (b) tu **backend externo** (Fastify + Prisma + BullMQ en el VPS). Recomendación: **mono-repo con workspaces** (pnpm/npm), no repos separados.

```
construlogix-signnow/                 # un solo repo git
├── package.json                      # workspaces: ["hubspot-app/src/app/extensions", "backend", "packages/*"]
├── pnpm-workspace.yaml
├── packages/
│   └── shared/                       # tipos TS compartidos card <-> backend
│       └── src/  (DTOs de /sign/send, payload de firma, tipos de `source`/mapping)
├── hubspot-app/                      # el Project de HubSpot (lo que hace `hs project upload`)
│   ├── hsproject.json
│   └── src/app/
│       ├── app-hsmeta.json
│       └── extensions/  (DealCard.jsx, package.json)
└── backend/                          # el conector (deploy por Docker, aparte)
    ├── src/
    │   ├── connections/ hubspot/ templates/ mapping/ signnow/
    │   ├── webhooks/ jobs/ writeback/ audit/ worker/   # módulos del plan §4.2
    │   ├── api/        (Fastify: /sign/send, /webhooks/signnow, validación de firma)
    │   └── prisma/
    ├── Dockerfile
    └── docker-compose.yml
```

**Por qué mono-repo:**
- **Tipos compartidos** card ↔ backend (el contrato de `/sign/send`, el payload de firma, los tipos de `source` del mapeo) viven en `packages/shared` → una sola fuente de verdad, sin drift.
- Commits atómicos: un cambio de contrato toca card y backend en el mismo PR.
- El CLI de HubSpot **solo mira `hubspot-app/`** (corrés `hs project upload` desde ahí). El backend se despliega por su lado con Docker. Los workspaces aíslan dependencias.

**Qué NO hacer:** meter el backend *dentro* del Project de HubSpot (el CLI intentaría subirlo). Son carpetas hermanas, no anidadas. Y no separes en dos repos salvo que los equipos sean distintos: perderías los tipos compartidos y ganarías coordinación.

---

## 10. Gotchas y mapeo al plan.md

1. **Solo `hubspot.fetch()` en la card** — nada de `fetch`/axios; allowlistá la URL en `permittedUrls` (HTTPS, no localhost).
2. **Validá la firma** de cada request de la card en el backend (§8.1). Es tu authz de origen.
3. **`associationTypeId` no se hardcodea a ciegas** — confirmá con el endpoint de labels (§7).
4. **Region/hublet** — host correcto según cuenta, o 401.
5. **Line items = lista N** (`plan.md` §6.5): la plantilla SignNow tiene slots fijos; tabla dinámica → Método B (diferido). El resolver maneja escalares de deal/contact/company/owner bien.
6. **Estado por Deal**: propiedad custom enum + la card la lee. El detalle por firmante puede requerir leer `GET /document/{id}` de SignNow (ver MD de SignNow).
7. **Platform version**: apuntá a **2026.03**; no te quedes en 2025.1 (sunset ago-2026).
8. **OAuth v3 obligatorio** para apps nuevas de Marketplace; private app token sirve para la Fase 1.
9. **Uninstall API** (`DELETE /appinstalls/v3/external-install`) — requerida para certificación; tenelo en el roadmap, no en Fase 1.

---

## 11. Recursos oficiales

- **Docs (fuente de verdad):** `https://developers.hubspot.com/docs`
  - UI Extensions / fetching data: `https://developers.hubspot.com/docs/apps/developer-platform/add-features/ui-extensions/fetching-data`
  - CRM Associations v4: `https://developers.hubspot.com/docs/api/crm/associations`
  - Files API: `https://developers.hubspot.com/docs/api-reference/files-files-v3/guide`
  - OAuth: `https://developers.hubspot.com/docs/apps/developer-platform/build-apps/authentication/oauth`
- **CLI (repo):** `https://github.com/HubSpot/hubspot-cli` · ejemplos: `https://github.com/HubSpot/ui-extensions-examples`
- **SDK Node:** `@hubspot/api-client` (npm) · Front: `@hubspot/ui-extensions`
- **MCP oficial de HubSpot** — para introspectar el portal real del cliente y construir el primer mapeo (`plan.md` §15.Q2) y para que el agente consulte la API en vivo.

---

*Documento de contexto (lado HubSpot). Companion de `signnow-api-context.md`. Verificar ⚠️ (firma exacta, OAuth v3 path, associationTypeIds, nombres de scopes) contra la doc oficial o el MCP de HubSpot antes de producción.*
