import { normalizeTimezone } from "@/module/analysis/analysis.util";
import { z } from "zod";
import { BaseQuerySchema } from "@/shared/base/BaseValidator";

export const reportSectionSchema = z.object({ section: z.enum(["sale", "product", "customer", "supplier"]) });
export type ReportSection = z.infer<typeof reportSectionSchema>["section"];
export const reportQuerySchema = BaseQuerySchema.extend({
  timezone: z.string().default("Asia/Ho_Chi_Minh").refine(value => {
    try { new Intl.DateTimeFormat("vi", { timeZone: value }); return true; }
    catch { return false; }
  }, "Múi giờ không hợp lệ").transform(normalizeTimezone),
  page: z.coerce.number().int().positive().default(1),
  size: z.coerce.number().int().min(1).max(1000).default(50),
});
export const fundDetailSchema = reportQuerySchema.extend({ fundId: z.uuid() });
export type ReportQuery = z.infer<typeof reportQuerySchema>;

export function reportStores(query: { storeId?: string; storeIds?: string[] }, allowed?: string[]) {
  const selected = query.storeIds?.length ? query.storeIds : query.storeId ? [query.storeId] : undefined;
  if (!selected) return allowed;
  return allowed ? selected.filter(id => allowed.includes(id)) : selected;
}
