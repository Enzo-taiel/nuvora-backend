# Fases del proyecto

La API se construye por fases. La web de NUVORA y las tiendas son proyectos separados que la consumen.

---

## Fase 1 · Núcleo SaaS y roles — ✅ entregada

**Objetivo:** que NUVORA pueda dar de alta comercios, contratar funcionalidades, invitar usuarios y ver su negocio.

### Incluido

- Scaffold Node.js + TypeScript + Fastify.
- PostgreSQL con migraciones SQL propias y `schema_migrations`.
- Pool de conexiones, transacciones y helpers.
- Autenticación:
  - login con Argon2id,
  - access JWT (15 min) con audiencias `platform`/`tenant`,
  - refresh opaco rotativo (30 días) hasheado en base,
  - logout, cambio de contraseña, invitaciones y recuperación.
- RBAC: `superadmin`, `owner`, `admin`, `staff`.
- CRUD de comercios y estados (`active/suspended/cancelled`).
- Catálogo de funcionalidades y precios.
- Contratos con ítems, descuento del 50%, setup de $65.000/$35.000 y bonificación.
- Dominios propios administrados por superadmin.
- Branding y configuración pública de tienda.
- Equipo del comercio: invitar, cambiar rol, deshabilitar, reenviar invitación.
- Auditoría append-only.
- Métricas globales: comercios, usuarios, MRR, ARPU, setup pendiente, adopción y crecimiento.
- Endpoints públicos de lectura para tiendas.
- OpenAPI 3.1 + Swagger UI.
- Tests de integración y unitarios, typecheck, build, Docker y documentación.

### Decisiones cerradas

- Un comercio tiene **un contrato vigente** a la vez.
- Los precios se congelan por ítem; cambiar la lista no altera contratos.
- El superadmin administra dominios y branding; el comercio solo los ve.
- El estado de pago es manual en v1.
- No se toca la web de NUVORA.

---

## Fase 2 · Operación del comercio — ⏳ siguiente

**Objetivo:** que el owner/admin carguen catálogo y operen ventas y stock.

### Modelo de datos propuesto

```
categories (tenant_id, name, slug, sort_order, is_active)
products (tenant_id, category_id, name, slug, description, sku, price, cost,
          is_active, track_stock, created_at, updated_at)
product_images (product_id, url, alt, sort_order)
product_variants (product_id, name, sku, price_delta, stock, attributes jsonb)
stock_movements (tenant_id, product_id, variant_id, type, quantity, reason,
                 reference_type, reference_id, actor_user_id, created_at)
customers (tenant_id, email, password_hash, full_name, phone, status, points_balance)
sales / orders (tenant_id, customer_id, number, status, channel, subtotal, discount,
                total, payment_status, payment_method, created_at)
sale_items (sale_id, product_id, variant_id, quantity, unit_price, discount, total)
point_transactions (tenant_id, customer_id, sale_id, points, type, reason, created_at)
```

### Endpoints previstos

**Catálogo (owner/admin, feature `tienda` o `ventas`):**

- `GET/POST /dashboard/categories`
- `PATCH/DELETE /dashboard/categories/:id`
- `GET/POST /dashboard/products`
- `GET/PATCH/DELETE /dashboard/products/:id`
- `POST /dashboard/products/:id/images` (URL firmada a S3/R2)
- `POST /dashboard/products/:id/variants`

**Stock (feature `stock`):**

- `GET /dashboard/stock`
- `POST /dashboard/stock/movements`
- `GET /dashboard/stock/alerts`

**Ventas (feature `ventas`):**

- `GET/POST /dashboard/sales`
- `GET /dashboard/sales/:id`
- `PATCH /dashboard/sales/:id/status`
- `PATCH /dashboard/sales/:id/payment`

**Compradores:**

- `GET /dashboard/customers`
- `GET /dashboard/customers/:id`
- `PATCH /dashboard/customers/:id`

**Público de tienda (solo lectura):**

- `GET /public/stores/:slug/categories`
- `GET /public/stores/:slug/products`
- `GET /public/stores/:slug/products/:productSlug`

**Dashboard del comercio:**

- `GET /dashboard/overview` (ventas del día/mes, stock bajo, pedidos pendientes, top productos).

### Reglas

- El cliente solo carga su catálogo; dominio, branding y contratación siguen siendo del superadmin.
- `requireFeature('tienda')` para catálogo público; `requireFeature('ventas')` para ventas; `requireFeature('stock')` para movimientos.
- Cada movimiento de stock es inmutable y ajusta el saldo en una transacción.
- Las ventas descuentan stock solo si `track_stock = true`.
- Las imágenes usan object storage; en desarrollo, almacenamiento local.

---

## Fase 3 · Tienda transaccional — ⏳

**Objetivo:** que el comprador navegue, compre y siga su pedido.

### Incluido

- Registro/login de compradores **por comercio** (audiencia `customer`).
- Unicidad `(tenant_id, lower(email))`.
- Checkout como invitado y como registrado.
- Puntos:
  - ledger inmutable por comercio,
  - 1 punto por cada $100 ARS configurable por comercio,
  - se acreditan al marcar el pedido como pagado,
  - sin canje hasta esta fase.
- Seguimiento de pedidos.
- Canje de puntos.
- Emails transaccionales (invitación, reset, pedido, bienvenida).
- Rate limits y caché específicos del storefront.
- Pasarela de pago online (opcional; v1 manual).

### Reglas

- El invitado compra sin cuenta y **no** acumula puntos.
- Los puntos y pedidos son siempre del par `(comercio, comprador)`.
- El checkout valida stock y precio en el servidor; nunca confía en el total del cliente.
- La tienda oculta el checkout si no tiene `tienda` contratada.
- El comprador solo ve sus propios pedidos y puntos.

### Endpoints previstos

- `POST /store/:slug/auth/register`
- `POST /store/:slug/auth/login`
- `POST /store/:slug/auth/refresh`
- `GET /store/:slug/me`
- `GET /store/:slug/me/orders`
- `GET /store/:slug/me/points`
- `POST /store/:slug/checkout`
- `GET /store/:slug/orders/:number` (con token o código de seguimiento)
- `POST /store/:slug/points/redeem`

---

## Fuera de alcance por ahora

- Facturación electrónica y AFIP.
- Multi-sucursal por comercio.
- Impersonación de usuarios por parte del superadmin (solo lectura auditada cuando se agregue soporte).
- App móvil nativa.
- Microservicios, colas o event sourcing.

---

## Orden de trabajo sugerido para fase 2

1. Migraciones de categorías, productos, imágenes, variantes y stock.
2. CRUD de categorías y productos con permisos y feature gating.
3. Subida de imágenes (S3/R2 con URL firmada).
4. Movimientos de stock y alertas.
5. Compradores por comercio.
6. Ventas/pedidos y descuento de stock.
7. Ledger de puntos al marcar pago.
8. Endpoints públicos de catálogo para que la tienda empiece a maquetarse.
9. Dashboard del comercio.
10. Tests de aislamiento entre comercios y de concurrencia de stock.
