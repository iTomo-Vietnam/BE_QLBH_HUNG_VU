import { buildSearchPattern, searchCondition } from "@/shared/utils/search.utils";
import { injectable } from "inversify";
import DatabaseConfig from "@/config/database";
import { fundLedger } from "@/module/fundTransaction/fundLedger";
import { ReportQuery, reportStores } from "./reports.validator";

@injectable()
export class FundReportRepository {
  async read(query: ReportQuery, allowed?: string[], fundId?: string) {
    const cte = `WITH fund_scope AS (
      SELECT id, code, name FROM funds WHERE "deletedAt" IS NULL
        AND ($3::uuid[] IS NULL OR "storeId" = ANY($3::uuid[]) OR ("storeId" IS NULL AND cardinality($3::uuid[]) > 0))
        AND ($4::uuid IS NULL OR id = $4::uuid)
        AND ($5::text IS NULL OR ${searchCondition(["code", "name"], "$5::text")})
    ), ${fundLedger}, scoped_ledger AS (
      SELECT l.* FROM ledger l
      LEFT JOIN income_expenses ie ON ie.id = l."refId" AND l."refType" IN ('income', 'expense')
      WHERE $3::uuid[] IS NULL OR (
        l."refType" NOT IN ('income', 'expense') OR ie."storeId" = ANY($3::uuid[])
      )
    ), balances AS (
      SELECT f.id, f.code, f.name,
        COALESCE(SUM(delta) FILTER (WHERE l."occurredAt" < $2), 0)::float AS "openingAmount",
        COALESCE(SUM(delta) FILTER (WHERE l."occurredAt" >= $2 AND delta > 0), 0)::float AS "inAmount",
        -COALESCE(SUM(delta) FILTER (WHERE l."occurredAt" >= $2 AND delta < 0), 0)::float AS "outAmount",
        COALESCE(SUM(delta),0)::float AS "closingAmount"
      FROM fund_scope f LEFT JOIN scoped_ledger l ON l."fundId" = f.id GROUP BY f.id, f.code, f.name
    )`;
    const source = fundId ? `SELECT l.id, l."occurredAt", l."createdAt", l."refType", l."refCode",
      GREATEST(l.delta,0)::float AS "inAmount", GREATEST(-l.delta,0)::float AS "outAmount",
      (b."openingAmount" + SUM(delta) OVER (ORDER BY l."occurredAt", l."createdAt", l.id))::float AS "closingAmount"
      FROM scoped_ledger l JOIN balances b ON b.id = l."fundId" WHERE l."occurredAt" >= $2` : "SELECT * FROM balances";
    const sort = fundId ? '"occurredAt", "createdAt", id' : 'code, id';
    const [result] = await DatabaseConfig.query(`${cte}, all_rows AS (${source}), page_rows AS (
      SELECT * FROM all_rows ORDER BY ${sort} LIMIT $6 OFFSET $7
    ) SELECT COALESCE((SELECT json_agg(p ORDER BY ${sort}) FROM page_rows p), '[]'::json) AS data,
      (SELECT COUNT(*)::int FROM all_rows) AS total,
      COALESCE(SUM("openingAmount"),0)::float AS "openingAmount", COALESCE(SUM("inAmount"),0)::float AS "inAmount",
      COALESCE(SUM("outAmount"),0)::float AS "outAmount", COALESCE(SUM("closingAmount"),0)::float AS "closingAmount"
      FROM balances`, [query.endAt ?? new Date(), query.startAt ?? new Date(0), reportStores(query, allowed) ?? null,
        fundId ?? null, buildSearchPattern(query.keyword), query.size, (query.page-1)*query.size]);
    const {data, total, ...summary} = result;
    return { success: true, statusCode: 200, message: "OK", data, summary,
      pagination: { currentPage: query.page, size: query.size, totalRecords: total, totalPages: Math.ceil(total/query.size) } };
  }
}
