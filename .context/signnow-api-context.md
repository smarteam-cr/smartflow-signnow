# SignNow API — Contexto para agente de IA

> **Propósito.** Este documento es contexto de referencia para un agente de IA que va a implementar/operar un conector entre **HubSpot** y **SignNow** (airSlate). Contiene endpoints, headers, payloads, `curl`s y los requerimientos de la API. La prosa está en español; todo lo técnico (endpoints, JSON, curls) en inglés porque así se consume.
>
> **Confianza.** Los endpoints y payloads marcados con ✅ están confirmados contra la documentación oficial y/o los SDKs oficiales. Los marcados con ⚠️ están inferidos del comportamiento del SDK/release notes y deben confirmarse contra la referencia viva antes de codear en producción. Ante cualquier duda de un campo exacto, la fuente de verdad es `https://docs.signnow.com` o el **MCP oficial de SignNow** (ver sección final).
>
> **Alcance del proyecto (Patrón A).** El conector NO genera el PDF: los contratos viven como **templates** en SignNow con campos (smart fields) ya posicionados. El conector: crea un documento desde el template → pre-llena los campos con datos del Deal → manda invite por rol en orden → escucha webhooks de estado → descarga el firmado. (El Patrón B, generar el PDF en el conector y subirlo, solo aplica si los contratos tienen mucho token embebido en el cuerpo del texto legal.)

---

## 0. Flujo canónico del conector (resumen ejecutable)

El agente debe seguir esta secuencia para "mandar un contrato a firmar desde un Deal de HubSpot":

1. **Auth** → obtener/refrescar un `access_token` (Bearer). → §2
2. **Crear documento desde template** → `POST /template/{template_id}/copy` → devuelve `document_id`. → §5.2
3. **Pre-llenar campos** con datos del Deal → `PUT /v2/documents/{document_id}/prefill-texts`. → §5.3
4. **Mandar invite por rol** (orden de firmantes) → `POST /document/{document_id}/invite`. → §5.4
5. **Suscribir/asegurar webhook** del documento para estado → `POST /api/v2/events` (`document.complete`). → §6
6. Cuando llega el webhook de completado → **descargar firmado** → `GET /document/{document_id}/download?type=collapsed` → actualizar el Deal en HubSpot. → §5.1

Pasos 2–4 pueden ir en una cola/worker (ver `arquitectura` del proyecto). El paso 5 idealmente se suscribe una sola vez a nivel de app (Basic) o por documento (Bearer).

---

## 1. Entornos y URLs base ✅

| Recurso        | Sandbox (eval)                 | Producción                |
| -------------- | ------------------------------ | ------------------------- |
| API            | `https://api-eval.signnow.com` | `https://api.signnow.com` |
| App web        | `https://app-eval.signnow.com` | `https://app.signnow.com` |
| Entry page     | `https://eval.signnow.com`     | —                         |

- El sandbox (Developer Sandbox) **no expira** y no tiene límites de gestión de documentos, pero sí tiene límites de API (ver §3).
- `client_id`, `client_secret` y el **Basic Authorization Token** (ya en base64) se obtienen creando una app en el API Dashboard. Por defecto existe un "Test App".
- Para pasar a producción hay que elegir un plan con acceso a API.

---

## 2. Autenticación (OAuth 2.0) ✅

SignNow usa OAuth 2.0. Hay **dos tokens**:
- **Basic Authorization Token** = `base64(client_id:client_secret)`. Se usa SOLO para emitir/gestionar access tokens (y, en webhooks, para scope a nivel de app). El dashboard te lo da ya codificado.
- **Access Token (Bearer)** = el que autoriza las llamadas a la API.

### 2.1 Obtener access token — password grant ✅

```bash
curl -X POST 'https://api.signnow.com/oauth2/token' \
  -H 'Authorization: Basic {BASIC_AUTH_TOKEN}' \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d 'grant_type=password' \
  -d 'username={signnow_account_email}' \
  -d 'password={signnow_account_password}' \
  -d 'scope=*'
```

