# Despliegue

## Opciones

| Escenario | Recomendación |
|---|---|
| Desarrollo local | PostgreSQL local + `npm run dev` |
| Producción simple | PostgreSQL en el mismo servidor + systemd + Caddy/Nginx |
| Producción reproducible | Docker Compose con `postgres:18-alpine` + API |
| Escala futura | PostgreSQL gestionado + 1..N instancias stateless de la API detrás de un balanceador |

La API **no** sirve la web de NUVORA ni las tiendas. Cada una se despliega por separado y solo necesita la URL de la API.

---

## PostgreSQL local sin root (entorno actual)

Este equipo no tiene el paquete `postgresql` instalado por `pacman`, pero sí un PostgreSQL 18 aislado en el home del usuario, escuchando en el puerto **55432**.

```bash
export PGBIN=$HOME/.local/pgsql/18.7/usr/bin
export PGDATA=$HOME/.local/share/nuvora-pg/data

# Iniciar
$PGBIN/pg_ctl -D "$PGDATA" -l $HOME/.local/share/nuvora-pg/postgres.log \
  -o "-p 55432 -k /tmp/opencode/pg-socket" start

# Verificar
pg_isready -h 127.0.0.1 -p 55432

# Detener
$PGBIN/pg_ctl -D "$PGDATA" stop
```

Bases creadas: `nuvora` y `nuvora_test`, rol `nuvora` con clave `nuvora_dev_password` (solo desarrollo).

> Esto es un arreglo de desarrollo. Para producción usar una instalación normal o Docker.

---

## PostgreSQL en producción (Arch Linux)

```bash
sudo pacman -S --needed postgresql
sudo -u postgres initdb -D /var/lib/postgres/data
sudo systemctl enable --now postgresql
```

Crear rol y base:

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE nuvora LOGIN PASSWORD 'CLAVE_FUERTE';
CREATE DATABASE nuvora OWNER nuvora;
SQL
```

Ajustes recomendados en `postgresql.conf` (servidor chico/mediano):

```
listen_addresses = 'localhost'
max_connections = 100
shared_buffers = 256MB
effective_cache_size = 768MB
work_mem = 8MB
maintenance_work_mem = 64MB
wal_compression = on
```

`pg_hba.conf`: autenticación `scram-sha-256` para `nuvora` desde `127.0.0.1`.

### Copias de seguridad

```bash
# Backup comprimido
pg_dump "postgres://nuvora:CLAVE@127.0.0.1:5432/nuvora" \
  --format=custom --file=/var/backups/nuvora-$(date +%F).dump

# Restaurar
pg_restore --clean --if-exists --dbname "postgres://nuvora:CLAVE@127.0.0.1:5432/nuvora" \
  /var/backups/nuvora-2026-11-30.dump
```

Programar con `systemd` timer o `cron` y copiar fuera del servidor. Probar la restauración al menos una vez por trimestre.

---

## API con systemd

```ini
# /etc/systemd/system/nuvora-api.service
[Unit]
Description=NUVORA API
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
Type=simple
User=nuvora
Group=nuvora
WorkingDirectory=/srv/nuvora-api
EnvironmentFile=/srv/nuvora-api/.env
ExecStart=/usr/bin/node dist/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/srv/nuvora-api
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

Despliegue:

```bash
git clone <repo> /srv/nuvora-api
cd /srv/nuvora-api
npm ci
cp .env.production.example .env   # completar
npm run build
node dist/db/migrate-cli.js
node dist/db/seed.js
sudo systemctl enable --now nuvora-api
```

Actualizaciones:

```bash
cd /srv/nuvora-api
git pull
npm ci
npm run build
node dist/db/migrate-cli.js
sudo systemctl restart nuvora-api
```

Las migraciones son idempotentes: `schema_migrations` evita reaplicar archivos.

---

## Vencimiento de períodos de prueba

El autoservicio crea contratos `trial` con `trial_ends_at`. Para iniciar la facturación mensual, un job debe pasarlos a `active`:

```bash
cd /srv/nuvora-api
node dist/db/expire-trials-cli.js
```

Cron diario a las 03:00:

```cron
0 3 * * * cd /srv/nuvora-api && /usr/bin/node dist/db/expire-trials-cli.js >> /var/log/nuvora-trials.log 2>&1
```

Opcional con systemd timer:

```ini
# /etc/systemd/system/nuvora-trials.service
[Unit]
Description=NUVORA · cierre de períodos de prueba
After=network-online.target postgresql.service

[Service]
Type=oneshot
User=nuvora
Group=nuvora
WorkingDirectory=/srv/nuvora-api
EnvironmentFile=/srv/nuvora-api/.env
ExecStart=/usr/bin/node dist/db/expire-trials-cli.js
```

```ini
# /etc/systemd/system/nuvora-trials.timer
[Unit]
Description=Ejecuta el cierre de trials cada día

[Timer]
OnCalendar=*-*-* 03:00:00
Persistent=true

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl enable --now nuvora-trials.timer
```

El script es idempotente: solo toca contratos `trial` con `trial_ends_at <= now()`. El cobro real (Mercado Pago/Stripe) se integra en una fase posterior.

