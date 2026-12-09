import { pool } from '../../db/pool.js';
import { toNumber } from '../../lib/serialize.js';

export interface MetricsOverview {
  tenants: {
    total: number;
    active: number;
    suspended: number;
    cancelled: number;
    newThisMonth: number;
  };
  users: {
    total: number;
    superadmins: number;
    owners: number;
    admins: number;
    staff: number;
    active: number;
    invited: number;
  };
  contracts: {
    live: number;
    trial: number;
    pastDue: number;
    cancelled: number;
  };
  revenue: {
    mrr: number;
    setupPending: number;
    arpu: number;
  };
  featureAdoption: {
    code: string;
    name: string;
    contracts: number;
    monthlyRevenue: number;
  }[];
  growth: {
    month: string;
    tenants: number;
    mrr: number;
  }[];
}

export async function getMetricsOverview(): Promise<MetricsOverview> {
  const [tenants, users, contracts, featureAdoption, setupPending, growth] =
    await Promise.all([
      pool.query<{
        total: string;
        active: string;
        suspended: string;
        cancelled: string;
        new_this_month: string;
      }>(
        `SELECT
           count(*)::text AS total,
           count(*) FILTER (WHERE status = 'active')::text AS active,
           count(*) FILTER (WHERE status = 'suspended')::text AS suspended,
           count(*) FILTER (WHERE status = 'cancelled')::text AS cancelled,
           count(*) FILTER (
             WHERE created_at >= date_trunc('month', now())
           )::text AS new_this_month
         FROM tenants`
      ),
      pool.query<{
        total: string;
        superadmins: string;
        owners: string;
        admins: string;
        staff: string;
        active: string;
        invited: string;
      }>(
        `SELECT
           count(*)::text AS total,
           count(*) FILTER (WHERE role = 'superadmin')::text AS superadmins,
           count(*) FILTER (WHERE role = 'owner')::text AS owners,
           count(*) FILTER (WHERE role = 'admin')::text AS admins,
           count(*) FILTER (WHERE role = 'staff')::text AS staff,
           count(*) FILTER (WHERE status = 'active')::text AS active,
           count(*) FILTER (WHERE status = 'invited')::text AS invited
         FROM users`
      ),
      pool.query<{
        live: string;
        trial: string;
        past_due: string;
        cancelled: string;
      }>(
        `SELECT
           count(*) FILTER (WHERE status = 'active')::text AS live,
           count(*) FILTER (WHERE status = 'trial')::text AS trial,
           count(*) FILTER (WHERE status = 'past_due')::text AS past_due,
           count(*) FILTER (WHERE status = 'cancelled')::text AS cancelled
         FROM contracts`
      ),
      pool.query<{
        code: string;
        name: string;
        contracts: string;
        monthly_revenue: string;
      }>(
        `SELECT
           f.code,
           f.name,
           count(DISTINCT ci.contract_id)::text AS contracts,
           COALESCE(SUM(ROUND(ci.price_monthly * (100 - ci.discount_pct) / 100, 2)), 0)::text
             AS monthly_revenue
         FROM features f
         LEFT JOIN contract_items ci ON ci.feature_id = f.id AND ci.status = 'active'
         LEFT JOIN contracts c ON c.id = ci.contract_id
           AND c.status IN ('trial', 'active', 'past_due')
         WHERE f.is_active = true AND (ci.id IS NULL OR c.id IS NOT NULL)
         GROUP BY f.id, f.code, f.name, f.sort_order
         ORDER BY f.sort_order`
      ),
      pool.query<{ total: string }>(
        `SELECT COALESCE(SUM(setup_fee), 0)::text AS total
         FROM contracts
         WHERE setup_fee_waived = false
           AND setup_fee_paid_at IS NULL
           AND status IN ('trial', 'active', 'past_due')`
      ),
      pool.query<{ month: Date; tenants: string; mrr: string }>(
        `WITH months AS (
           SELECT generate_series(
             date_trunc('month', now()) - interval '11 months',
             date_trunc('month', now()),
             interval '1 month'
           ) AS month
         )
         SELECT
           m.month,
           (SELECT count(*)::text FROM tenants t
             WHERE date_trunc('month', t.created_at) = m.month) AS tenants,
           (
             SELECT COALESCE(SUM(ROUND(ci.price_monthly * (100 - ci.discount_pct) / 100, 2)), 0)::text
             FROM contract_items ci
             JOIN contracts c ON c.id = ci.contract_id
             WHERE ci.status = 'active'
               AND c.status IN ('trial', 'active', 'past_due')
               AND date_trunc('month', c.created_at) <= m.month
               AND (c.ended_at IS NULL OR c.ended_at >= m.month::date)
           ) AS mrr
         FROM months m
         ORDER BY m.month`
      )
    ]);

  const tenantRow = tenants.rows[0];
  const userRow = users.rows[0];
  const contractRow = contracts.rows[0];
  const liveContracts = Number(contractRow?.live ?? 0) + Number(contractRow?.trial ?? 0);

  const featureRows = featureAdoption.rows.map((row) => ({
    code: row.code,
    name: row.name,
    contracts: Number(row.contracts),
    monthlyRevenue: toNumber(row.monthly_revenue)
  }));

  const mrr = featureRows.reduce((total, row) => total + row.monthlyRevenue, 0);

  return {
    tenants: {
      total: Number(tenantRow?.total ?? 0),
      active: Number(tenantRow?.active ?? 0),
      suspended: Number(tenantRow?.suspended ?? 0),
      cancelled: Number(tenantRow?.cancelled ?? 0),
      newThisMonth: Number(tenantRow?.new_this_month ?? 0)
    },
    users: {
      total: Number(userRow?.total ?? 0),
      superadmins: Number(userRow?.superadmins ?? 0),
      owners: Number(userRow?.owners ?? 0),
      admins: Number(userRow?.admins ?? 0),
      staff: Number(userRow?.staff ?? 0),
      active: Number(userRow?.active ?? 0),
      invited: Number(userRow?.invited ?? 0)
    },
    contracts: {
      live: liveContracts,
      trial: Number(contractRow?.trial ?? 0),
      pastDue: Number(contractRow?.past_due ?? 0),
      cancelled: Number(contractRow?.cancelled ?? 0)
    },
    revenue: {
      mrr,
      setupPending: toNumber(setupPending.rows[0]?.total),
      arpu:
        liveContracts > 0
          ? Number((mrr / liveContracts).toFixed(2))
          : 0
    },
    featureAdoption: featureRows,
    growth: growth.rows.map((row) => ({
      month: new Date(row.month).toISOString().slice(0, 7),
      tenants: Number(row.tenants),
      mrr: toNumber(row.mrr)
    }))
  };
}
