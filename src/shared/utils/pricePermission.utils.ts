import { Request, Response, NextFunction } from "express";
import type {
  Module,
  PermissionStructure,
} from "../middleware/permission.middleware";
import type { RequestContext } from "../types/interfaces";
import { ForbiddenError } from "../types/errors";

/** Có quyền với module bán hàng hoặc hoàn hàng ⇒ được xem / sửa giá bán. */
export const SALE_PRICE_MODULES: Module[] = ["sale", "saleReturn"];
/** Có quyền với module nhập hàng hoặc trả hàng nhập ⇒ được xem / sửa giá vốn. */
export const COST_PRICE_MODULES: Module[] = ["purchase", "purchaseReturn"];

const hasModule = (
  permissions: PermissionStructure | undefined,
  modules: Module[],
) => modules.some((module) => Boolean(permissions?.[module]?.length));

/**
 * Kiểm tra người dùng có quyền (bất kỳ) với một trong các module.
 * - Không có context (lệnh nội bộ, job) ⇒ cho phép.
 * - Admin ⇒ cho phép.
 * - Còn lại xét quyền của cửa hàng đang thao tác (auth middleware đã gán vào
 *   req.permissions; admin được gán đủ quyền).
 */
export const hasAnyModule = (
  req: RequestContext | undefined,
  modules: Module[],
): boolean => {
  if (!req) return true;
  if (req.userContext?.isAdmin) return true;
  return hasModule(req.permissions, modules);
};

export const getPricePermission = (req?: RequestContext) => ({
  canSalePrice: hasAnyModule(req, SALE_PRICE_MODULES),
  canCostPrice: hasAnyModule(req, COST_PRICE_MODULES),
});

/** Middleware: chặn API nếu không có quyền với một trong các module. */
export const anyModuleMiddleware =
  (modules: Module[], message = "Bạn không có quyền xem dữ liệu này") =>
  (req: Request, _res: Response, next: NextFunction): void => {
    const context: RequestContext = {
      permissions: req.permissions,
      storePermissions: req.storePermissions,
      userContext: req.userContext || undefined,
      storeContext: req.storeContext || undefined,
    };
    if (!hasAnyModule(context, modules))
      return next(new ForbiddenError(message));
    next();
  };
