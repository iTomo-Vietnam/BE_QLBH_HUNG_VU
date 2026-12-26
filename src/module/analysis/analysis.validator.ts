import { z } from "zod";

export const AnalysisQuerySchema = z.object({
  period: z.string().trim().optional(),
  storeId: z.uuid().optional(),
  storeIds: z.array(z.uuid()).optional(),
  sortBy: z.enum(["quantity", "revenue", "returns", "netRevenue", "grossProfit", "invoiceCount", "value"]).optional(),
  sortOrder: z.enum(["ASC", "DESC", "asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  size: z.coerce.number().int().min(1).max(100).optional(),
  timezone: z.string().trim().optional(),
});

export type AnalysisQueryDto = z.infer<typeof AnalysisQuerySchema>;