Respuesta (campos relevantes):
```json
{
  "access_token": "abc123...",
  "token_type": "bearer",
  "expires_in": 2592000,
  "refresh_token": "def456...",
  "scope": "*"
}
```
- `expires_in` ≈ **30 días** (2.592.000 s). Guardar `access_token` + `refresh_token` + timestamp de expiración.

### 2.2 Refrescar token — refresh_token grant ✅

```bash
curl -X POST 'https://api.signnow.com/oauth2/token' \
  -H 'Authorization: Basic {BASIC_AUTH_TOKEN}' \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d 'grant_type=refresh_token' \
  -d 'refresh_token={stored_refresh_token}' \
  -d 'scope=*'
```
> ⚠️ **Gotcha crítico (multitenant / workers):** el **refresh token es de un solo uso**. Si dos procesos refrescan a la vez, uno falla y se rompe la cadena, obligando a re-autenticar con usuario/contraseña. → Serializar el refresh por tenant (lock/mutex). Ver §7.

### 2.3 Verificar token ✅

```bash
curl -X GET 'https://api.signnow.com/oauth2/token' \
  -H 'Authorization: Bearer {access_token}'
```

### 2.4 Authorization code (para multitenant sin credenciales del cliente) ✅

Permite generar un Bearer token **sin usar las credenciales de la cuenta SignNow del cliente** — es el flujo correcto para multitenant tipo SaaS:

1. Redirigir al usuario a la pantalla de autorización para obtener un `code`:
   `GET /oauth2/userauth?client_id={client_id}&redirect_uri={redirect}&response_type=code`
2. Intercambiar el `code` por tokens:
```bash
curl -X POST 'https://api.signnow.com/oauth2/token' \
  -H 'Authorization: Basic {BASIC_AUTH_TOKEN}' \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d 'grant_type=authorization_code' \
  -d 'code={authorization_code}'
```
> Patrón multitenant recomendado: **una sola API app** (un `client_id`/`secret` de Smarteam) y cada cliente de HubSpot autoriza vía este flujo. Guardás un `refresh_token` por tenant. Alternativa (peor): password grant guardando credenciales de cada cliente.

### 2.5 Header de autorización en todas las llamadas de negocio

```
Authorization: Bearer {access_token}
```

---

## 3. Límites y rate limiting ✅/⚠️

- **Modo desarrollo (sandbox):** ✅ hasta **500 requests/hora por aplicación**, y un tope de **500 signature invites por cuenta** (sumando todas las apps de esa cuenta).
- **Producción:** ⚠️ los thresholds exactos **no están documentados** — no hay headers de rate limit ni `Retry-After` garantizados. → Implementar **backoff exponencial** ante `429` de forma defensiva, y un **rate limiter** propio en el worker.
- Las llamadas comparten cuota a nivel de API app, así que en multitenant hay riesgo de "vecino ruidoso": un tenant con mucho volumen puede consumir la cuota de otros.

---

## 4. Manejo de errores (forma general) ✅

- Respuestas de error vienen como JSON con estructura tipo `{ "errors": [ { "code": ..., "message": ... } ] }` (la forma exacta varía por endpoint).
- `401` → token vencido/inválido → refrescar (§2.2) y reintentar la llamada original una vez.
- `429` → rate limit → backoff + reintento.
- Siempre tratar la secuencia create→prefill→invite como reintentable desde un punto idempotente (ver §7).

---

## 5. Recursos y endpoints (con curls)

> En todos: header `Authorization: Bearer {access_token}` salvo que se indique Basic.

### 5.1 Documentos ✅

**Subir documento** (multipart). `check_fields=true` convierte text-tags simples del PDF en campos:
```bash
curl -X POST 'https://api.signnow.com/document' \
  -H 'Authorization: Bearer {token}' \
  -F 'file=@/ruta/contrato.pdf'
# Respuesta: { "id": "DOCUMENT_ID" }
```

**Obtener documento** (incluye fields, roles, invites, estado):
```bash
curl -X GET 'https://api.signnow.com/document/{document_id}' \
  -H 'Authorization: Bearer {token}'
```

**Descargar documento (firmado/colapsado)** → devuelve el PDF binario:
```bash
curl -X GET 'https://api.signnow.com/document/{document_id}/download?type=collapsed' \
  -H 'Authorization: Bearer {token}' \
  --output contrato-firmado.pdf
# Opcional: with_history para incluir el audit trail
```

