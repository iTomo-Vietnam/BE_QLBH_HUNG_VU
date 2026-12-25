import { buildSearchPattern, searchCondition } from "@/shared/utils/search.utils";
import { inject, injectable } from "inversify";
import { reportStores } from "@/module/reports/reports.validator";
import { In, IsNull, LessThanOrEqual } from "typeorm";
import { TransactionService } from "@/shared/base/TransactionService";
import { ApiResponse } from "@/shared/types/interfaces";
import {
  InventoryTransaction,
  InventoryRefType,
} from "@/database/models/store/InventoryTransaction";
import { TransactionType } from "@/shared/constants/enum";
import {
  GetStockReportQueryDto,
  GetTransactionDetailsQueryDto,
} from "./inventory.validator";
import { INVENTORY_TYPES } from "./inventory.types";
import { PRODUCT_TYPES } from "../product/product.types";
import { ProductRepository } from "../product/product.repository";
import { InventoryRepository } from "./inventory.repository";

type InventoryTransactionDetail = Omit<InventoryTransaction, "isDeleted"> & {
  closingQuantity: number;
  closingAmount: number;
  costPrice: number;
  runningCostPrice: number;
};

@injectable()
export class InventoryService extends TransactionService {
  constructor(
    @inject(PRODUCT_TYPES.ProductRepository)
    private productRepository: ProductRepository,
    @inject(INVENTORY_TYPES.InventoryRepository)
    private transactionRepository: InventoryRepository,
  ) {
    super();
  }
  async getStockReport(params: GetStockReportQueryDto, accessibleStoreIds?: string[]): Promise<ApiResponse> {
    const manager = await this.getManager();
    const startAt = params.startAt ? new Date(params.startAt) : new Date(0);
    const endAt = params.endAt ? new Date(params.endAt) : new Date();
    const storeIds = reportStores(params, accessibleStoreIds);
    const metrics = ["openingQuantity", "openingAmount", "inQuantity", "inAmount", "outQuantity", "outAmount", "closingQuantity", "closingAmount"] as const;
    const field = [...metrics, "name", "code"].find(key => key === params.sortBy) ?? "name";
    const direction = params.sortOrder === "DESC" ? "DESC" : "ASC";
    const values: unknown[] = [startAt, endAt, storeIds ?? null, params.productIds ?? null, buildSearchPattern(params.keyword)];
    const conditions: string[] = [];
    for (const key of metrics) {
      for (const [suffix, operator] of [["Gte", ">="], ["Lte", "<="], ["Gt", ">"], ["Lt", "<"], ["Eq", "="]]) {
        const bound = params[key + suffix];
        if (bound != null && Number.isFinite(Number(bound))) {
          values.push(Number(bound));
          conditions.push(`"${key}" ${operator} $${values.length}`);
        }
      }
    }
    const page = params.page ?? 1;
    const size = params.size ?? 20;
    const totals = metrics.map(key => `COALESCE(SUM("${key}"),0)::float AS "${key}"`).join(",");
    const [result] = await manager.query(
      `WITH movements AS (
         SELECT t."productId", t."occurredAt", t.type,
           CASE WHEN t.type = 'in' THEN 1 ELSE -1 END AS sign,
           ABS(t.quantity) AS qty, ABS(t.amount) AS amt
         FROM inventory_transactions t WHERE t."deletedAt" IS NULL AND t."occurredAt" <= $2
           AND ($3::uuid[] IS NULL OR t."storeId" = ANY($3::uuid[]))
           AND ($4::uuid[] IS NULL OR t."productId" = ANY($4::uuid[]))
       ), stock AS (
         SELECT p.id, p.name, p.code, json_build_object('name', u.name) AS unit,
           COALESCE(SUM(sign * qty) FILTER (WHERE m."occurredAt" < $1),0)::float AS "openingQuantity",
           COALESCE(SUM(sign * amt) FILTER (WHERE m."occurredAt" < $1),0)::float AS "openingAmount",
           COALESCE(SUM(qty) FILTER (WHERE m."occurredAt" >= $1 AND sign = 1),0)::float AS "inQuantity",
           COALESCE(SUM(amt) FILTER (WHERE m."occurredAt" >= $1 AND sign = 1),0)::float AS "inAmount",
           COALESCE(SUM(qty) FILTER (WHERE m."occurredAt" >= $1 AND sign = -1),0)::float AS "outQuantity",
           COALESCE(SUM(amt) FILTER (WHERE m."occurredAt" >= $1 AND sign = -1),0)::float AS "outAmount",
           SUM(sign * qty)::float AS "closingQuantity", SUM(sign * amt)::float AS "closingAmount"
         FROM movements m JOIN products p ON p.id = m."productId" LEFT JOIN attributes u ON u.id = p."baseUnitId"
         WHERE p."deletedAt" IS NULL AND ($5::text IS NULL OR ${searchCondition(["p.code", "p.name"], "$5::text")}) GROUP BY p.id, u.name
       ), filtered AS (SELECT * FROM stock ${conditions.length ? "WHERE " + conditions.join(" AND ") : ""}),
       page_rows AS (SELECT * FROM filtered ORDER BY "${field}" ${direction}, id LIMIT $${values.length+1} OFFSET $${values.length+2})
       SELECT COALESCE((SELECT json_agg(r ORDER BY "${field}" ${direction}, id) FROM page_rows r), '[]'::json) AS data,
         COUNT(*)::int AS total, ${totals} FROM filtered`,
      [...values, size, (page-1)*size],
    );
    const {data, total, ...summary} = result;
    return { statusCode: 200, success: true, message: "OK", data, summary,
      pagination: { currentPage: page, size, totalRecords: total, totalPages: Math.ceil(total/size) } };
  }

