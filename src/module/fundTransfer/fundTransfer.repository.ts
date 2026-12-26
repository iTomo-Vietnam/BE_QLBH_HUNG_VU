import { injectable } from "inversify";
import { FundTransfer } from "@/database/models/FundTransfer";
import { SelectQueryBuilder } from "typeorm";
import {
  BaseRepository,
  IFindPaginationOptions,
} from "@/shared/base/BaseRepository";
import { applyFundFilter } from "@/shared/utils/fundFilter.utils";
import { FundTransferRelations, FundTransferRelationsList, FundTransferSelectFull, FundTransferSelectList } from "./fundTransfer.select";
@injectable()
export class FundTransferRepository extends BaseRepository<FundTransfer> {
  protected entityClass = FundTransfer;
  protected selectedFields = FundTransferSelectFull;
  protected selectedFieldsForList = FundTransferSelectList;
  protected relations = FundTransferRelations;
  protected relationsForList = FundTransferRelationsList;

  protected async extendQueryBuilder(
    qb: SelectQueryBuilder<FundTransfer>,
    options: IFindPaginationOptions<FundTransfer>,
  ): Promise<void> {
    applyFundFilter(qb, options.moreQuery, ["fromFundId", "toFundId"]);
  }
}
