import { Brackets, ObjectLiteral, SelectQueryBuilder } from "typeorm";

/**
 * Lọc theo quỹ (`fundIds`) và loại quỹ (`fundType`) cho chứng từ gắn trực tiếp với quỹ.
 * Chứng từ có nhiều cột quỹ (chuyển quỹ) khớp khi một trong các cột thỏa cả hai điều kiện.
 */
export const applyFundFilter = <T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  query: Record<string, any> | undefined,
  columns: string[],
): void => {
  const fundIds: string[] = query?.fundIds?.length
    ? query.fundIds
    : query?.fundId
      ? [query.fundId]
      : [];
  const fundType = query?.fundType;
  if (!fundIds.length && !fundType) return;

  qb.andWhere(
    new Brackets((where) => {
      columns.forEach((column) => {
        const conditions: string[] = [];
        if (fundIds.length)
          conditions.push(`${qb.alias}.${column} IN (:...filterFundIds)`);
        if (fundType)
          conditions.push(
            `EXISTS (SELECT 1 FROM funds fund_type WHERE fund_type.id = "${qb.alias}"."${column}" AND fund_type.type = :filterFundType)`,
          );
        where.orWhere(`(${conditions.join(" AND ")})`);
      });
    }),
  );
  if (fundIds.length) qb.setParameter("filterFundIds", fundIds);
  if (fundType) qb.setParameter("filterFundType", fundType);
};
