import { z } from "zod";
import { FundType } from "@/database/models/Fund";
import { BaseQuerySchema } from "@/shared/base/BaseValidator";

export {
  BaseCreateSchema as CreateFundTransferSchema,
  BaseUpdateSchema as UpdateFundTransferSchema,
} from "@/shared/base/BaseValidator";
export const FundTransferQuerySchema = BaseQuerySchema.extend({
  fundType: z.enum(FundType).optional(),
});