**Actualizar documento (añadir campos)** ⚠️ — para colocar campos por coordenadas si no usás template:
```bash
curl -X PUT 'https://api.signnow.com/document/{document_id}' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{
    "texts": [
      { "x": 61, "y": 72, "size": 8, "page_number": 0, "font": "Arial", "data": "texto", "line_height": 9.075 }
    ]
  }'
```

### 5.2 Templates ✅ (núcleo del Patrón A)

**Crear template desde un documento** (se hace una vez por tipo: contrato/adenda/finiquito):
```bash
curl -X POST 'https://api.signnow.com/template' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "document_id": "{document_id}", "document_name": "Plantilla Contrato" }'
# Respuesta: { "id": "TEMPLATE_ID" }
```

**Crear documento desde template** (esto es el "mando un sobre con template_id" de DocuSign). Cada copia es única:
```bash
curl -X POST 'https://api.signnow.com/template/{template_id}/copy' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "document_name": "Contrato - Deal 12345" }'
# Respuesta: { "id": "NEW_DOCUMENT_ID" }
```

**Ver routing details del template** (roles, orden, role_id) ⚠️ — útil para mapear `role_id`:
```bash
curl -X GET 'https://api.signnow.com/document/{template_id}/template/routing/detail' \
  -H 'Authorization: Bearer {token}'
```

### 5.3 Pre-llenar campos (prefill) ✅

Inyecta datos del Deal en los smart fields. **Solo funciona en campos de tipo `text`.**
```bash
curl -X PUT 'https://api.signnow.com/v2/documents/{document_id}/prefill-texts' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{
    "fields": [
      { "field_name": "empresa",   "prefilled_text": "Construlogix S.A.S" },
      { "field_name": "nit",       "prefilled_text": "900.123.456-7" },
      { "field_name": "direccion", "prefilled_text": "Cra 1 # 2-3, Cali" },
      { "field_name": "capex",     "prefilled_text": "120000000" }
    ]
  }'
```
> Para datos discretos (nombre, NIT, dirección, montos, fechas) esto basta y no necesitás generar PDF. Si los datos van **embebidos en párrafos** de texto legal de longitud variable, ahí sí cae en Patrón B (generar el PDF antes y subirlo).
> Endpoints relacionados de smart fields (añadir/quitar/ver en un template) existen vía API ⚠️ — confirmar en la referencia.

### 5.4 Invites — firma por email ✅

**Invite por rol (role-based, ordenado)** — el caso del proyecto, varios firmantes en orden definido en código:
```bash
curl -X POST 'https://api.signnow.com/document/{document_id}/invite' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{
    "from": "remitente@empresa.com",
    "to": [
      {
        "email": "firmante1@cliente.com",
        "role": "Signer 1",
        "role_id": "",
        "order": 1,
        "reassign": "0",
        "decline_by_signature": "0",
        "reminder": 4,
        "expiration_days": 27,
        "subject": "Firma requerida — Contrato",
        "message": "Por favor firme el contrato."
      },
      {
        "email": "firmante2@cliente.com",
        "role": "Signer 2",
        "order": 2,
        "subject": "Firma requerida — Contrato",
        "message": "Su firma es requerida tras el primer firmante."
      }
    ],
    "subject": "Contrato para firma",
    "message": "Documento enviado para firma."
  }'
```
- El **orden** lo da `order` (1 = primero, 2 = después, etc.). Firmantes con el mismo `order` firman en paralelo.
- `role` debe coincidir con el rol definido en el template/documento.
- `reminder` = días para recordatorio; `expiration_days` = vencimiento del invite.

**Invite freeform** (sin campos, solo "firme donde quiera") ✅:
```bash
curl -X POST 'https://api.signnow.com/document/{document_id}/invite' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "from": "remitente@empresa.com", "to": "firmante@cliente.com" }'
```

**Cancelar field invite** ⚠️:
```bash
curl -X PUT 'https://api.signnow.com/document/{document_id}/fieldinvitecancel' \
  -H 'Authorization: Bearer {token}'
```

