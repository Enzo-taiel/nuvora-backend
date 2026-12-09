# Integración con Next.js

La API entrega tokens en JSON. **No** maneja cookies. Cada aplicación (la web de NUVORA y cada tienda) debe tener un **BFF** que guarde los tokens en cookies `httpOnly` de su propio dominio.

## Regla de oro

```
Navegador ──cookie httpOnly──> BFF (Next.js) ──Authorization: Bearer──> API NUVORA
```

- El navegador **nunca** ve el access token ni el refresh token.
- Los tokens no van en `localStorage`.
- Cada aplicación guarda sus propias cookies; no se comparten entre NUVORA y las tiendas.

---

## Variables de entorno del frontend

```bash
# Solo servidor (no expone al cliente)
NUVORA_API_URL=https://api.nuvora.com/api/v1

# Tienda: slug del comercio (alternativa a resolver por dominio)
NUVORA_TENANT_SLUG=almacen-don-pedro

# Web: dominio público
NEXT_PUBLIC_SITE_URL=https://nuvora.com
```

Si la tienda resuelve por dominio, no necesita el slug. Si es un despliegue por comercio, el slug por variable de entorno es más simple y evita una llamada extra.

---

## Cookies recomendadas

| Cookie | Contenido | `httpOnly` | `secure` | `sameSite` | `maxAge` |
|---|---|:---:|:---:|:---:|---:|
| `nuvora_access` | access token JWT | ✅ | ✅ prod | `lax` | 15 min |
| `nuvora_refresh` | refresh token opaco | ✅ | ✅ prod | `lax` | 30 días |

En desarrollo `secure: false` para `http://localhost`. En producción siempre `true`.

Para mutaciones sensibles se puede usar `sameSite: 'strict'` o validar el header `Origin` contra el dominio propio.

---

## Login (Route Handler)

`app/api/auth/login/route.ts`

```ts
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const API = process.env.NUVORA_API_URL!;

export async function POST(request: Request) {
  const body = await request.json();

  const response = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });

  const data = await response.json();
  if (!response.ok) {
    return NextResponse.json(data, { status: response.status });
  }

  const jar = await cookies();
  jar.set('nuvora_access', data.accessToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: data.expiresIn
  });
  jar.set('nuvora_refresh', data.refreshToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30
  });

  // El cliente solo recibe el perfil, nunca los tokens.
  return NextResponse.json({ user: data.user });
}
```

`app/api/auth/logout/route.ts`

```ts
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

const API = process.env.NUVORA_API_URL!;

export async function POST() {
  const jar = await cookies();
  const refreshToken = jar.get('nuvora_refresh')?.value;

  if (refreshToken) {
    await fetch(`${API}/auth/logout`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken })
    });
  }

  jar.delete('nuvora_access');
  jar.delete('nuvora_refresh');
  return NextResponse.json({ success: true });
}
```

---

## Helper para llamar la API con refresh automático

`lib/nuvora.ts` (solo servidor)

```ts
import { cookies } from 'next/headers';

const API = process.env.NUVORA_API_URL!;

const COOKIE_OPTS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/'
};

export class SessionExpiredError extends Error {}

async function refreshTokens(): Promise<string | null> {
  const jar = await cookies();
  const refreshToken = jar.get('nuvora_refresh')?.value;
  if (!refreshToken) return null;

  const response = await fetch(`${API}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken })
  });

  if (!response.ok) {
    jar.delete('nuvora_access');
    jar.delete('nuvora_refresh');
    return null;
  }

  const data = await response.json();
  jar.set('nuvora_access', data.accessToken, { ...COOKIE_OPTS, maxAge: data.expiresIn });
  jar.set('nuvora_refresh', data.refreshToken, { ...COOKIE_OPTS, maxAge: 60 * 60 * 24 * 30 });
  return data.accessToken as string;
}

