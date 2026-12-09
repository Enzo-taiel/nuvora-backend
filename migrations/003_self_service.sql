-- NUVORA API · autoservicio (fase 2)
-- Un usuario puede registrarse antes de configurar su comercio y el alta
-- arranca con un contrato en período de prueba.

-- El owner (y cualquier usuario de comercio) puede existir con tenant_id NULL
-- hasta completar el onboarding. El superadmin sigue sin comercio.
ALTER TABLE users DROP CONSTRAINT users_role_tenant_chk;

ALTER TABLE users
  ADD CONSTRAINT users_role_tenant_chk CHECK (
    (role = 'superadmin' AND tenant_id IS NULL)
    OR (role <> 'superadmin')
  );

-- Fin del período de prueba. Solo aplica a contratos con status 'trial'.
ALTER TABLE contracts ADD COLUMN trial_ends_at TIMESTAMPTZ;

CREATE INDEX contracts_trial_ends_at_idx
  ON contracts (trial_ends_at)
  WHERE status = 'trial';
