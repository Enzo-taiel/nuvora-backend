-- NUVORA API · esquema inicial (fase 1)
-- PostgreSQL 18+
-- Todas las tablas de negocio usan UUID y timestamps con zona horaria.

CREATE TYPE tenant_status AS ENUM ('active', 'suspended', 'cancelled');
CREATE TYPE user_role AS ENUM ('superadmin', 'owner', 'admin', 'staff');
CREATE TYPE user_status AS ENUM ('invited', 'active', 'disabled');
CREATE TYPE contract_status AS ENUM ('draft', 'trial', 'active', 'past_due', 'suspended', 'cancelled');
CREATE TYPE contract_item_status AS ENUM ('active', 'cancelled');
CREATE TYPE domain_status AS ENUM ('active', 'disabled');
CREATE TYPE billing_cycle AS ENUM ('monthly', 'yearly');
CREATE TYPE user_token_type AS ENUM ('invite', 'password_reset');

CREATE TABLE tenants (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  tax_id      TEXT UNIQUE,
  email       TEXT,
  phone       TEXT,
  whatsapp    TEXT,
  status      tenant_status NOT NULL DEFAULT 'active',
  currency    CHAR(3) NOT NULL DEFAULT 'ARS',
  timezone    TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires',
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT tenants_slug_format_chk
    CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CONSTRAINT tenants_currency_format_chk
    CHECK (currency ~ '^[A-Z]{3}$')
);

COMMENT ON TABLE tenants IS 'Comercios clientes de NUVORA.';

CREATE TABLE users (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID REFERENCES tenants(id) ON DELETE RESTRICT,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name     TEXT NOT NULL,
  role          user_role NOT NULL,
  status        user_status NOT NULL DEFAULT 'invited',
  last_login_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_role_tenant_chk CHECK (
    (role = 'superadmin' AND tenant_id IS NULL)
    OR (role <> 'superadmin' AND tenant_id IS NOT NULL)
  ),
  CONSTRAINT users_email_lower_chk CHECK (email = lower(email))
);

COMMENT ON TABLE users IS 'Usuarios de plataforma (superadmin) y de comercios (owner/admin/staff).';

CREATE TABLE features (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  description   TEXT,
  price_monthly NUMERIC(12, 2) NOT NULL CHECK (price_monthly >= 0),
  is_active     BOOLEAN NOT NULL DEFAULT true,
  sort_order    INTEGER NOT NULL DEFAULT 0,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT features_code_lower_chk CHECK (code = lower(code))
);

COMMENT ON TABLE features IS 'Funcionalidades que NUVORA vende: tienda, ventas y stock.';

CREATE SEQUENCE contract_number_seq START WITH 1 INCREMENT BY 1;