> Extra: para invite por **SMS** se incluye `sms_message` en el body. Verificar en release notes.

### 5.5 Embedded signing — firmar dentro de tu app (sin email) ✅

> Requiere **suscripción de API**. Útil si querés que el asesor/cliente firme sin salir de HubSpot.

**Crear invites embebidos** (no envía correos):
```bash
curl -X POST 'https://api.signnow.com/v2/documents/{document_id}/embedded-invites' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{
    "invites": [
      { "email": "firmante1@cliente.com", "role_id": "{role_id}", "order": 1, "auth_method": "none" }
    ]
  }'
# Respuesta: invites con su field_invite_unique_id por firmante
```

**Generar link de firma embebida** (expira; mínimo ~15 min) ⚠️ payload:
```bash
curl -X POST 'https://api.signnow.com/v2/documents/{document_id}/embedded-invites/{field_invite_unique_id}/link' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "auth_method": "none", "link_expiration": 15 }'
# Respuesta: { "data": { "link": "https://..." } }
```

**Cancelar invites embebidos** ⚠️:
```bash
curl -X DELETE 'https://api.signnow.com/v2/documents/{document_id}/embedded-invites' \
  -H 'Authorization: Bearer {token}'
```
- `auth_method` posibles: `none`, `password`, `email`, `phone`/SMS (2FA del firmante). Confirmar enum en la referencia.

### 5.6 Signing link compartible (no embebido) ✅

Genera una URL pública de firma para un documento o template:
```bash
curl -X POST 'https://api.signnow.com/link' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "document_id": "{document_or_template_id}" }'
# Respuesta: { "url": "https://app.signnow.com/webapp/document/..." , "url_no_signup": "..." }
```

### 5.7 Document Groups (varios documentos en un solo flujo) ✅

Para mandar contrato + adenda + anexo como un paquete con orden de firma entre documentos.

**Crear grupo:**
```bash
curl -X POST 'https://api.signnow.com/documentgroup' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{ "group_name": "Paquete Deal 12345", "document_ids": ["{doc1}", "{doc2}"] }'
```

**Invite por pasos (orden entre documentos/firmantes):** `POST /documentgroup/{group_id}/groupinvite` con estructura `invite_steps[] → { order, invite_emails[], invite_actions[] }` (ver ejemplo del SDK: cada step tiene `order`, los `invite_emails` con subject/message/expiration_days/reminder, y los `invite_actions` con `email`, `role_name`, `action: "sign"`, `document_id`, `decline_by_signature`).

**Descargar grupo:** `GET /documentgroup/{group_id}/download?type=merged` (o `zip`), con `with_history`.

---

## 6. Webhooks 2.0 (Event Subscriptions) ✅

Cómo el conector se entera de cambios de estado (firmado, etc.) en tiempo real, sin polling.

- **Entidades de scope:** `document` y `user`. Cada suscripción requiere `entity_id`.
- **Auth de la suscripción:**
  - `Bearer` → la suscripción queda atada al usuario de ese token.
  - `Basic` → la suscripción queda a nivel de la **API app** (cualquier documento de la app). Útil en multitenant para no suscribir documento por documento.

**Endpoints** ✅:
- `POST   /api/v2/events` — crear suscripción
- `GET    /api/v2/events` — listar suscripciones de la app
- `PUT    /api/v2/events/{event_subscription_id}` — actualizar
- `DELETE /api/v2/events/{event_subscription_id}` — eliminar

**Crear suscripción** (ejemplo: documento completado):
```bash
curl -X POST 'https://api.signnow.com/api/v2/events' \
  -H 'Authorization: Bearer {token}' \
  -H 'Content-Type: application/json' \
  -d '{
    "event": "document.complete",
    "entity_id": "{document_id}",
    "action": "callback",
    "attributes": {
      "callback": "https://smartds.smarteamcr.com/webhooks/signnow",
      "use_tls_12": true,
      "include_metadata": true,
      "secret_key": "{tu_secreto_para_validar}"
    }
  }'
```
- `action` **debe** ser `"callback"`.
- `attributes.callback` es la URL de tu conector (HTTPS).
- Hay opción para **omitir el `access_token` del payload** del callback (recomendado por seguridad) y para incluir metadata.