---

## Reverse proxy y TLS

La API debe ir detrás de HTTPS. Ejemplo con **Caddy**:

```caddyfile
api.nuvora.com {
  encode zstd gzip
  reverse_proxy 127.0.0.1:3000 {
    header_up X-Real-IP {remote_host}
  }
}
```

Caddy obtiene y renueva el certificado automáticamente. Mantener `TRUST_PROXY=true` para que `request.ip` use `X-Forwarded-For`.

Ejemplo con **Nginx**:

```nginx
server {
  listen 443 ssl http2;
  server_name api.nuvora.com;

  ssl_certificate     /etc/letsencrypt/live/api.nuvora.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/api.nuvora.com/privkey.pem;

  client_max_body_size 1m;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

### Dominios de las tiendas

La API **no** gestiona DNS ni certificados de las tiendas. El flujo acordado es:

1. El cliente entrega o compra su dominio.
2. NUVORA configura el DNS (`A`/`CNAME`) apuntando al despliegue de esa tienda.
3. Cada tienda se despliega con su propio TLS (Caddy, Nginx o el proveedor de hosting).
4. La tienda resuelve su comercio con `GET /public/resolve?host=...` o usando `NUVORA_TENANT_SLUG`.
5. El superadmin registra el hostname en `tenant_domains` para que la API lo reconozca y lo exponga en `config`.

Si más adelante se centralizan todas las tiendas en un solo servidor, se puede agregar un endpoint interno de autorización TLS on-demand sin cambiar el modelo de datos.

---

## Docker Compose

Incluido en el repositorio:

```bash
cp .env.production.example .env
# Definir JWT_SECRET, POSTGRES_PASSWORD, SEED_SUPERADMIN_*
docker compose up -d --build
docker compose logs -f api
```

El contenedor de la API ejecuta migraciones, seed y luego arranca. PostgreSQL persiste en el volumen `nuvora_pgdata`.

Para actualizar:

```bash
git pull
docker compose up -d --build
```

---

## Variables críticas en producción

| Variable | Obligatoria | Nota |
|---|---|---|
| `DATABASE_URL` | ✅ | Usar `sslmode=require` si la base está fuera del host |
| `JWT_SECRET` | ✅ | 48 bytes aleatorios; nunca reutilizar el de desarrollo |
| `CORS_ORIGINS` | ✅ | Solo dominios reales de NUVORA y tiendas que llamen desde el navegador |
| `ENABLE_DOCS` | recomendado | `false` si la documentación no debe ser pública |
| `EXPOSE_AUTH_TOKENS` | ✅ | **Siempre `false`** en producción |
| `SEED_SUPERADMIN_*` | primera vez | Cambiar la clave después del primer login |
| `TRUST_PROXY` | ✅ | `true` detrás de Caddy/Nginx |

---

## Checklist de salida a producción

- [ ] `JWT_SECRET` aleatorio y distinto del de desarrollo.
- [ ] Clave de PostgreSQL fuerte y `pg_hba` con `scram-sha-256`.
- [ ] `EXPOSE_AUTH_TOKENS=false`.
- [ ] `CORS_ORIGINS` con dominios reales, sin comodines.
- [ ] HTTPS terminado en el proxy y HSTS activo.
- [ ] Migraciones aplicadas y `npm run db:seed` ejecutado.
- [ ] Job diario de vencimiento de trials activo (`nuvora-trials.timer` o cron).
- [ ] Superadmin con contraseña cambiada.
- [ ] Backups automáticos + restauración probada.
- [ ] Logs centralizados y alertas de errores 5xx.
- [ ] `GET /health/ready` monitoreado.
- [ ] Rate limits revisados según tráfico esperado.
- [ ] Documentación OpenAPI desactivada si no es pública.

---

## Observabilidad mínima

- **Salud:** `GET /health` y `GET /health/ready` para el balanceador o Uptime Kuma.
- **Logs:** Pino en JSON en producción (`LOG_LEVEL=info`); enviar a journald o a un colector.
- **Base:** `pg_stat_activity`, `pg_stat_statements`, tamaño de tablas y conexiones del pool.
- **Negocio:** MRR, altas, contratos vencidos y setups pendientes desde `/metrics/overview`.
- **Errores:** alertar ante picos de 5xx, `RATE_LIMITED` o fallos de conexión a PostgreSQL.

---

## Capacidad

Para la escala declarada (2 clientes que juntos pueden superar 200 usuarios), una instancia de API con 2 vCPU / 2 GB y PostgreSQL con 2 vCPU / 4 GB es más que suficiente. El cuello de botella esperable es la base de datos, no Node.

Si en el futuro hay que escalar:

1. Subir `DATABASE_POOL_MAX` con cuidado (la suma de pools no debe superar `max_connections`).
2. Replicar la API (stateless) detrás del proxy.
3. Agregar réplica de lectura para reportes.
4. Introducir caché para catálogo público y configuración de tienda.
5. Activar RLS y particionar tablas de alto volumen (pedidos, movimientos de stock).
