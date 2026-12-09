# Referencia de la API

Base: `https://api.nuvora.com/api/v1` (en desarrollo `http://localhost:3000/api/v1`)

- Todas las respuestas son JSON.
- Fechas en ISO 8601 UTC. Fechas de negocio (inicio/fin de contrato) en `YYYY-MM-DD`.
- Importes en pesos argentinos con dos decimales.
- OpenAPI 3.1: `GET /openapi.json` · Swagger UI: `GET /docs`

---

## Autenticación

La API es stateless. Entrega un **access token** (JWT, 15 minutos) y un **refresh token** opaco (30 días, rotativo y revocable). El frontend/BFF guarda ambos en cookies `httpOnly` y envía solo el access token en `Authorization`.

```
Authorization: Bearer <accessToken>
```

### Audiencias

| Tipo de usuario | `aud` | Alcance |
|---|---|---|
| Superadmin de NUVORA | `platform` | Todo |
| Owner/admin/staff | `tenant` | Solo su comercio |

### Flujo recomendado

1. `POST /auth/login` → tokens.
2. Guardar `refreshToken` en cookie `httpOnly`, `secure`, `sameSite=lax` o `strict`.
3. Usar `accessToken` en cada solicitud.
4. Al recibir `401`, llamar `POST /auth/refresh` una vez y reintentar la solicitud.
5. `POST /auth/logout` al cerrar sesión.

---

## Errores