**Eventos disponibles** (Webhooks 2.0) ⚠️ confirmar nombres exactos:
- Documento: `document.create`, `document.update`, `document.complete` (todos los firmantes firmaron), `document.delete`.
- Document Group: `created`, `updated`, `completed`, `deleted` (+ eventos de FreeForm DG invites: create/resend/signed/cancel).
- (Webhooks 1.0, **deprecado**, usaba: `document.create`, `document.update`, `document.delete`, `invite.create`, `invite.update`, con body simple `{ event, callback_url }`. No usar en proyecto nuevo.)

**Payload del callback (entrante a tu conector)** ⚠️: POST JSON con metadata del evento (tipo de evento, `document_id`, timestamp, etc.). Tu handler debe:
1. Responder **2xx rápido** (SignNow reintenta ante no-2xx).
2. Resolver `document_id` → **Deal de HubSpot** (mantener ese mapeo al crear el documento, ej. en Mongo).
3. Procesar **idempotentemente** (los reintentos pueden duplicar).

> Docs de webhooks: `https://docs.signnow.com/sn/ref/webhooks-20` y guía `https://docs.signnow.com/docs/signnow/guides-webhooks`.

---

## 7. Gotchas y notas operativas (lo que rompe en producción)

1. **Refresh token de un solo uso** (§2.2): en workers/multitenant, serializá el refresh por tenant (lock). Refresh concurrente = cadena rota = re-login.
2. **Access token de 30 días:** guardá expiración y refrescá proactivamente (no esperes al 401 en cada request).
3. **Webhooks → fast-ack + idempotencia + mapeo:** responder 2xx al instante, mapear `document_id → Deal`, dedupe por evento.
4. **Prefill solo en campos `text`** (§5.3). Checkbox/fecha/firma se manejan distinto (smart fields específicos o posicionar campos).
5. **SignNow no genera el documento** (no hay doc-generation tipo PandaDoc). Patrón A = template + prefill de campos posicionados. Patrón B (generar PDF en el conector y subir) solo si hay merge embebido en texto legal.
6. **Embedded signing requiere suscripción de API** (§5.5).
7. **Rate limits de producción no documentados** (§3): backoff + limiter obligatorios.
8. **Sandbox vs prod:** son cuentas/credenciales distintas; `client_id`/`secret`/tokens NO se comparten entre entornos. Validá entrega de correo de firma en sandbox temprano.
9. **`role` debe coincidir** exactamente con el rol del template; si no, el invite falla o no asigna campos.
10. **No hay integración nativa SignNow↔HubSpot:** todo el puente es este conector (REST de SignNow + extensibilidad de HubSpot).

---

## 8. Recursos oficiales

- **Referencia REST (fuente de verdad):** `https://docs.signnow.com`
  - Auth: `https://docs.signnow.com/docs/signnow/authentication`
  - OAuth2: `https://docs.signnow.com/docs/signnow/oauth2`
  - Webhooks 2.0: `https://docs.signnow.com/sn/ref/webhooks-20`
  - Prefill text: `https://docs.signnow.com/docs/signnow/document/operations/update-a-v-2-document-prefill-text`
- **MCP oficial de SignNow para agentes de IA** (muy relevante para este caso):
  - `SignNow MCP server` — acceso a workflows de firma, templates, embedded signing y documentos vía Model Context Protocol.
  - `SignNow API Helper MCP server` — responde preguntas sobre la API y da guía de integración.
  - Repos: `https://github.com/signnow`
- **SDKs oficiales** (referencia de payloads): Node `@signnow/api-sdk` y `@signnow/api-client` (`https://github.com/signnow/SignNowNodeSDK` · docs `https://signnow.github.io/SignNowNodeSDK/`), además de .NET, Java, PHP, Python.
- **Contacto API:** `api@signnow.com` · soporte `support@signnow.com`.

---

*Documento generado como contexto de integración. Verificar payloads marcados con ⚠️ contra la referencia oficial o el MCP de SignNow antes de producción.*
