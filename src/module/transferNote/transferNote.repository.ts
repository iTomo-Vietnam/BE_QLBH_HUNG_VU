import { injectable } from "inversify";
import { SelectQueryBuilder } from "typeorm";
import {
  BaseRepository,
  IFindPaginationOptions,
} from "@/shared/base/BaseRepository";
import { applyFundFilter } from "@/shared/utils/fundFilter.utils";
import { TransferNote } from "@/database/models/TransferNote";
import {
  TransferNoteRelations,
  TransferNoteRelationsList,
  TransferNoteSelectFull,
  TransferNoteSelectList,
} from "./transferNote.select";

@injectable()
export class TransferNoteRepository extends BaseRepository<TransferNote> {
  protected entityClass = TransferNote;
  protected selectedFields = TransferNoteSelectFull;
  protected selectedFieldsForList = TransferNoteSelectList;
  protected relations = TransferNoteRelations;
  protected relationsForList = TransferNoteRelationsList;

  protected async extendQueryBuilder(
    qb: SelectQueryBuilder<TransferNote>,
    options: IFindPaginationOptions<TransferNote>,
  ): Promise<void> {
    applyFundFilter(qb, options.moreQuery, ["fundId"]);
  }
}