CREATE TABLE contracts (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  contract_number  TEXT NOT NULL UNIQUE
                   DEFAULT ('NUV-' || lpad(nextval('contract_number_seq')::text, 6, '0')),
  status           contract_status NOT NULL DEFAULT 'draft',
  started_at       DATE,
  ended_at         DATE,
  setup_fee        NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (setup_fee >= 0),
  setup_fee_waived BOOLEAN NOT NULL DEFAULT false,
  setup_fee_paid_at TIMESTAMPTZ,
  billing_cycle    billing_cycle NOT NULL DEFAULT 'monthly',
  notes            TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE contracts IS 'Contrato de un comercio. Solo puede haber uno activo por comercio.';

CREATE TABLE contract_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id   UUID NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  feature_id    UUID NOT NULL REFERENCES features(id) ON DELETE RESTRICT,
  price_monthly NUMERIC(12, 2) NOT NULL CHECK (price_monthly >= 0),
  discount_pct  NUMERIC(5, 2) NOT NULL DEFAULT 0
                CHECK (discount_pct >= 0 AND discount_pct <= 100),
  status        contract_item_status NOT NULL DEFAULT 'active',
  started_at    DATE,
  ended_at      DATE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE contract_items IS 'Funcionalidades contratadas con precio y descuento congelados.';

CREATE TABLE tenant_domains (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  hostname    TEXT NOT NULL UNIQUE,
  is_primary  BOOLEAN NOT NULL DEFAULT false,
  status      domain_status NOT NULL DEFAULT 'active',
  notes       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT tenant_domains_hostname_format_chk CHECK (
    hostname = lower(hostname)
    AND length(hostname) <= 253
    AND hostname ~ '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$'
  )
);

COMMENT ON TABLE tenant_domains IS 'Dominios asignados manualmente por NUVORA a cada comercio.';

CREATE TABLE storefront_settings (
  tenant_id       UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  logo_url        TEXT,
  primary_color   TEXT,
  secondary_color TEXT,
  hero_title      TEXT,
  hero_subtitle   TEXT,
  contact_email   TEXT,
  contact_phone   TEXT,
  instagram_url   TEXT,
  whatsapp        TEXT,
  policies        TEXT,
  theme           JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT storefront_settings_theme_object_chk
    CHECK (jsonb_typeof(theme) = 'object')
);

COMMENT ON TABLE storefront_settings IS 'Branding y datos públicos que consumen las tiendas.';

CREATE TABLE user_refresh_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  user_agent TEXT,
  ip         INET,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE user_refresh_tokens IS 'Refresh tokens opacos, hasheados y revocables.';

CREATE TABLE user_tokens (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       user_token_type NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE user_tokens IS 'Tokens de invitación y recuperación de contraseña.';

CREATE TABLE audit_logs (
  id            BIGSERIAL PRIMARY KEY,
  actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  tenant_id     UUID REFERENCES tenants(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  entity        TEXT NOT NULL,
  entity_id     TEXT,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip            INET,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE audit_logs IS 'Registro append-only de mutaciones administrativas.';

-- Índices
CREATE INDEX tenants_status_idx ON tenants (status);
CREATE INDEX tenants_created_at_idx ON tenants (created_at DESC);

CREATE UNIQUE INDEX users_email_lower_uidx ON users (lower(email));
CREATE INDEX users_tenant_idx ON users (tenant_id);
CREATE INDEX users_role_idx ON users (role);

CREATE INDEX features_active_sort_idx ON features (is_active, sort_order);

CREATE INDEX contracts_tenant_idx ON contracts (tenant_id, created_at DESC);
CREATE INDEX contracts_status_idx ON contracts (status);
CREATE UNIQUE INDEX contracts_one_active_per_tenant_uidx
  ON contracts (tenant_id)
  WHERE status IN ('trial', 'active', 'past_due');

CREATE INDEX contract_items_contract_idx ON contract_items (contract_id);
CREATE INDEX contract_items_feature_idx ON contract_items (feature_id);
CREATE UNIQUE INDEX contract_items_active_feature_uidx
  ON contract_items (contract_id, feature_id)
  WHERE status = 'active';

CREATE INDEX tenant_domains_tenant_idx ON tenant_domains (tenant_id);
CREATE UNIQUE INDEX tenant_domains_one_primary_uidx
  ON tenant_domains (tenant_id)
  WHERE is_primary;

CREATE INDEX user_refresh_tokens_user_idx ON user_refresh_tokens (user_id);
CREATE INDEX user_refresh_tokens_expires_idx ON user_refresh_tokens (expires_at);

CREATE INDEX user_tokens_user_type_idx ON user_tokens (user_id, type);
CREATE INDEX user_tokens_expires_idx ON user_tokens (expires_at);

CREATE INDEX audit_logs_tenant_created_idx ON audit_logs (tenant_id, created_at DESC);
CREATE INDEX audit_logs_actor_created_idx ON audit_logs (actor_user_id, created_at DESC);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity, entity_id);

-- updated_at automático
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER tenants_set_updated_at
  BEFORE UPDATE ON tenants
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER features_set_updated_at
  BEFORE UPDATE ON features
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER contracts_set_updated_at
  BEFORE UPDATE ON contracts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER contract_items_set_updated_at
  BEFORE UPDATE ON contract_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER tenant_domains_set_updated_at
  BEFORE UPDATE ON tenant_domains
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TRIGGER storefront_settings_set_updated_at
  BEFORE UPDATE ON storefront_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
