import { Router } from "express";
import { inject, injectable } from "inversify";
import { permissionMiddleware } from "@/shared/middleware/permission.middleware";
import { anyModuleMiddleware, COST_PRICE_MODULES } from "@/shared/utils/pricePermission.utils";

const costPriceOnly = anyModuleMiddleware(COST_PRICE_MODULES, "Bạn không có quyền xem lịch sử giá vốn");
import { ProductPriceHistoryController } from "./productPriceHistory.controller";
import { PRODUCT_PRICE_HISTORY_TYPES } from "./productPriceHistory.types";
@injectable()
export class ProductPriceHistoryRouter { private router = Router(); constructor(@inject(PRODUCT_PRICE_HISTORY_TYPES.Controller) controller: ProductPriceHistoryController) { this.router.get("/", permissionMiddleware("product", "read"), costPriceOnly, controller.getAllWithPagination); this.router.get("/:id", permissionMiddleware("product", "read"), costPriceOnly, controller.getById); } getRouter() { return this.router; } }
