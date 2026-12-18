import { inject, injectable } from "inversify";
import { DeepPartial, EntityManager } from "typeorm";
import { FundTransaction } from "@/database/models/FundTransaction";
import { fundLedger } from "./fundLedger";
import { Fund } from "@/database/models/Fund";
import DatabaseConfig from "@/config/database";
import { BaseService } from "@/shared/base/BaseService";
import logger from "@/shared/utils/logger";
import { FundTransactionRepository } from "./fundTransaction.repository";
import { FUND_TRANSACTION_TYPES } from "./fundTransaction.types";
@injectable()
export class FundTransactionService extends BaseService<FundTransaction> {
  protected repository: FundTransactionRepository;

  constructor(
    @inject(FUND_TRANSACTION_TYPES.Repository)
    repository: FundTransactionRepository,
  ) {
    super();
    this.repository = repository;
  }

  /**
   * Gắn số dư hiện tại vào danh sách quỹ.
   *
   * fund_transactions là sổ giao dịch chuẩn hóa. Trong giai đoạn chuyển đổi,
   * một số dữ liệu cũ có thể chưa có bản ghi ở bảng này, nên các bản ghi nguồn
   * tương ứng cũng được đọc bổ sung. Bản ghi nào đã có transaction tham chiếu
   * sẽ không bị cộng lại.
   */
  async enrichFundsWithBalance(
    funds: Fund[],
    offsetAt = new Date(),
    manager?: EntityManager,
  ): Promise<Fund[]> {
    if (!funds.length) return funds;

    try {
      const mainManager = manager || DatabaseConfig.manager;
      const fundIds = funds.map((fund) => fund.id);
      const rows: { id: string; balance: number }[] = await mainManager.query(
        `WITH fund_scope AS (SELECT unnest($2::uuid[]) AS id), ${fundLedger}
         SELECT "fundId" AS id, SUM(delta)::float AS balance FROM ledger GROUP BY "fundId"`,
        [offsetAt, fundIds],
      );
      const balances = new Map(rows.map(row => [row.id, row.balance]));
      funds.forEach((fund) => {
        fund.currentBalance = balances.get(fund.id) || 0;
      });

      return funds;
    } catch (error) {
      logger.error("FundTransactionService::enrichFundsWithBalance -> ", error);
      funds.forEach((fund) => {
        fund.currentBalance = fund.currentBalance || 0;
      });
      return funds;
    }
  }

  async validateBeforeCreate(_data?: DeepPartial<FundTransaction>): Promise<void> {
    throw new Error("fundTransaction.generated_only");
  }

  async validateBeforeUpdate(): Promise<void> {
    throw new Error("fundTransaction.immutable");
  }

  async validateBeforeDelete(): Promise<void> {
    throw new Error("fundTransaction.immutable");
  }
}