Formato uniforme:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Los datos enviados no son válidos",
    "details": [{ "path": "/email", "message": "Email inválido" }]
  }
}
```

| HTTP | `code` | Cuándo |
|---|---|---|
| 400 | `BAD_REQUEST` | Regla de negocio incumplida |
| 400 | `VALIDATION_ERROR` | Body/query/params inválidos (incluye `details`) |
| 401 | `UNAUTHORIZED` | Token ausente, inválido o expirado; credenciales incorrectas |
| 403 | `FORBIDDEN` | Rol sin permiso |
| 403 | `FEATURE_NOT_CONTRACTED` | El comercio no contrató la funcionalidad |
| 404 | `NOT_FOUND` | Recurso inexistente |
| 409 | `CONFLICT` | Slug, CUIT, email o dominio duplicado |
| 423 | `TENANT_INACTIVE` | La tienda está suspendida o cancelada |
| 429 | `RATE_LIMITED` | Límite de solicitudes excedido |
| 500 | `INTERNAL_ERROR` | Error inesperado |

Límites globales: 300 solicitudes/minuto por IP. Endurecidos en login (10/min) y recuperación de contraseña (5/15 min).

---

## Paginación

Endpoints de listado (`/tenants`, `/audit`):

```http
GET /tenants?page=1&limit=20&search=pedro&status=active
```

```json
{
  "data": [],
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPages": 1 }
}
```

`limit` máximo: 100.

---

## Auth

### `POST /auth/register` · público

Crea la cuenta del owner y devuelve tokens (auto-login). El usuario queda con `tenantId: null` hasta completar el alta del comercio.

```json
{ "fullName": "Pedro Pérez", "email": "owner@comercio.com", "password": "mínimo 8 caracteres" }
```

Respuesta `201`: mismo formato que `POST /auth/login`.

- Email único y normalizado a minúsculas. Duplicado → `409`.
- Rate limit: 5 solicitudes por minuto por IP.
- El registro no crea el comercio: el siguiente paso es `POST /onboarding/business`.

### `POST /auth/login`

```json
{ "email": "owner@comercio.com", "password": "••••••••" }
```

```json
{
  "accessToken": "eyJ...",
  "refreshToken": "3f9c...",
  "expiresIn": 900,
  "user": {
    "id": "uuid",
    "email": "owner@comercio.com",
    "fullName": "Pedro Pérez",
    "role": "owner",
    "status": "active",
    "tenantId": "uuid",
    "lastLoginAt": null,
    "createdAt": "2026-11-30T12:00:00.000Z"
  }
}
```

Errores: `401` credenciales incorrectas · `403` cuenta deshabilitada o invitación pendiente.

### `POST /auth/refresh`

```json
{ "refreshToken": "3f9c..." }
```

Rota el token: el anterior queda revocado. Reutilizar un refresh token ya usado devuelve `401`.

### `POST /auth/logout`

```json
{ "refreshToken": "3f9c..." }
```

### `GET /auth/me`

Requiere access token. Devuelve el perfil, las funcionalidades activas del comercio y el alcance.

```json
{
  "user": { "id": "uuid", "role": "owner", "tenantId": "uuid", "...": "..." },
  "features": ["tienda", "ventas", "stock"],
  "scope": "tenant"
}
```

### `POST /auth/accept-invite`

```json
{ "token": "<inviteToken>", "password": "nuevaClave123" }
```

Activa la cuenta y devuelve tokens. La invitación vence a los 7 días y es de un solo uso.

### `POST /auth/change-password`

Requiere auth.

```json
{ "currentPassword": "actual", "newPassword": "nuevaClave123" }
```

Revoca todas las sesiones activas.

### `POST /auth/forgot-password`

```json
{ "email": "usuario@comercio.com" }
```

Siempre responde `200`. En desarrollo con `EXPOSE_AUTH_TOKENS=true` incluye `resetToken`; en producción se envía por email.

### `POST /auth/reset-password`

```json
{ "token": "<resetToken>", "password": "nuevaClave123" }
```

---

## Comercios

### `GET /tenants` · superadmin

Lista comercios con contrato vigente, MRR, funcionalidades, usuarios y dominio principal.

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Almacén Don Pedro",
      "slug": "almacen-don-pedro",
      "status": "active",
      "currency": "ARS",
      "primaryDomain": "tienda.almacendonpedro.com",
      "contract": { "id": "uuid", "contractNumber": "NUV-000001", "status": "active", "trialEndsAt": null },
      "monthlyTotal": 43000,
      "features": ["tienda", "ventas", "stock"],
      "usersCount": 3
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

### `POST /tenants` · superadmin

Crea comercio + contrato + branding base y, opcionalmente, invita al owner en una sola transacción.

```json
{
  "name": "Almacén Don Pedro",
  "slug": "almacen-don-pedro",
  "taxId": "20-12345678-9",
  "email": "contacto@almacen.com",
  "phone": "+54 11 5555-5555",
  "whatsapp": "+54 9 11 5555-5555",
  "currency": "ARS",
  "timezone": "America/Argentina/Buenos_Aires",
  "featureCodes": ["tienda", "ventas", "stock"],
  "setupFeeWaived": true,
  "contractStatus": "active",
  "owner": { "email": "owner@almacen.com", "fullName": "Pedro Pérez" }
}
```

Respuesta `201`:

```json
{
  "tenant": { "id": "uuid", "monthlyTotal": 43000, "features": ["tienda","ventas","stock"], "...": "..." },
  "ownerInviteToken": "<solo si EXPOSE_AUTH_TOKENS=true>"
}
```

- `slug` se genera desde el nombre si no se envía.
- `contractStatus`: `draft`, `trial` o `active` (default `active`).
- El setup se calcula automáticamente según las funcionalidades.

### `POST /onboarding/business` · owner sin comercio

Crea el comercio propio y arranca el período de prueba. Requiere el access token obtenido en `/auth/register`.

```json
{
  "name": "Almacén Don Pedro",
  "slug": "almacen-don-pedro",
  "email": "contacto@almacen.com",
  "phone": "+54 11 5555-5555",
  "whatsapp": "+54 9 11 5555-5555"
}
```

Respuesta `201`:

```json
{
  "accessToken": "eyJ...",
  "refreshToken": "3f9c...",
  "expiresIn": 900,
  "user": { "...": "..." },
  "tenant": { "...": "..." },
  "trialEndsAt": "2027-01-02T12:00:00.000Z"
}
```

- `slug` es opcional: si no se envía se deriva del nombre y se agrega un sufijo si está ocupado. Si se envía y ya existe → `409`.
- Crea `storefront_settings` con los datos de contacto.
- Contrato `trial` de **30 días** con todas las funcionalidades activas y setup exento.
- Asigna el comercio al usuario, revoca los refresh tokens anteriores y emite tokens nuevos con el `tenantId`.
- Un usuario que ya tiene comercio recibe `409`.

### `GET /tenants/me` · owner/admin/staff

Datos del propio comercio: contrato, funcionalidades, dominios y branding. Solo lectura. `GET /tenants/current` se mantiene como alias.

### `PATCH /tenants/me` · owner/admin

```json
{
  "name": "Nuevo nombre",
  "taxId": "20-12345678-9",
  "email": "hola@comercio.com",
  "phone": "+54 11 5555-5555",
  "whatsapp": "+54 9 11 5555-5555",
  "currency": "ARS",
  "timezone": "America/Argentina/Buenos_Aires",
  "notes": "Cliente en crecimiento"
}
```

El `slug` no se puede modificar para no romper enlaces ni la tienda. `GET/PATCH /tenants/current` funcionan igual como alias.

### `GET /tenants/:id` · superadmin

Detalle completo: resumen + dominios + branding + cantidad de contratos.

### `PATCH /tenants/:id` · superadmin

```json
{ "name": "Nuevo nombre", "status": "suspended", "notes": "Cliente en pausa" }
```

`status`: `active`, `suspended`, `cancelled`. Suspender bloquea la tienda pública con `423`.

### `PUT /tenants/:id/storefront` · superadmin

Branding y datos públicos que consumen las tiendas.

```json
{
  "logoUrl": "https://cdn.nuvora.com/comercio/logo.png",
  "primaryColor": "#1f6feb",
  "secondaryColor": "#0b3d91",
  "heroTitle": "Todo para tu casa",
  "heroSubtitle": "Envíos a todo el país",
  "contactEmail": "hola@comercio.com",
  "contactPhone": "+54 11 5555-5555",
  "instagramUrl": "https://instagram.com/comercio",
  "whatsapp": "+54 9 11 5555-5555",
  "policies": "Cambios dentro de los 30 días.",
  "theme": { "radius": "lg", "font": "inter" }
}
```

---

## Dominios

Los dominios los administra **solo el superadmin**. El comercio ve su URL como dato de solo lectura. La API no gestiona DNS ni TLS: eso se resuelve en el despliegue de cada tienda.

### `GET /tenants/:id/domains`

### `POST /tenants/:id/domains`

Acepta un hostname o una URL; se normaliza a minúsculas y sin protocolo/ruta.

```json
{ "hostname": "https://www.tienda.com/catalogo", "isPrimary": true }
```

→ `{ "hostname": "www.tienda.com", "isPrimary": true, "status": "active" }`

Un comercio puede tener varios dominios, pero **solo uno primario**. Un hostname no puede repetirse entre comercios (`409`).

### `PATCH /tenants/:id/domains/:domainId`

```json
{ "status": "disabled", "isPrimary": false }
```

### `DELETE /tenants/:id/domains/:domainId`

---

## Funcionalidades y contratos

### `GET /features`

Catálogo activo con precios.

```json
[
  { "code": "tienda", "name": "Tienda online", "priceMonthly": 22000, "isActive": true },
  { "code": "ventas", "name": "Gestión de ventas", "priceMonthly": 15000, "isActive": true },
  { "code": "stock", "name": "Control de stock", "priceMonthly": 12000, "isActive": true }
]
```

### `GET /features/all` · superadmin

Incluye inactivas.

### `PATCH /features/:id` · superadmin

```json
{ "priceMonthly": 23000, "isActive": true }
```

Los cambios de precio **no** alteran contratos existentes: los ítems congelan su precio.

### `GET /contracts/current` · owner/admin/staff

Contrato vigente del propio comercio (`trial`, `active` o `past_due`), o `null`.

### `GET /tenants/:id/contracts` · superadmin

Historial completo.

### `POST /tenants/:id/contracts` · superadmin

```json
{
  "featureCodes": ["tienda", "ventas"],
  "status": "trial",
  "startedAt": "2026-12-01",
  "trialEndsAt": "2026-12-31T12:00:00.000Z",
  "setupFeeWaived": false,
  "notes": "Primer mes de prueba"
}
```

Un comercio no puede tener dos contratos vigentes a la vez (`409`). Para cambiar de plan se actualiza el contrato existente.

### Período de prueba

Los contratos con `status: "trial"` incluyen `trialEndsAt` (ISO 8601). Al vencer, el script `npm run trials:expire` los pasa a `active` y comienza el ciclo de facturación mensual. Está pensado para ejecutarse con cron/systemd (ver [`docs/DESPLIEGUE.md`](DESPLIEGUE.md#vencimiento-de-períodos-de-prueba)).

### `GET /contracts/:id` · superadmin

```json
{
  "id": "uuid",
  "contractNumber": "NUV-000001",
  "status": "active",
  "monthlyTotal": 43000,
  "setupFee": 65000,
  "setupFeeWaived": false,
  "setupFeePaidAt": null,
  "startedAt": "2026-12-01",
  "trialEndsAt": null,
  "items": [
    { "code": "tienda", "priceMonthly": 22000, "discountPct": 0, "finalPrice": 22000, "status": "active" },
    { "code": "ventas", "priceMonthly": 15000, "discountPct": 0, "finalPrice": 15000, "status": "active" },
    { "code": "stock", "priceMonthly": 12000, "discountPct": 50, "finalPrice": 6000, "status": "active" }
  ]
}
```

Los ítems cancelados se conservan como historial y **no** suman al total.

### `PATCH /contracts/:id` · superadmin

```json
{
  "status": "active",
  "featureCodes": ["tienda", "ventas", "stock"],
  "notes": "Agrega stock",
  "setupFeePaid": true
}
```

Al cambiar `featureCodes`, la API:

1. Cancela los ítems que ya no se contratan.
2. Agrega los nuevos con el precio actual.
3. Recalcula el 50% sobre la funcionalidad activa más barata.
4. Ajusta el setup según corresponda.

### `POST /contracts/:id/setup-fee` · superadmin

```json
{ "paid": true }
```

---

## Usuarios del comercio

Solo el **owner** gestiona el equipo.

### `GET /users`

Lista owner, admin y staff del comercio.

### `POST /users/invite`

```json
{ "email": "staff@comercio.com", "fullName": "Ana Gómez", "role": "staff" }
```

`role`: `owner`, `admin` o `staff`. Respuesta `201`; en desarrollo incluye `inviteToken`.

### `PATCH /users/:id`

```json
{ "fullName": "Ana G.", "role": "admin", "status": "disabled" }
```

- Deshabilitar revoca los refresh tokens del usuario.
- No se puede deshabilitar ni quitar el rol al último owner activo.
- El owner no puede modificarse a sí mismo el rol ni deshabilitarse.

### `POST /users/:id/resend-invite`

Regenera el token de invitación. Solo para usuarios en estado `invited`.

---

## Métricas · superadmin

### `GET /metrics/overview`

```json
{
  "tenants": { "total": 2, "active": 2, "suspended": 0, "cancelled": 0, "newThisMonth": 2 },
  "users": { "total": 5, "superadmins": 1, "owners": 2, "admins": 0, "staff": 2, "active": 4, "invited": 1 },
  "contracts": { "live": 2, "trial": 0, "pastDue": 0, "cancelled": 0 },
  "revenue": { "mrr": 86000, "setupPending": 130000, "arpu": 43000 },
  "featureAdoption": [
    { "code": "tienda", "name": "Tienda online", "contracts": 2, "monthlyRevenue": 44000 }
  ],
  "growth": [{ "month": "2026-11", "tenants": 2, "mrr": 86000 }]
}
```

- `mrr`: suma de ítems activos de contratos vigentes, con descuentos aplicados.
- `setupPending`: setups no bonificados y no cobrados.
- `growth`: últimos 12 meses.

---

## Auditoría · superadmin

### `GET /audit`

Parámetros: `page`, `limit`, `tenantId`, `action`, `entity`, `from`, `to`.

```json
{
  "data": [
    {
      "id": 12,
      "actorEmail": "admin@nuvora.com",
      "tenantName": "Almacén Don Pedro",
      "action": "contract.updated",
      "entity": "contract",
      "entityId": "uuid",
      "metadata": { "changes": { "featureCodes": ["tienda"] } },
      "ip": "181.0.0.1",
      "createdAt": "2026-11-30T12:00:00.000Z"
    }
  ],
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPages": 1 }
}
```

Acciones registradas en fase 1: `auth.invite_accepted`, `auth.password_reset_requested`, `tenant.created`, `tenant.updated`, `contract.created`, `contract.updated`, `domain.added`, `domain.updated`, `domain.removed`, `user.invited`, `user.invite_resent`, `user.updated`, `feature.updated`, `storefront.updated`.

---

## Público (sin autenticación)

Para la web de NUVORA y las tiendas.

### `GET /public/features`

Lista de funcionalidades activas con precio.

### `GET /public/pricing`

```json
{
  "features": [],
  "setup": { "withStore": 65000, "withoutStore": 35000 },
  "thirdFeatureDiscountPct": 50,
  "updatedAt": "2026-11-30T12:00:00.000Z"
}
```

### `GET /public/resolve?host=tienda.com`

Resuelve el comercio por dominio. Ideal para middleware de tienda o verificación de TLS.

```json
{
  "tenantId": "uuid",
  "slug": "almacen-don-pedro",
  "name": "Almacén Don Pedro",
  "primaryDomain": "tienda.com",
  "features": ["tienda", "ventas", "stock"]
}
```

### `GET /public/stores/:slug/config`

### `GET /public/stores/by-host/config?host=tienda.com`

### `GET /store/:slug/config`

Las tres devuelven la configuración pública que necesita una tienda:

```json
{
  "tenant": {
    "id": "uuid",
    "name": "Almacén Don Pedro",
    "slug": "almacen-don-pedro",
    "currency": "ARS",
    "timezone": "America/Argentina/Buenos_Aires",
    "status": "active"
  },
  "branding": {
    "logoUrl": null,
    "primaryColor": "#1f6feb",
    "heroTitle": "Todo para tu casa",
    "theme": {},
    "contactEmail": "hola@comercio.com",
    "instagramUrl": null,
    "whatsapp": null,
    "policies": null,
    "updatedAt": "2026-11-30T12:00:00.000Z"
  },
  "features": [{ "code": "tienda", "name": "Tienda online" }],
  "domains": [{ "hostname": "tienda.com", "isPrimary": true }],
  "generatedAt": "2026-11-30T12:00:00.000Z"
}
```

Si el comercio está suspendido responde `423 TENANT_INACTIVE`. La tienda debe mostrar un aviso de no disponible y evitar el checkout.

---

## Feature gating

Los endpoints de fase 2 y 3 (productos, stock, pedidos, compradores, puntos) usarán `app.requireFeature('tienda' | 'ventas' | 'stock')`. Si el comercio no contrató la funcionalidad, la API responde:

```json
{ "error": { "code": "FEATURE_NOT_CONTRACTED", "message": "La funcionalidad \"stock\" no está contratada por este comercio" } }
```

El superadmin puede auditar cualquier endpoint sin contratar. La tienda también debe ocultar en la UI lo que no está en `features`.

---

## Salud

- `GET /health` → `{ "status": "ok", "version": "1.0.0", "uptimeSeconds": 42 }`
- `GET /health/ready` → verifica PostgreSQL; `503` si no responde.

---

## Pendiente para próximas fases

Ver [`FASES.md`](FASES.md). En fase 1 **no** existen todavía endpoints de productos, stock, pedidos, compradores, puntos ni checkout.
