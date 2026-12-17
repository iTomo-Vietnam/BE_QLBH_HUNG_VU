import { Router } from "express";
import { inject, injectable, ContainerModule } from "inversify";
import { permissionMiddleware } from "@/shared/middleware/permission.middleware";
import { zodValidate } from "@/shared/middleware/validation.middleware";
import { asyncHandler } from "@/shared/utils/controller.utils";
import { FundReportRepository } from "./fundReport.repository";
import { DashboardReportRepository } from "./dashboardReport.repository";
import { ReportQuery, ReportSection, reportSectionSchema, reportQuerySchema, fundDetailSchema } from "./reports.validator";

@injectable()
export class ReportsRouter {
  readonly router = Router();
  constructor(@inject(DashboardReportRepository) dashboard: DashboardReportRepository,
              @inject(FundReportRepository) fund: FundReportRepository) {
    this.router.get("/dashboard/:section", permissionMiddleware("reports", "read"),
      zodValidate(reportSectionSchema, "params"), zodValidate(reportQuerySchema, "query"),
      asyncHandler(async (req, res) => {
        const data = await dashboard.read(req.params.section as ReportSection, req.query as unknown as ReportQuery, req.availableStoreIds);
        res.json({ success: true, statusCode: 200, message: "OK", data });
      }));
    this.router.get("/fund/report", permissionMiddleware("fundReport", "read"), zodValidate(reportQuerySchema, "query"),
      asyncHandler(async (req, res) => res.json(await fund.read(req.query as unknown as ReportQuery, req.availableStoreIds))));
    this.router.get("/fund/transaction", permissionMiddleware("fundReport", "read"), zodValidate(fundDetailSchema, "query"),
      asyncHandler(async (req, res) => res.json(await fund.read(req.query as unknown as ReportQuery, req.availableStoreIds, req.query.fundId as string))));
  }
}

export const reportsModule = new ContainerModule(bind => {
  bind(DashboardReportRepository).toSelf();
  bind(FundReportRepository).toSelf();
  bind(ReportsRouter).toSelf();
});