  async getTransactionDetails(
    params: GetTransactionDetailsQueryDto,
    accessibleStoreIds?: string[],
  ): Promise<ApiResponse<InventoryTransactionDetail[]>> {
    const manager = await this.getManager();
    const page = Math.max(1, Number(params.page) || 1);
    const size = Math.max(1, Number(params.size) || 20);
    const startAt = params.startAt ? new Date(params.startAt) : new Date(0);
    const endAt = params.endAt ? new Date(params.endAt) : new Date();
    const filteredStoreIds = reportStores(params, accessibleStoreIds);
    const storeId = filteredStoreIds?.length === 1 ? filteredStoreIds[0] : undefined;
    const rows = await this.transactionRepository.getRepository(manager).find({
      where: {
        productId: params.productId,
        occurredAt: LessThanOrEqual(endAt),
        ...(filteredStoreIds ? { storeId: In(filteredStoreIds) } : {}),
        deletedAt: IsNull(),
      } as any,
      order: { occurredAt: "ASC", createdAt: "ASC", id: "ASC" } as any,
    });

    type Balance = { quantity: number; amount: number };
    const balances = new Map<string, Balance>();
    const getBalance = (storeId: string): Balance => {
      const current = balances.get(storeId);
      if (current) return current;
      const initial = { quantity: 0, amount: 0 };
      balances.set(storeId, initial);
      return initial;
    };
    const getTotalBalance = (): Balance =>
      [...balances.values()].reduce(
        (total, balance) => ({
          quantity: total.quantity + balance.quantity,
          amount: total.amount + balance.amount,
        }),
        { quantity: 0, amount: 0 },
      );
    const getCostPrice = (balance: Balance): number =>
      balance.quantity ? balance.amount / balance.quantity : 0;

    let openingBalance: Balance | undefined;
    let totalInQuantity = 0;
    let totalInAmount = 0;
    let totalOutQuantity = 0;
    let totalOutAmount = 0;
    const transactions: InventoryTransactionDetail[] = [];

    // Replay toàn bộ ledger trước khi lọc refType để số dư sau giao dịch
    // vẫn phản ánh đúng tất cả phát sinh trong kỳ.
    for (const tx of rows) {
      if (tx.occurredAt > endAt) continue;

      if (!openingBalance && tx.occurredAt >= startAt) {
        openingBalance = storeId
          ? { ...getBalance(storeId) }
          : getTotalBalance();
      }

      // Giữ cả giao dịch chuyển kho trong báo cáo tổng hệ thống để người dùng
      // theo dõi đầy đủ các mốc xuất/nhập; khi xem riêng chi nhánh vẫn lọc theo
      // storeId như bình thường.
      const balance = getBalance(tx.storeId);
      const quantity = Math.abs(Number(tx.quantity) || 0);
      const amount = Math.abs(Number(tx.amount) || 0);
      const isIncoming = tx.type === TransactionType.IN;
      balance.quantity += isIncoming ? quantity : -quantity;
      balance.amount += isIncoming ? amount : -amount;

      if (tx.occurredAt < startAt) continue;

      if (isIncoming) {
        totalInQuantity += quantity;
        totalInAmount += amount;
      } else {
        totalOutQuantity += quantity;
        totalOutAmount += amount;
      }

      const runningBalance = storeId ? balance : getTotalBalance();
      const runningCostPrice = getCostPrice(runningBalance);
      const detail: InventoryTransactionDetail = {
        ...tx,
        closingQuantity: runningBalance.quantity,
        closingAmount: runningBalance.amount,
        costPrice: runningCostPrice,
        runningCostPrice,
      };

      if (!params.refType || tx.refType === params.refType) {
        transactions.push(detail);
      }
    }

    if (!openingBalance) {
      openingBalance = storeId
        ? { ...getBalance(storeId) }
        : getTotalBalance();
    }

    const closingBalance = storeId
      ? getBalance(storeId)
      : getTotalBalance();
    const totalRecords = transactions.length;
    const totalPages = Math.ceil(totalRecords / size);
    const currentPage = totalPages ? Math.min(page, totalPages) : 1;
    const offset = (currentPage - 1) * size;

    return {
      statusCode: 200,
      success: true,
      message: "OK",
      data: transactions.slice(offset, offset + size),
      pagination: {
        currentPage,
        size,
        totalRecords,
        totalPages,
      },
      summary: {
        openingQuantity: openingBalance.quantity,
        openingAmount: openingBalance.amount,
        openingCostPrice: getCostPrice(openingBalance),
        totalInQuantity,
        totalInAmount,
        totalOutQuantity,
        totalOutAmount,
        closingQuantity: closingBalance.quantity,
        closingAmount: closingBalance.amount,
        closingCostPrice: getCostPrice(closingBalance),
      },
    };
  }
}
