# Arquitectura

## Vista general

```
┌─────────────────────┐        ┌─────────────────────┐
│  Nuvora Web         │        │  Tienda del comercio│
│  Next.js + BFF      │        │  Next.js/Astro + BFF│
└──────────┬──────────┘        └──────────┬──────────┘
           │ HTTPS                        │ HTTPS
           └──────────────┬───────────────┘
                          ▼
                 ┌──────────────────┐
                 │   NUVORA API     │
                 │ Fastify + Node   │
                 └────────┬─────────┘
                          ▼
                 ┌──────────────────┐
                 │   PostgreSQL 18  │
                 └──────────────────┘
```

- La API es el **único** punto de integración.
- La web de NUVORA y cada tienda son despliegues independientes. La API no sirve HTML ni assets.
- La tienda resuelve su comercio por slug o por dominio y consume `GET /public/stores/:slug/config`.

## Por qué este stack

| Decisión | Motivo |
|---|---|
| **Node.js + TypeScript** | Mismo lenguaje que el frontend Next.js; contratos compartibles; contratación y mantenimiento simples. |
| **Fastify 5** | Bajo overhead, validación y serialización rápidas, plugins maduros, OpenAPI nativo. |
| **PostgreSQL 18 + SQL crudo (`pg`)** | El dominio es relacional y transaccional. Sin ORM: consultas explícitas, control de índices, `EXPLAIN` directo y menos magia. |
| **Zod** | Validación de entrada y generación de OpenAPI desde un solo esquema. |
| **JWT + refresh rotativo** | API stateless; el refresh se puede revocar y rotar. |
| **Argon2id** | Hash de contraseñas resistente a GPU. |
| **Esquema compartido con `tenant_id`** | Simple para decenas/cientos de comercios; RLS opcional más adelante. |

Con 2 clientes y >200 usuarios concurrentes, este stack sobra. No se justifican microservicios, colas ni Go en esta etapa.

## Modelo de datos

```
tenants ──< users
   │          └──< user_refresh_tokens
   │          └──< user_tokens
   ├──< contracts ──< contract_items >── features
   ├──< tenant_domains
   └──1 storefront_settings

audit_logs >── users (actor) / tenants
```

| Tabla | Rol |
|---|---|
| `tenants` | Comercios clientes de NUVORA. `slug` único; `status` (`active/suspended/cancelled`). |
| `users` | Superadmins (`tenant_id NULL`) y staff del comercio (`owner/admin/staff`). Email único global en minúsculas. |
| `features` | Catálogo vendible: `tienda`, `ventas`, `stock`, con precio mensual. |
| `contracts` | Contrato del comercio. **Un solo contrato vigente** por comercio (`trial/active/past_due`). |
| `contract_items` | Funcionalidades contratadas con precio y descuento **congelados**. Los cancelados quedan como historial. |
| `tenant_domains` | Dominios propios. Único hostname global; un solo primario por comercio. |
| `storefront_settings` | Branding y datos públicos que consume la tienda. |
| `user_refresh_tokens` | Refresh tokens opacos hasheados (SHA-256), con expiración y revocación. |
| `user_tokens` | Invitaciones y resets, de un solo uso. |
| `audit_logs` | Append-only; actor, comercio, acción, entidad, metadata e IP. |
| `schema_migrations` | Control de migraciones aplicadas. |

### Convenciones SQL

- UUID v4 (`gen_random_uuid()`) como PK de negocio.
- `timestamptz` en todas las fechas; `date` para inicio/fin de contrato.
- `numeric(12,2)` para dinero. Nunca `float`.
- `CHECK` para formatos de slug, moneda, email y hostname.
- Triggers `set_updated_at()` en tablas mutables.
- Índices únicos parciales para invariantes:
  - un contrato vigente por comercio;
  - una funcionalidad activa por contrato;
  - un dominio primario por comercio.

## Multi-tenancy

- **Esquema compartido** con `tenant_id` en cada tabla de comercio.
- Todas las consultas del dashboard filtran por el `tenantId` del token, nunca por un valor enviado por el cliente.
- El superadmin es la única excepción y accede por endpoints explícitos.
- El aislamiento se cubre con tests de integración.
- **Evolución:** se puede activar Row Level Security (RLS) por `tenant_id` sin cambiar el modelo. La API usaría un rol de base con `SET LOCAL app.tenant_id` por transacción.

### Reglas de negocio por comercio

- El email del comprador será único **por comercio**: `(tenant_id, lower(email))` (fase 2/3).
- Los puntos serán un ledger por comercio, no globales.
- Un comprador de un comercio no existe para otro.

## Autenticación y sesiones

### Access token

JWT HS256 firmado con `JWT_SECRET`:

```json
{
  "sub": "uuid-del-usuario",
  "aud": "tenant",
  "type": "access",
  "role": "owner",
  "tenantId": "uuid-del-comercio",
  "email": "owner@comercio.com",
  "iat": 1764518400,
  "exp": 1764519300
}
```

- `aud` es `platform` para superadmin y `tenant` para el resto.
- El guard rechaza tokens con `type !== "access"` o audiencia incorrecta.
- Vida: 15 minutos.

### Refresh token

