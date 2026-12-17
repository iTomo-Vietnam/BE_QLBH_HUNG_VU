import { injectable } from "inversify";
import DatabaseConfig from "@/config/database";
import { ReportQuery, ReportSection, reportStores } from "./reports.validator";

@injectable()
export class DashboardReportRepository {
  async read(section: ReportSection, query: ReportQuery, allowed?: string[]) {
    const isSupplier = section === "supplier";
    const params = [query.startAt ?? new Date(0), query.endAt ?? new Date(),
      reportStores(query, allowed) ?? null, isSupplier ? "purchase" : "sale",
      isSupplier ? "purchase_return" : "sale_return"];
    const scoped = `WITH scoped AS (
      SELECT o.* FROM orders o WHERE o."deletedAt" IS NULL AND o.status = 'completed'
        AND o."orderAt" BETWEEN $1 AND $2
        AND ($3::uuid[] IS NULL OR o."storeId" = ANY($3::uuid[]))
        AND o.type IN ($4, $5)
    )`;
    if (section === "product") {
      const rows = await DatabaseConfig.query(`${scoped}, movements AS (
        SELECT l."productId", l."productSnapshot", l.quantity * l."conversionRateAtTime" AS quantity,
          CASE WHEN o.type = 'sale' AND o."vatMode" = 'line' THEN l."subTotal" - COALESCE(l."discountAmount", 0)
               ELSE COALESCE(l."subTotal" * o."netAmount" / NULLIF(o."grossAmount", 0), 0) END AS revenue
        FROM scoped o JOIN order_lines l ON l."orderId" = o.id WHERE l."deletedAt" IS NULL
        UNION ALL
        SELECT l."productId", l."productSnapshot", -l.quantity * l."conversionRateAtTime",
          -CASE WHEN o."vatMode" = 'line' THEN l."subTotal" - COALESCE(l."discountAmount", 0)
                ELSE COALESCE(l."subTotal" * o."returnNetAmount" / NULLIF(o."returnGrossAmount", 0), 0) END
        FROM scoped o JOIN order_lines l ON l."returnOrderId" = o.id WHERE o.type = $5 AND l."deletedAt" IS NULL
      ), totals AS (
        SELECT COALESCE(m."productId"::text, m."productSnapshot"->>'id', m."productSnapshot"->>'code') AS id,
          COALESCE(MAX(p.name), MAX(m."productSnapshot"->>'name'), 'Hàng hóa') AS name,
          MAX(u.name) AS unit, SUM(revenue)::float AS revenue, SUM(quantity)::float AS quantity
        FROM movements m LEFT JOIN products p ON p.id = m."productId"
        LEFT JOIN attributes u ON u.id = p."baseUnitId" GROUP BY 1
      ), ranked AS (
        SELECT *, ROW_NUMBER() OVER (ORDER BY revenue DESC, id) AS r,
          ROW_NUMBER() OVER (ORDER BY quantity DESC, id) AS q FROM totals
      ) SELECT * FROM ranked WHERE (r <= 10 AND revenue > 0) OR (q <= 10 AND quantity > 0)`, params);
      return {
        revenue: rows.filter((row: any) => row.r <= 10 && row.revenue > 0).sort((a: any,b: any) => a.r-b.r),
        quantity: rows.filter((row: any) => row.q <= 10 && row.quantity > 0).sort((a: any,b: any) => a.q-b.q),
      };
    }
    const net = `SUM(o."netAmount" - CASE WHEN o.type = $5 THEN o."returnNetAmount" ELSE 0 END)::float`;
    if (section === "sale") {
      const revenue = await DatabaseConfig.query(`${scoped}
        SELECT timezone($6,o."orderAt")::date::text AS name, ${net} AS revenue
        FROM scoped o GROUP BY 1 ORDER BY 1`, [...params, query.timezone]);
      return { revenue };
    }
    const revenue = await DatabaseConfig.query(`${scoped}
      SELECT COALESCE(o."partnerId"::text, o."partnerSnapshot"->>'id', 'anonymous') AS id,
        COALESCE(MAX(p.name), MAX(o."partnerSnapshot"->>'name'), $6::text) AS name,
        ${net} AS revenue
      FROM scoped o LEFT JOIN partners p ON p.id = o."partnerId"
      GROUP BY 1 HAVING ${net} > 0 ORDER BY revenue DESC, id LIMIT 10`, [...params, isSupplier ? "Nhà cung cấp khác" : "Khách lẻ"]);
    return { revenue };
  }
}
