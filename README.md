# NUVORA API

Backend de NUVORA: administra los comercios clientes, las funcionalidades que contratan, sus usuarios, dominios, contratos y métricas globales. Es el único punto de integración para la web de NUVORA y para las tiendas de cada comercio.

- **Stack:** Node.js 22+ · TypeScript · Fastify 5 · PostgreSQL 18 · SQL crudo con `pg` (sin ORM)
- **Estado:** Fase 1 completa (núcleo SaaS, auth, roles, contratos, dominios, auditoría y métricas) + autoservicio con período de prueba de 30 días
- **Documentación:** [`docs/API.md`](docs/API.md) · [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md) · [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md) · [`docs/INTEGRACION-NEXTJS.md`](docs/INTEGRACION-NEXTJS.md) · [`docs/FASES.md`](docs/FASES.md)
- **OpenAPI:** `GET /docs` (Swagger UI) y `GET /openapi.json`

---

## Puesta en marcha

### 1. Requisitos

- Node.js 22 o superior
- PostgreSQL 18
- npm 10+

### 2. Base de datos

Con una instalación normal de PostgreSQL en Arch Linux:

```bash
sudo pacman -S --needed postgresql
sudo -u postgres initdb -D /var/lib/postgres/data
sudo systemctl enable --now postgresql

sudo -u postgres psql -c "CREATE ROLE nuvora LOGIN PASSWORD 'nuvora_dev_password';"
sudo -u postgres psql -c "CREATE DATABASE nuvora OWNER nuvora;"
sudo -u postgres psql -c "CREATE DATABASE nuvora_test OWNER nuvora;"
```

