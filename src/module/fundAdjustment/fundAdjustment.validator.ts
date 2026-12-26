import { z } from "zod";
import { FundType } from "@/database/models/Fund";
import { BaseCreateSchema, BaseQuerySchema, BaseUpdateSchema } from "@/shared/base/BaseValidator";
export const CreateFundAdjustmentSchema = BaseCreateSchema;
export const UpdateFundAdjustmentSchema = BaseUpdateSchema;
export const FundAdjustmentQuerySchema = BaseQuerySchema.extend({
  fundType: z.enum(FundType).optional(),
});