- Opaco (48 bytes aleatorios, base64url).
- Se guarda solo su SHA-256.
- Rotación obligatoria: al usarlo se revoca y se emite otro.
- Reutilizar uno revocado devuelve `401`.
- Vida: 30 días.
- Deshabilitar un usuario o cambiar su contraseña revoca todas sus sesiones.

### Invitaciones

- Se crea el usuario en estado `invited` con un hash de contraseña aleatorio (nunca utilizable).
- Token de un solo uso, 7 días.
- Aceptar la invitación define la contraseña y activa la cuenta.

### Contraseñas

Argon2id con `memoryCost 19456`, `timeCost 2`, `parallelism 1`, salida de 32 bytes. Se validan con un mínimo de 8 caracteres.

## RBAC

| Recurso | superadmin | owner | admin | staff |
|---|:---:|:---:|:---:|:---:|
| Comercios (CRUD) | ✅ | — | — | — |
| Contratos y precios | ✅ | lectura | lectura | lectura |
| Funcionalidades | ✅ | — | — | — |
| Dominios | ✅ | — | — | — |
| Branding | ✅ | — | — | — |
| Equipo del comercio | ✅ | ✅ | — | — |
| Catálogo / stock / pedidos (fase 2) | auditoría | ✅ | ✅ | consulta/venta |
| Compradores (fase 2) | soporte auditado | ✅ | ✅ | — |
| Métricas globales | ✅ | — | — | — |
| Auditoría | ✅ | — | — | — |

El guard `requireTenantRole([...])` se combina con `authenticate`. El guard `requireFeature(code)` se usará en los endpoints de fase 2/3.

## Precios y contratos

Los importes se calculan en **centavos** para evitar errores de punto flotante.

Reglas:

1. Si el comercio contrata **3 o más** funcionalidades, la **más barata** recibe 50% de descuento.
2. Setup: **$65.000** si incluye `tienda`; **$35.000** si no.
3. El setup puede bonificarse (`setupFeeWaived`).
4. Los ítems guardan `price_monthly` y `discount_pct` al momento de contratar.
5. Cambiar el precio de una funcionalidad **no** modifica contratos existentes.
6. Al agregar/quitar funcionalidades se recalculan descuentos y setup, y los ítems que salen quedan `cancelled` con `ended_at`.

El total mensual se deriva de los ítems **activos**, nunca se confía en un total enviado por el cliente.

## Auditoría

Toda mutación administrativa relevante inserta en `audit_logs` dentro de la misma transacción. Se registra:

- actor (`actor_user_id`),
- comercio (`tenant_id`),
- `action` (`entidad.verbo`),
- `entity` + `entity_id`,
- `metadata` JSON con los cambios,
- IP.

No se guardan contraseñas, tokens ni PII innecesaria. La consulta está restringida al superadmin.

## Métricas

`GET /metrics/overview` calcula en SQL:

- comercios por estado y altas del mes,
- usuarios por rol y estado,
- contratos vigentes/trial/vencidos/cancelados,
- **MRR** sumando ítems activos de contratos vigentes con descuento aplicado,
- **setup pendiente** de cobro,
- **ARPU** = MRR / contratos vigentes,
- adopción por funcionalidad,
- crecimiento de 12 meses (altas y MRR).

No hay tabla de facturación todavía: el estado de pago es manual, tal como se definió para la v1.

## Seguridad

- Helmet con CSP desactivada solo porque la API no sirve HTML; Swagger UI usa su propia CSP.
- CORS por allowlist (`CORS_ORIGINS`). Sin `credentials` porque los tokens viajan en headers; el BFF maneja cookies first-party.
- Rate limit global + límites estrictos en login y recuperación.
- Validación Zod en body, query y params.
- Consultas parametrizadas en todo el código (sin interpolación de valores).
- Logs con redacción de `authorization`, `cookie`, contraseñas y tokens.
- Errores sin stack ni detalles internos en producción.
- Documentación OpenAPI desactivable con `ENABLE_DOCS=false`.

### Pendiente de endurecer en producción

- Envío real de emails (invitaciones y reset).
- Rotación de `JWT_SECRET` con periodo de gracia.
- Lista de revocación de access tokens si se requiere corte inmediato.
- RLS como segunda capa de aislamiento.
- Alertas de rate limit y auditoría de accesos a PII.
- HTTPS obligatorio y HSTS en el proxy.

## Rendimiento

- Pool de conexiones configurable (`DATABASE_POOL_MAX`).
- Índices en claves foráneas, estados y fechas de consulta.
- Sin N+1 en listados de comercios: contrato, funcionalidades, usuarios y dominio se resuelven con subconsultas/LATERAL.
- Serialización rápida con esquemas de respuesta.
- Autocannon disponible con `npm run load:test`.

Para la escala esperada (2 clientes, >200 usuarios), una sola instancia y PostgreSQL alcanzan. El escalado horizontal de la API es posible porque es stateless; el límite estará en la base y en el pool.

## Lo que esta API no hace

- No renderiza la web de NUVORA ni las tiendas.
- No configura DNS ni emite certificados TLS.
- No procesa pagos online en v1 (estado manual).
- No envía emails en v1; los tokens se exponen solo en desarrollo.
- No incluye todavía productos, stock, pedidos, compradores ni puntos (fases 2 y 3).
