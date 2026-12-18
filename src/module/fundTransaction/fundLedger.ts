/** The caller supplies a fund_scope CTE (id) and $1 as the inclusive cutoff.
 * Historical source documents fill gaps left before fund transactions were recorded.
 * Match each transfer leg independently so a missing leg still contributes once.
 */
export const fundLedger = `
  posted AS (
    SELECT t.id, t."fundId", t."occurredAt", t."createdAt", t."refType"::text AS "refType",
      t."refId", t."refCode", CASE WHEN t.type = 'in' THEN t.amount ELSE -t.amount END AS delta
    FROM fund_transactions t JOIN fund_scope f ON f.id = t."fundId"
    WHERE t."deletedAt" IS NULL AND t."occurredAt" <= $1
  ), legacy AS (
    SELECT a.id, a."fundId", a."occurredAt", a."createdAt", 'adjustment' AS "refType",
      a.id AS "refId", a.code AS "refCode", a."deltaAmount" AS delta
    FROM fund_adjustments a JOIN fund_scope f ON f.id = a."fundId"
    WHERE a."deletedAt" IS NULL AND a."occurredAt" <= $1
    UNION ALL
    SELECT i.id, i."fundId", i."occurredAt", i."createdAt", LOWER(i.type::text), i.id, i.code,
      CASE WHEN i.type = 'INCOME' THEN i.amount ELSE -i.amount END
    FROM income_expenses i JOIN fund_scope f ON f.id = i."fundId"
    LEFT JOIN orders o ON o.id = i."orderId" AND o."deletedAt" IS NULL
    WHERE i."deletedAt" IS NULL AND i."occurredAt" <= $1 AND i.status = 'completed'
      AND (i."orderId" IS NULL OR o.status = 'completed')
    UNION ALL
    SELECT t.id, f.id, t."occurredAt", t."createdAt", 'transfer', t.id, t.code, leg.delta
    FROM fund_transfers t
    CROSS JOIN LATERAL (VALUES (t."fromFundId", -t.amount), (t."toFundId", t.amount)) leg(id,delta)
    JOIN fund_scope f ON f.id = leg.id WHERE t."deletedAt" IS NULL AND t."occurredAt" <= $1
  ), ledger AS (
    SELECT * FROM posted UNION ALL SELECT l.* FROM legacy l WHERE NOT EXISTS (
      SELECT 1 FROM posted p WHERE p."fundId" = l."fundId" AND p."refType" = l."refType" AND p."refId" = l."refId"
    )
  )`;