> En este equipo hay un PostgreSQL 18 aislado en `~/.local` escuchando en el puerto **55432** (ver [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md#postgresql-local-sin-root)). El archivo `.env` ya apunta a ese puerto.

### 3. Configuración

```bash
cp .env.example .env
# Editar DATABASE_URL y JWT_SECRET
```

Generar un secreto:

```bash
openssl rand -base64 48
```

### 4. Instalar, migrar y arrancar

```bash
npm install
npm run db:migrate
npm run db:seed       # crea el superadmin definido en .env
npm run dev
```

La API queda en `http://localhost:3000` y la documentación en `http://localhost:3000/docs`.

Credenciales de desarrollo por defecto (definidas en `.env`):

```
admin@nuvora.com / admin12345
```

> Cambiarlas siempre antes de desplegar.

---

## Scripts

| Script | Qué hace |
|---|---|
| `npm run dev` | Servidor con recarga (`tsx watch`) |
| `npm run build` | Compila TypeScript a `dist/` |
| `npm start` | Ejecuta la versión compilada |
| `npm run db:migrate` | Aplica migraciones pendientes |
| `npm run db:seed` | Crea el superadmin inicial si no existe |
| `npm run db:reset` | **Borra** el esquema y reaplica migraciones (solo desarrollo) |
| `npm test` | Tests de integración y unitarios (usa `nuvora_test`) |
| `npm run typecheck` | Verificación de tipos |
| `npm run trials:expire` | Pasa a `active` los contratos `trial` vencidos (cron) |
| `npm run openapi:export` | Genera `openapi.json` |
| `npm run load:test` | Prueba de carga con autocannon |

---

## Variables de entorno

| Variable | Default | Descripción |
|---|---|---|
| `NODE_ENV` | `development` | `development`, `test` o `production` |
| `HOST` / `PORT` | `0.0.0.0` / `3000` | Escucha del servidor |
| `TRUST_PROXY` | `true` | Confiar en `X-Forwarded-*` detrás de un proxy |
| `DATABASE_URL` | — | Cadena de conexión PostgreSQL |
| `DATABASE_POOL_MAX` | `10` | Conexiones máximas del pool |
| `JWT_SECRET` | — | Secreto HS256 de al menos 32 caracteres |
| `ACCESS_TOKEN_TTL` | `15m` | Vida del access token |
| `REFRESH_TOKEN_TTL_DAYS` | `30` | Vida del refresh token |
| `CORS_ORIGINS` | `http://localhost:3000` | Orígenes permitidos, separados por coma |
| `LOG_LEVEL` | `info` | Nivel de logs de Pino |
| `ENABLE_DOCS` | `true` | Habilita `/docs` y `/openapi.json` |
| `EXPOSE_AUTH_TOKENS` | `false` | Devuelve tokens de invitación/reset en la respuesta (solo desarrollo) |
| `SEED_SUPERADMIN_*` | — | Datos del superadmin inicial para `db:seed` |

---

## Estructura

```
src/
  app.ts                 # Construcción de Fastify, plugins, errores y OpenAPI
  server.ts              # Arranque y apagado ordenado
  config/env.ts          # Validación de variables de entorno con Zod
  db/
    pool.ts              # Pool de PostgreSQL y helper de transacciones
    migrate.ts           # Runner de migraciones SQL
    seed.ts              # Superadmin inicial
    reset.ts             # Reset de desarrollo
  lib/                   # Errores, auditoría, precios, tokens, slugs, serialización
  modules/
    auth/                # Login, registro, refresh rotativo, invitaciones, reset
    onboarding/          # Alta del comercio propio y período de prueba
    features/            # Funcionalidades y precios
    tenants/             # Comercios, dominios y branding
    contracts/           # Contratos e ítems contratados
    users/               # Equipo del comercio
    metrics/             # Panel global del superadmin
    audit/               # Consulta de auditoría
    public/              # Endpoints sin auth para tiendas y web
  schemas/               # Esquemas Zod compartidos
  types/                 # Aumento de tipos de Fastify
migrations/              # SQL versionado
tests/                   # Integración con Vitest
scripts/                 # OpenAPI y carga
docs/                    # Documentación
```

---

## Roles y permisos

| Rol | Alcance | Puede |
|---|---|---|
| `superadmin` | Plataforma | Todo: comercios, contratos, funcionalidades, dominios, branding, métricas, auditoría |
| `owner` | Comercio | Su equipo, catálogo (fase 2), stock, pedidos y compradores; ve su contrato y URL |
| `admin` | Comercio | Operación: catálogo, stock, pedidos; no gestiona usuarios ni configuración |
| `staff` | Comercio | Registrar ventas y consultar catálogo/stock |
| `customer` | Comercio | Comprar, ver sus pedidos y puntos (fase 3) |
| `guest` | Comercio | Comprar sin cuenta; no acumula puntos (fase 3) |

Los tokens llevan `aud: platform` para superadmin y `aud: tenant` para el resto del staff. El guard `requireFeature(code)` bloquea endpoints cuando el comercio no contrató la funcionalidad.

---

## Reglas comerciales implementadas

- **Tienda online:** $22.000/mes
- **Gestión de ventas:** $15.000/mes
- **Control de stock:** $12.000/mes
- **Tercera funcionalidad:** 50% de descuento en la más barata → las tres quedan en **$43.000/mes**
- **Setup:** $65.000 si incluye Tienda online, $35.000 si no
- **Bonificación:** `setupFeeWaived` deja el setup en $0
- Los precios y descuentos se congelan en `contract_items`

Ejemplos verificados por los tests:

| Funcionalidades | Mensual | Setup |
|---|---:|---:|
| Tienda + Ventas + Stock | $43.000 | $65.000 |
| Tienda + Stock | $34.000 | $65.000 |
| Ventas + Stock | $27.000 | $35.000 |
| Tienda | $22.000 | $65.000 |

---

## Autoservicio y período de prueba

1. `POST /auth/register` crea la cuenta del owner (sin comercio) y devuelve tokens.
2. `POST /onboarding/business` crea el comercio, el branding base y un contrato `trial` de 30 días con todas las funcionalidades activas y setup exento. Devuelve tokens nuevos con el `tenantId`.
3. `GET/PATCH /tenants/me` (alias `/tenants/current`) permite consultar y editar los datos del comercio. El `slug` queda fijo tras el alta.
4. Al vencer el trial, `npm run trials:expire` pasa el contrato a `active` y comienza la facturación mensual. Programarlo con cron/systemd; el cobro real se integra en una fase posterior.

---

## Tests

```bash
npm test
npm run typecheck
```

Los tests usan la base `nuvora_test` y truncan las tablas de negocio en cada archivo. La suite cubre auth, rotación de refresh tokens, RBAC, autoservicio, creación de comercios, cálculo de contratos, dominios, invitaciones, auditoría, métricas y precios.

Prueba de carga contra un servidor local:

```bash
npm run dev
npm run load:test -- http://127.0.0.1:3000 15 50
```

---

## Documentación

- [`docs/API.md`](docs/API.md): referencia de endpoints, errores, paginación y ejemplos.
- [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md): modelo de datos, multi-tenancy, auth y decisiones.
- [`docs/DESPLIEGUE.md`](docs/DESPLIEGUE.md): PostgreSQL, systemd, Caddy/Nginx, Docker, backups y TLS.
- [`docs/INTEGRACION-NEXTJS.md`](docs/INTEGRACION-NEXTJS.md): BFF con cookies `httpOnly`, login, refresh y resolución de tiendas por dominio.
- [`docs/FASES.md`](docs/FASES.md): alcance entregado y próximas fases.

> Esta API no incluye la web de NUVORA ni las tiendas: ambas son aplicaciones separadas que la consumen.