export async function apiFetch(path: string, init: RequestInit = {}) {
  const jar = await cookies();
  let accessToken = jar.get('nuvora_access')?.value;

  const call = (token?: string) =>
    fetch(`${API}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers
      },
      cache: 'no-store'
    });

  let response = await call(accessToken);
  if (response.status !== 401) return response;

  accessToken = (await refreshTokens()) ?? undefined;
  if (!accessToken) throw new SessionExpiredError();

  response = await call(accessToken);
  return response;
}
```

> **Importante:** `cookies()` solo se puede **escribir** en Route Handlers, Server Actions y middleware. Si el refresh ocurre dentro de un Server Component, Next.js no permite setear cookies. En ese caso, redirigí a una Route Handler que refresque y vuelva a la página, o adelantá el refresh en el middleware.

---

## Leer el perfil en un Server Component

```tsx
import { apiFetch } from '@/lib/nuvora';

export default async function DashboardPage() {
  const response = await apiFetch('/auth/me');
  if (response.status === 401) {
    // Redirigir al login
  }
  const { user, features } = await response.json();

  return (
    <main>
      <h1>Hola, {user.fullName}</h1>
      {features.includes('stock') && <a href="/stock">Control de stock</a>}
    </main>
  );
}
```

---

## Protección de rutas

En `middleware.ts`:

```ts
import { NextResponse, type NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const hasSession = request.cookies.has('nuvora_refresh');

  if (!hasSession && request.nextUrl.pathname.startsWith('/dashboard')) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/dashboard/:path*']
};
```

El middleware no puede leer el JWT para autorizar roles sin verificarlo; la autorización real siempre la hace la API. Usar el perfil cacheado solo para mostrar/ocultar secciones.

---

## Tienda: resolver el comercio por dominio

`middleware.ts` de la tienda:

```ts
import { NextResponse, type NextRequest } from 'next/server';

const API = process.env.NUVORA_API_URL!;

export async function middleware(request: NextRequest) {
  const host = request.headers.get('host') ?? '';

  const response = await fetch(
    `${API}/public/resolve?host=${encodeURIComponent(host)}`,
    { next: { revalidate: 300 } }
  );

  if (!response.ok) {
    return NextResponse.rewrite(new URL('/tienda-no-disponible', request.url));
  }

  const store = await response.json();
  const headers = new Headers(request.headers);
  headers.set('x-nuvora-tenant', store.slug);

  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ['/((?!_next|favicon.ico|api).*)']
};
```

En el layout o página:

```tsx
import { headers } from 'next/headers';

export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  const slug = (await headers()).get('x-nuvora-tenant')
    ?? process.env.NUVORA_TENANT_SLUG!;

  const response = await fetch(
    `${process.env.NUVORA_API_URL}/public/stores/${slug}/config`,
    { next: { revalidate: 60 } }
  );
  const config = await response.json();

  return (
    <html lang="es">
      <body style={{ ['--primary' as string]: config.branding?.primaryColor ?? '#111' }}>
        {children}
      </body>
    </html>
  );
}
```

`config.features` indica qué mostrar:

```tsx
const hasStore = config.features.some((f: { code: string }) => f.code === 'tienda');
```

---

## Tienda: login de compradores (fase 3)

El comprador pertenece a **un comercio**. El login se hará contra el slug de la tienda:

```
POST /api/v1/store/:slug/auth/login
```

La tienda guarda sus cookies first-party igual que la web de NUVORA, pero con nombres propios si comparte dominio con otra app. Los puntos y pedidos serán siempre del par `(comercio, comprador)`.

> Los endpoints de compradores, pedidos, puntos y checkout se implementan en las fases 2 y 3. Ver [`FASES.md`](FASES.md).

---

## CORS

La API usa allowlist por `CORS_ORIGINS`. Solo es necesaria si el navegador llama a la API **directamente**. Con el patrón BFF, las llamadas salen del servidor de Next.js y CORS no interviene.

Si una tienda es estática y llama desde el cliente:

1. Agregar su dominio a `CORS_ORIGINS`.
2. Mantener `credentials: false` (los tokens van en `Authorization`).
3. Evitar guardar tokens en el navegador; usar un proxy mínimo para login/refresh.

---

## Checklist de integración

- [ ] Las cookies son `httpOnly`, `secure` en producción y `sameSite`.
- [ ] El refresh se rota y se guardan ambos tokens nuevos.
- [ ] Al recibir `401` se intenta refresh **una sola vez**.
- [ ] Los tokens nunca se envían al cliente en HTML/JSON.
- [ ] El middleware no expone el JWT ni lo usa como autorización definitiva.
- [ ] Las rutas de dashboard verifican `response.status` y redirigen al login.
- [ ] La tienda maneja `423 TENANT_INACTIVE`.
- [ ] La UI respeta `features` del contrato.
- [ ] Los formularios de mutación validan `Origin` o usan `sameSite=strict` si son sensibles.
