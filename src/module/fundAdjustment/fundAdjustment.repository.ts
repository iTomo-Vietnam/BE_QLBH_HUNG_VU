import { injectable } from "inversify";
import { FundAdjustment } from "@/database/models/FundAdjustment";
import { SelectQueryBuilder } from "typeorm";
import {
  BaseRepository,
  IFindPaginationOptions,
} from "@/shared/base/BaseRepository";
import { applyFundFilter } from "@/shared/utils/fundFilter.utils";
import { FundAdjustmentRelations, FundAdjustmentRelationsList, FundAdjustmentSelectFull, FundAdjustmentSelectList } from "./fundAdjustment.select";
@injectable()
export class FundAdjustmentRepository extends BaseRepository<FundAdjustment> {
  protected entityClass = FundAdjustment;
  protected selectedFields = FundAdjustmentSelectFull;
  protected selectedFieldsForList = FundAdjustmentSelectList;
  protected relations = FundAdjustmentRelations;
  protected relationsForList = FundAdjustmentRelationsList;

  protected async extendQueryBuilder(
    qb: SelectQueryBuilder<FundAdjustment>,
    options: IFindPaginationOptions<FundAdjustment>,
  ): Promise<void> {
    applyFundFilter(qb, options.moreQuery, ["fundId"]);
  }
}
