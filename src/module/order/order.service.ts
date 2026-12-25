import { PaymentPartyType } from "@/database/models/store/IncomeExpense";
import { inject, injectable } from "inversify";
import { DeepPartial, EntityManager, In, IsNull, LessThan } from "typeorm";
import { withTransaction } from "@/shared/base/TransactionManager";
import { BaseService } from "@/shared/base/BaseService";
import { ActionValue, RequestContext } from "@/shared/types/interfaces";
import type { Module, Permission } from "@/shared/middleware/permission.middleware";
import type { UserSnapshot } from "@/shared/base/BaseEntity";
import { generateCode } from "@/shared/utils/code.utils";
import {
  IncomeExpense,
  IncomeExpenseStatus,
  IncomeExpenseType,
  ATTRIBUTE_NAMES,
  AttributeType,
  Order,
  OrderLine,
  OrderStatus,
  OrderType,
  FundType,
  PartnerType,
  Product,
  User,
} from "@/database/models";
import { PendingOrderStatuses } from "@/database/models/store/Order";
import { ProductPriceHistory } from "@/database/models/store/ProductPriceHistory";
import { StoreProductLocation } from "@/database/models/store/StoreProductLocation";
import { StoreProduct } from "@/database/models/store/StoreProduct";
import { OrderRepository } from "./order.repository";
import { ORDER_TYPES } from "./order.types";
import { OrderLineRepository } from "./orderLine.repository";
import { INVENTORY_TYPES } from "@/module/inventory/inventory.types";
import { InventoryRecalculateService } from "@/module/inventory/inventoryRecalculate.service";
import { PARTNER_TYPES } from "../partner/partner.types";
import { PartnerRepository } from "../partner/partner.repository";
import { PRODUCT_TYPES } from "../product/product.types";
import { ProductRepository } from "../product/product.repository";
import { ATTRIBUTE_TYPES } from "../attribute/attribute.types";
import { AttributeRepository } from "../attribute/attribute.repository";
import { RateType } from "@/shared/constants/enum";
import { DEBT_TYPES } from "@/module/debt/debt.types";
import { DebtRecalculateService } from "@/module/debt/debt.recalculate.service";
import { FUND_TYPES } from "@/module/fund/fund.types";
import { FundRepository } from "@/module/fund/fund.repository";
import type { OrderHistoryQueryDto } from "./order.validator";
import { BadRequestError, ForbiddenError } from "@/shared/types/errors";
import { NOTIFICATION_TYPES } from "@/module/notification/notification.types";
import { NotificationService } from "@/module/notification/notification.service";
import { ActionType, NotificationType } from "@/database/models/Notification";
import { TRANSFER_NOTE_TYPES } from "@/module/transferNote/transferNote.types";
import { TransferNoteService } from "@/module/transferNote/transferNote.service";
import { PRODUCT_PRICE_HISTORY_TYPES } from "@/module/productPriceHistory/productPriceHistory.types";
import { ProductPriceHistoryRepository } from "@/module/productPriceHistory/productPriceHistory.repository";

import { calculateLineVat } from "./lineVat";

const calculateRateAmount = (
  baseAmount: number,
  type: RateType | undefined,
  value: number | null | undefined,
): number => {
  const normalizedValue = Math.max(0, Number(value) || 0);
  if (type === RateType.PERCENT) return (baseAmount * normalizedValue) / 100;
  return normalizedValue;
};

const getIncomeExpenseStatus = (
  orderStatus?: OrderStatus,
): IncomeExpenseStatus => {
  if (orderStatus === OrderStatus.COMPLETED)
    return IncomeExpenseStatus.COMPLETED;
  if (orderStatus === OrderStatus.CANCELED) return IncomeExpenseStatus.CANCELED;
  return IncomeExpenseStatus.DRAFT;
};

@injectable()
export class OrderService extends BaseService<Order> {
  protected repository: OrderRepository;
  protected uniqueFields: (keyof Order)[] = ["code"];
  protected searchableFields = [
    "code",
    "partnerSnapshot.name",
    "partnerSnapshot.code",
    "partnerSnapshot.phone",
  ];
  protected summaryFields?: string[] | undefined = [
    "grossAmount",
    "discountAmount",
    "netAmount",
    "taxAmount",
    "totalAmount",
    "totalCost",
    "returnGrossAmount",
    "returnDiscountAmount",
    "returnNetAmount",
    "returnTaxAmount",
    "returnTotalAmount",
    "returnTotalCost",
    "settlementAmount",

    "paidAmount",
    "customerPaidAmount",
    "refundedAmount",
    "amountToRefund",
    "amountToCollect",
    "actualShippingFee",
  ];
  protected timeField: keyof Order = "orderAt";

  constructor(
    @inject(ORDER_TYPES.OrderRepository) repository: OrderRepository,
    @inject(PARTNER_TYPES.PartnerRepository)
    private partnerRepository: PartnerRepository,
    @inject(PRODUCT_TYPES.ProductRepository)
    private productRepository: ProductRepository,
    @inject(ATTRIBUTE_TYPES.AttributeRepository)
    private attributeRepository: AttributeRepository,
    @inject(ORDER_TYPES.OrderLineRepository)
    private orderLineRepository: OrderLineRepository,
    @inject(INVENTORY_TYPES.InventoryRecalculateService)
    private inventory: InventoryRecalculateService,
    @inject(DEBT_TYPES.DebtRecalculateService)
    private debtService: DebtRecalculateService,
    @inject(FUND_TYPES.Repository)
    private fundRepository: FundRepository,
    @inject(NOTIFICATION_TYPES.NotificationService)
    private notificationService: NotificationService,
    @inject(TRANSFER_NOTE_TYPES.Service)
    private transferNoteService: TransferNoteService,
    @inject(PRODUCT_PRICE_HISTORY_TYPES.Repository)
    private priceHistoryRepository: ProductPriceHistoryRepository,
  ) {
    super();
    this.repository = repository;
  }

  async getAllTypesHistory(query: OrderHistoryQueryDto) {
    const {
      shipperId,
      type: _type,
      ...options
    } = query as OrderHistoryQueryDto & {
      type?: unknown;
    };

    return this.findAllWithPagination({
      ...options,
      shipperIds: [shipperId],
    } as any);
  }

  protected async attachActions(
    entity: Order,
    req?: RequestContext,
  ): Promise<void> {
    const actions = this.getDefaultAction();
    actions.update = await this.canUpdate(entity, req);
    actions.delete = await this.canDelete(entity, req);
    actions.cancel = await this.canCancel(entity, req);
    actions.complete = await this.canComplete(entity, req);
    if (entity.type === OrderType.SALE) actions.pack = this.canPack(entity, req);

    entity._actions = actions;
  }

  /** Đơn chờ soạn: gắn vị trí kho/kệ tại cửa hàng cho từng dòng hàng. */
  protected async attachMoreDataToEntity(entity: Order): Promise<void> {
    if (entity.status !== OrderStatus.PENDING_PACKING || !entity.lines?.length)
      return;
    const productIds = entity.lines
      .map((line) => line.productId)
      .filter((id): id is string => Boolean(id));
    if (!productIds.length) return;
    const rows = await this.repository
      .getRepository()
      .manager.getRepository(StoreProductLocation)
      .find({
        select: {
          id: true,
          storeProduct: { id: true, productId: true },
          location: { id: true, name: true },
        },
        where: {
          storeProduct: { storeId: entity.storeId, productId: In(productIds) },
        },
        relations: { storeProduct: true, location: true },
      });
    for (const line of entity.lines) {
      line.locationNames = rows
        .filter((row) => row.storeProduct.productId === line.productId)
        .map((row) => row.location?.name)
        .filter((name): name is string => Boolean(name));
    }
  }

  private async canUpdate(
    entity: Order,
    req?: RequestContext,
  ): Promise<ActionValue> {
    const storeId = req?.storeContext?.storeId;
    if (!storeId || entity.storeId !== storeId)
      return {
        can: false,
        reason: "Không thể chỉnh sửa phiếu của cửa hàng khác",
      };
    if (entity.status === OrderStatus.CANCELED)
      return { can: false, reason: "Không thể chỉnh sửa phiếu đã hủy" };
    return { can: true };
  }

  private async canDelete(
    entity: Order,
    req?: RequestContext,
  ): Promise<ActionValue> {
    const storeId = req?.storeContext?.storeId;
    if (!storeId || entity.storeId !== storeId)
      return {
        can: false,
        reason: "Không thể xóa phiếu của cửa hàng khác",
      };
    if (!PendingOrderStatuses.includes(entity.status))
      return { can: false, reason: "Chỉ có thể xóa phiếu chưa hoàn thành" };
    return { can: true };
  }

  private async canCancel(
    entity: Order,
    req?: RequestContext,
  ): Promise<ActionValue> {
    const storeId = req?.storeContext?.storeId;
    if (!storeId || entity.storeId !== storeId)
      return {
        can: false,
        reason: "Không thể hủy phiếu của cửa hàng khác",
      };
    if (entity.status === OrderStatus.CANCELED)
      return { can: false, reason: "Phiếu đã được hủy" };
    return { can: true };
  }

  private async canComplete(
    entity: Order,
    req?: RequestContext,
  ): Promise<ActionValue> {
    const storeId = req?.storeContext?.storeId;
    if (!storeId || entity.storeId !== storeId)
      return {
        can: false,
        reason: "Không thể hoàn tất phiếu của cửa hàng khác",
      };
    if (entity.status === OrderStatus.COMPLETED)
      return { can: false, reason: "Phiếu đã được hoàn tất" };
    if (entity.status === OrderStatus.PENDING_PACKING)
      return { can: false, reason: "Đơn hàng chưa được soạn" };

    if (entity.status === OrderStatus.CANCELED) {
      return { can: false, reason: "Không thể hoàn tất phiếu đã hủy" };
    }

    return { can: true };
  }

  private canPack(entity: Order, req?: RequestContext): ActionValue {
    const storeId = req?.storeContext?.storeId;
    if (!storeId || entity.storeId !== storeId)
      return { can: false, reason: "Không thể soạn đơn của cửa hàng khác" };
    if (
      entity.type !== OrderType.SALE ||
      entity.status !== OrderStatus.PENDING_PACKING
    )
      return { can: false, reason: "Đơn hàng không ở trạng thái chờ soạn" };
    return { can: true };
  }

  /** Quyền trên module bán hàng tại cửa hàng đang thao tác. */
  private hasSalePermission(
    req: RequestContext | undefined,
    permission: Permission,
  ): boolean {
    if (!req || req.userContext?.isAdmin) return true;
    return Boolean(req.permissions?.sale?.includes(permission));
  }

  /** Các tài khoản đang hoạt động có quyền soạn hàng tại cửa hàng đang thao tác. */
  async getPackers(req?: RequestContext): Promise<UserSnapshot[]> {
    const storeId = req?.storeContext?.storeId;
    if (!storeId) throw new BadRequestError("Vui lòng chọn cửa hàng");
    const ids = await this.notificationService.findUsersWithPermission(
      storeId,
      "sale",
      "pack",
    );
    const userId = req?.userContext?.userId;
    if (userId && !ids.includes(userId) && this.hasSalePermission(req, "pack"))
      ids.push(userId);
    if (!ids.length) return [];

    return this.repository
      .getRepository()
      .manager.getRepository(User)
      .find({
        select: {
          id: true,
          code: true,
          name: true,
          username: true,
          email: true,
          phone: true,
          isActive: true,
        },
        where: { id: In(ids), isActive: true, deletedAt: IsNull() } as any,
        order: { name: "ASC" },
      });
  }

  private isPurchaseOrderType(type?: OrderType): boolean {
    return type === OrderType.PURCHASE || type === OrderType.PURCHASE_RETURN;
  }

  private isReturnOrderType(type?: OrderType): boolean {
    return type === OrderType.PURCHASE_RETURN || type === OrderType.SALE_RETURN;
  }

  private async validateSaleReturn(
    data: DeepPartial<Order>,
    manager: EntityManager,
    currentId?: string,
  ): Promise<void> {
    if (data.type !== OrderType.SALE_RETURN || !data.refOrderId) return;

    const source = await this.repository.getRepository(manager).findOne({
      where: { id: data.refOrderId, deletedAt: null } as any,
      relations: { lines: true, returnLines: true },
    });
    if (!source || source.type !== OrderType.SALE) {
      throw new Error("order.return.source_invalid");
    }

    data.vatMode = source.vatMode || "order";
    const existingReturns = await this.repository.getRepository(manager).find({
      where: {
        refOrderId: data.refOrderId,
        type: OrderType.SALE_RETURN,
        deletedAt: null,
      } as any,
      relations: { returnLines: true },
    });
    if (existingReturns.some((item) => item.id !== currentId)) {
      throw new Error("order.return.already_exists");
    }

    const returnedByLine = new Map<string, number>();
    for (const returnLine of source.returnLines || []) {
      if (!returnLine.refOrderLineId || returnLine.returnOrderId === currentId)
        continue;
      returnedByLine.set(
        returnLine.refOrderLineId,
        (returnedByLine.get(returnLine.refOrderLineId) || 0) +
          Number(returnLine.quantity || 0),
      );
    }

    for (const line of (data.returnLines || []) as DeepPartial<OrderLine>[]) {
      if (!line.refOrderLineId) {
        throw new Error("order.return.line_source_required");
      }
      const sourceLine = (source.lines || []).find(
        (item) => item.id === line.refOrderLineId,
      );
      if (!sourceLine || sourceLine.productId !== line.productId) {
        throw new Error("order.return.line_not_in_source");
      }
      if (data.vatMode === "line") line.taxRate = sourceLine.taxRate;
      const available = Math.max(
        0,
        Number(sourceLine.quantity || 0) -
          (returnedByLine.get(sourceLine.id) || 0),
      );
      if (Number(line.quantity || 0) > available) {
        throw new Error("order.return.quantity_exceeded");
      }
    }
  }

  private async validateShippingInfo(
    data: DeepPartial<Order>,
    manager: EntityManager,
  ): Promise<number> {
    const shippingFee = Number(data.shippingFee || 0);
    if (!Number.isFinite(shippingFee) || shippingFee < 0) {
      throw new Error("order.shipping_fee.invalid");
    }

    data.shippingFee = shippingFee > 0 ? shippingFee : null;
    data.isFreeShipping = data.isFreeShipping ?? true;

    const isPurchase = this.isPurchaseOrderType(data.type);
    if (
      isPurchase &&
      data.isFreeShipping &&
      shippingFee > 0 &&
      !data.shipperId
    ) {
      throw new Error("order.shipping.shipper_required");
    }
    if (isPurchase && !data.isFreeShipping && data.shipperId) {
      throw new Error("order.shipping.shipper_not_allowed");
    }

    if (!data.shipperId) {
      data.shipperSnapshot = null;
      return shippingFee;
    }

    const shipper = await this.partnerRepository
      .getRepository(manager)
      .findOne({
        where: { id: data.shipperId, deletedAt: null } as any,
      });
    if (!shipper) throw new Error("order.shipping.shipper_not_found");
    if (shipper.type !== PartnerType.SHIPPER) {
      throw new Error("order.shipping.shipper_invalid");
    }
    if (!data.shipperSnapshot || data.shipperSnapshot.id !== data.shipperId) {
      data.shipperSnapshot = await this.partnerRepository.getSnapshot(
        data.shipperId,
        manager,
      );
    }
    return shippingFee;
  }

  private async prepareIncomeExpenses(
    data: DeepPartial<Order>,
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    if (data.incomeExpenses === undefined) return;
    const sourceIncomeExpenses = data.incomeExpenses;
    const storeId = req?.storeContext?.storeId || data.storeId;

    const isIncome =
      data.type === OrderType.SALE ||
      data.type === OrderType.PURCHASE_RETURN ||
      (data.type === OrderType.SALE_RETURN &&
        Number(data.totalAmount || 0) > Number(data.returnTotalAmount || 0));
    const prepared: DeepPartial<IncomeExpense>[] = [];
    // Khách trả tiền cho cửa hàng: được đưa thừa, phần dư xử lý theo surplusMode.
    const isCustomerPayment =
      isIncome && data.type !== OrderType.PURCHASE_RETURN;
    const surplusToDebt =
      isCustomerPayment && (data as any).surplusMode === "debt";
    if (surplusToDebt && !data.partnerId)
      throw new BadRequestError(
        "Vui lòng chọn khách hàng để tính tiền thừa vào công nợ",
      );
    const orderAmount =
      data.type === OrderType.SALE_RETURN
        ? Math.abs(Number(data.settlementAmount || 0))
        : Math.max(0, Number(data.totalAmount || 0));

    const defaultCategory =
      data.type === OrderType.SALE_RETURN && isIncome
        ? {
            name: ATTRIBUTE_NAMES.INCOME_CUSTOMER,
            type: AttributeType.INCOME_CATEGORY,
          }
        : this.getDefaultIncomeExpenseCategory(data.type);
    const defaultCategoryId = defaultCategory
      ? await this.attributeRepository.findOrCreateAttribute(
          { ...defaultCategory, isDefault: true },
          req,
          manager,
        )
      : null;

    const type = isIncome
      ? IncomeExpenseType.INCOME
      : IncomeExpenseType.EXPENSE;

    const payments = [];
    for (const item of data.incomeExpenses || []) {
      const amount = Math.max(0, Number(item.amount || 0));
      if (amount <= 0) continue;
      if (!item.fundId) throw new Error("order.payment.fund_required");

      const fundSnapshot = await this.fundRepository.getSnapshot(
        item.fundId,
        manager,
      );
      if (!fundSnapshot) throw new Error("fund.not_found");
      payments.push({ item, fundSnapshot, amount });
    }
    const hasBankPayment = payments.some(
      ({ fundSnapshot }) => fundSnapshot.type === FundType.BANK,
    );
    const paidAmount = payments.reduce((sum, { amount }) => sum + amount, 0);
    // Tiền chuyển khoản đã vào quỹ nên không thể coi như trả lại ngay tại quầy.
    // Dư dưới 1 đồng là do làm tròn, phiếu thu tự cắt về đúng tiền đơn ở dưới.
    if (
      isCustomerPayment &&
      !surplusToDebt &&
      hasBankPayment &&
      paidAmount - orderAmount >= 1
    )
      throw new BadRequestError(
        "Thanh toán có chuyển khoản không được vượt quá số tiền của đơn. Hãy ghi nợ phần dư hoặc thêm món vào đơn",
      );
    if (isCustomerPayment && !surplusToDebt) {
      // Trả lại tiền thừa: phiếu thu chỉ nhận phần đủ, chuyển khoản trước,
      // thiếu mới tính đến tiền mặt.
      let remaining = orderAmount;
      for (const type of [FundType.BANK, FundType.CASH]) {
        for (const payment of payments) {
          if (payment.fundSnapshot.type !== type) continue;
          payment.amount = Math.min(payment.amount, remaining);
          remaining -= payment.amount;
        }
      }
    } else if (!isCustomerPayment) {
      for (const payment of payments)
        payment.amount = Math.min(payment.amount, orderAmount);
    }

    for (const { item, fundSnapshot, amount } of payments) {
      if (amount <= 0) continue;

      const categoryId = item.categoryId || defaultCategoryId;
      const categorySnapshot = categoryId
        ? await this.attributeRepository.getSnapshot(categoryId, manager)
        : null;
      if (categoryId && !categorySnapshot)
        throw new Error("category.not_found");

      const partnerId = data.partnerId || null;
      const paymentPartyType = !partnerId ? PaymentPartyType.OTHER
        : data.type === OrderType.PURCHASE || data.type === OrderType.PURCHASE_RETURN
          ? PaymentPartyType.SUPPLIER
          : PaymentPartyType.CUSTOMER;
      prepared.push({
        storeId,
        code: item.code || (await generateCode(type, data.storeId)),
        occurredAt:
          item.occurredAt || data.occurredAt || data.orderAt || new Date(),
        type,
        status: getIncomeExpenseStatus(data.status),
        fundId: item.fundId,
        fundSnapshot,
        categoryId,
        categorySnapshot,
        partnerId,
        paymentPartyType,
        affectsDebt: Boolean(partnerId),
        partnerSnapshot: data.partnerSnapshot || null,
        amount,
        description:
          item.description ||
          (data.type === OrderType.PURCHASE
            ? `Thanh toán phiếu nhập ${data.code || ""}`
            : `Thanh toán cho đơn hàng ${data.code || ""}`
          ).trim(),
      });
    }

    data.incomeExpenses = prepared;
    // BaseService keeps a shallow copy of the input for actionAfterCreate.
    // Keep that shared array in sync so payment codes/categories are not
    // generated a second time after the order receives its id.
    if (Array.isArray(sourceIncomeExpenses)) {
      sourceIncomeExpenses.splice(0, sourceIncomeExpenses.length, ...prepared);
    }
  }

  private getDefaultIncomeExpenseCategory(
    type?: OrderType,
  ): { name: string; type: AttributeType } | null {
    switch (type) {
      case OrderType.SALE:
        return {
          name: ATTRIBUTE_NAMES.INCOME_CUSTOMER,
          type: AttributeType.INCOME_CATEGORY,
        };
      case OrderType.PURCHASE_RETURN:
        return {
          name: ATTRIBUTE_NAMES.INCOME_SUPPLIER,
          type: AttributeType.INCOME_CATEGORY,
        };
      case OrderType.PURCHASE:
        return {
          name: ATTRIBUTE_NAMES.EXPENSE_SUPPLIER,
          type: AttributeType.EXPENSE_CATEGORY,
        };
      case OrderType.SALE_RETURN:
        return {
          name: ATTRIBUTE_NAMES.EXPENSE_CUSTOMER,
          type: AttributeType.EXPENSE_CATEGORY,
        };
      default:
        return null;
    }
  }

  private async syncOrderIncomeExpenses(
    orderId: string,
    status: OrderStatus,
    manager: EntityManager,
  ): Promise<void> {
    const incomeExpenseRepository = manager.getRepository(IncomeExpense);
    const incomeExpenses = await incomeExpenseRepository.find({
      where: { orderId, deletedAt: null } as any,
    });

    for (const incomeExpense of incomeExpenses) {
      const incomeExpenseStatus = getIncomeExpenseStatus(status);
      await incomeExpenseRepository.update(incomeExpense.id, {
        status: incomeExpenseStatus,
      });
      incomeExpense.status = incomeExpenseStatus;
      if (incomeExpenseStatus === IncomeExpenseStatus.COMPLETED) {
        await this.debtService.syncForIncomeExpense(incomeExpense, manager);
      } else {
        await this.debtService.removeIncomeExpenseReferences(
          incomeExpense.id,
          manager,
        );
      }
    }
  }

  private async replaceOrderIncomeExpenses(
    orderId: string,
    incomeExpenses: DeepPartial<IncomeExpense>[] | undefined,
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(IncomeExpense);
    const existing = await repository.find({
      where: { orderId, deletedAt: null } as any,
    });
    for (const item of existing) {
      await this.debtService.removeIncomeExpenseReferences(item.id, manager);
    }

    await repository.softDelete({ orderId } as any);
    if (!incomeExpenses?.length) return;

    await repository.save(
      repository.create(
        incomeExpenses.map((item) => ({
          ...item,
          id: undefined,
          orderId,
          status: item.status || IncomeExpenseStatus.DRAFT,
        })) as DeepPartial<IncomeExpense>[],
      ),
    );
  }

  private async attachInfo(
    data: DeepPartial<Order>,
    manager: EntityManager,
  ): Promise<void> {
    await this.partnerRepository.attachInfo(data as any, manager);
    const shippingFee = await this.validateShippingInfo(data, manager);
    const prepareLines = async (lines: DeepPartial<OrderLine>[]) => {
      let grossAmount = 0;
      let totalCost = 0;

      for (const line of lines) {
        if (!line.productId) throw new Error("order.line.product_required");
        let rawProduct: Product | null = null;
        if (
          (data.type === OrderType.PURCHASE ||
            data.type === OrderType.PURCHASE_RETURN) &&
          !line.unitId
        ) {
          rawProduct = await this.productRepository
            .getRepository(manager)
            .findOne({
              where: { id: line.productId },
              relations: { extraUnits: true },
            });
          if (rawProduct) {
            line.unitId =
              rawProduct.extraUnits?.find((unit) => unit.isPurchaseUnit)
                ?.unitId || rawProduct.baseUnitId;
          }
        }
        await this.productRepository.attachInfo(line, manager, rawProduct);
        if (!line.productSnapshot) throw new Error("product.not_found");
        await this.attributeRepository.attachUnitInfo(line, manager);
        if (line.unitId && !line.unitSnapshot)
          throw new Error("unit.not_found");
        line.conversionRateAtTime = Number(line.conversionRateAtTime) || 1;
        line.subTotal =
          (Number(line.quantity) || 0) * (Number(line.unitPrice) || 0);
        line.totalCost =
          (Number(line.quantity) || 0) *
          Number(line.conversionRateAtTime) *
          (Number(line.costPriceAtTime) || 0);
        grossAmount += Number(line.subTotal);
        totalCost += Number(line.totalCost);
      }

      return { grossAmount, totalCost };
    };

    const sale = await prepareLines(
      (data.lines || []) as DeepPartial<OrderLine>[],
    );
    const returned = await prepareLines(
      (data.returnLines || []) as DeepPartial<OrderLine>[],
    );

    const customSale = data.type === OrderType.SALE && data.vatMode === "line";
    const customReturn = data.type === OrderType.SALE_RETURN && data.vatMode === "line";
    const applyLineVat = (
      lines: DeepPartial<OrderLine>[],
      discountType?: RateType,
      discountValue?: number | null,
    ) => {
      const totals = calculateLineVat(lines, discountType, discountValue);
      lines.forEach((line, index) => {
        const { subTotal, discountAmount, taxAmount } = totals.amounts[index];
        Object.assign(line, { subTotal, discountAmount, taxAmount });
      });
      return totals;
    };
    const saleVat = customSale ? applyLineVat(data.lines || [], data.discountType, data.discountValue) : undefined;
    const returnVat = customReturn ? applyLineVat(data.returnLines || [], data.returnDiscountType, data.returnDiscountValue) : undefined;
    if (saleVat) sale.grossAmount = saleVat.grossAmount;
    if (returnVat) returned.grossAmount = returnVat.grossAmount;
    const discountAmount = saleVat?.discountAmount ?? Math.min(
      sale.grossAmount,
      calculateRateAmount(
        sale.grossAmount,
        data.discountType,
        data.discountValue,
      ),
    );
    const netAmount = Math.max(0, sale.grossAmount - discountAmount);
    const taxAmount = saleVat?.taxAmount ?? calculateRateAmount(
      netAmount,
      data.taxType,
      data.taxValue,
    );
    const returnDiscountAmount = returnVat?.discountAmount ?? Math.min(
      returned.grossAmount,
      calculateRateAmount(
        returned.grossAmount,
        data.returnDiscountType,
        data.returnDiscountValue,
      ),
    );
    const returnNetAmount = Math.max(
      0,
      returned.grossAmount - returnDiscountAmount,
    );
    const returnTaxAmount = returnVat?.taxAmount ?? calculateRateAmount(
      returnNetAmount,
      data.returnTaxType,
      data.returnTaxValue,
    );

    data.grossAmount = sale.grossAmount;
    data.discountAmount = discountAmount;
    data.netAmount = netAmount;
    data.taxAmount = taxAmount;
    const shippingIncluded = shippingFee > 0 && data.isFreeShipping === false;
    const totalAmount =
      netAmount + taxAmount + (shippingIncluded ? shippingFee : 0);
    const returnTotalAmount =
      returnNetAmount + returnTaxAmount + (shippingIncluded ? shippingFee : 0);
    data.totalAmount = this.isReturnOrderType(data.type)
      ? netAmount + taxAmount
      : totalAmount;
    data.totalCost = sale.totalCost;
    data.returnGrossAmount = returned.grossAmount;
    data.returnDiscountAmount = returnDiscountAmount;
    data.returnNetAmount = returnNetAmount;
    data.returnTaxAmount = returnTaxAmount;
    data.returnTotalAmount = this.isReturnOrderType(data.type)
      ? returnTotalAmount
      : returnNetAmount + returnTaxAmount;
    data.returnTotalCost = returned.totalCost;
    data.settlementAmount =
      Number(data.totalAmount) - Number(data.returnTotalAmount);
  }

  /** Gắn tạm người soạn được chọn khi lên đơn; người soạn thực tế sẽ ghi đè. */
  private async preparePacker(
    data: DeepPartial<Order>,
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    delete (data as any).notifyAllPackers;
    data.packerSnapshot = null;
    data.packedAt = null;
    if (data.status !== OrderStatus.PENDING_PACKING || !data.packerId) {
      data.packerId = null;
      return;
    }
    const packer = (await this.getPackers(req)).find(
      (user) => user.id === data.packerId,
    );
    if (!packer)
      throw new BadRequestError(
        "Người soạn hàng không có quyền soạn hàng tại cửa hàng này",
      );
    data.packerSnapshot = packer;
  }

  async validateBeforeCreate(
    data: DeepPartial<Order>,
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    data.storeId = data.storeId || req?.storeContext?.storeId;
    if (!data.storeId) throw new Error("store.required");
    const completeImmediately = (data as any).completeImmediately === true;
    const isSale = data.type === OrderType.SALE;
    if (completeImmediately && isSale && !this.hasSalePermission(req, "complete"))
      throw new ForbiddenError("Bạn không có quyền thanh toán đơn hàng");
    data.status = completeImmediately
      ? OrderStatus.COMPLETED
      : isSale
        ? OrderStatus.PENDING_PACKING
        : OrderStatus.DRAFT;
    await this.preparePacker(data, manager, req);
    if (completeImmediately) {
      data.occurredAt = data.occurredAt || new Date();
      data.completerId = data.completerId || req?.userContext?.userId || null;
      data.completerSnapshot =
        data.completerSnapshot || req?.userContext?.userSnapshot || null;
    } else {
      data.occurredAt = null;
      data.completerId = null;
      data.completerSnapshot = null;
    }
    delete (data as any).completeImmediately;
    await this.validateSaleReturn(data, manager);
    await this.attachInfo(data, manager);
    await this.prepareIncomeExpenses(data, manager, req);
    delete (data as any).surplusMode;
    // Payment rows are persisted explicitly after the order has an id.
    // Avoid relying on TypeORM cascade ordering for the nested relation.
    delete (data as any).incomeExpenses;
  }

  async validateBeforeUpdate(
    id: string,
    data: DeepPartial<Order>,
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    const current = await this.getById(id, req, manager);
    const canUpdate = await this.canUpdate(current, req);
    if (!canUpdate.can) throw new BadRequestError(canUpdate.reason);

    // Cập nhật kèm thanh toán trong cùng một lần lưu
    const completeImmediately = (data as any).completeImmediately === true;
    delete (data as any).completeImmediately;
    if (completeImmediately && current.status !== OrderStatus.COMPLETED) {
      const module = this.getCompletionModule(current.type);
      if (
        req &&
        !req.userContext?.isAdmin &&
        !(module && req.permissions?.[module]?.includes("complete"))
      )
        throw new ForbiddenError("Bạn không có quyền hoàn tất phiếu này");
      const canComplete = await this.canComplete(current, req);
      if (!canComplete.can) throw new BadRequestError(canComplete.reason);
      data.status = OrderStatus.COMPLETED;
    }

    const targetStatus = (data.status || current.status) as OrderStatus;
    if (
      targetStatus === OrderStatus.COMPLETED &&
      current.status === OrderStatus.CANCELED
    ) {
      throw new Error("order.canceled_locked");
    }
    if (
      targetStatus === OrderStatus.COMPLETED &&
      current.status !== OrderStatus.COMPLETED
    ) {
      data.occurredAt = data.occurredAt || new Date();
      data.completerId =
        data.completerId ||
        req?.userContext?.userId ||
        current.completerId ||
        null;
      data.completerSnapshot =
        data.completerSnapshot ||
        req?.userContext?.userSnapshot ||
        current.completerSnapshot ||
        null;
    }
    if (
      targetStatus === OrderStatus.CANCELED &&
      current.status !== OrderStatus.CANCELED
    ) {
      data.canceledAt = data.canceledAt || new Date();
      data.cancelerId = data.cancelerId || req?.userContext?.userId || null;
      data.cancelerSnapshot =
        data.cancelerSnapshot || req?.userContext?.userSnapshot || null;
    }
    const merged = { ...current, ...data } as DeepPartial<Order>;
    await this.validateSaleReturn(merged, manager, id);
    await this.attachInfo(merged, manager);
    await this.prepareIncomeExpenses(merged, manager, req);
    delete (data as any).surplusMode;
    Object.assign(data, {
      type: current.type,
      storeId: current.storeId,
      vatMode: merged.vatMode,
      lines: merged.lines,
      returnLines: merged.returnLines,
      shipperId: merged.shipperId,
      partnerSnapshot: merged.partnerSnapshot,
      shipperSnapshot: merged.shipperSnapshot,
      shippingFee: merged.shippingFee,
      isFreeShipping: merged.isFreeShipping,
      grossAmount: merged.grossAmount,
      discountAmount: merged.discountAmount,
      netAmount: merged.netAmount,
      taxAmount: merged.taxAmount,
      totalAmount: merged.totalAmount,
      totalCost: merged.totalCost,
      returnGrossAmount: merged.returnGrossAmount,
      returnDiscountAmount: merged.returnDiscountAmount,
      returnNetAmount: merged.returnNetAmount,
      returnTaxAmount: merged.returnTaxAmount,
      returnTotalAmount: merged.returnTotalAmount,
      returnTotalCost: merged.returnTotalCost,
      settlementAmount: merged.settlementAmount,
    });
    if (data.incomeExpenses !== undefined)
      data.incomeExpenses = merged.incomeExpenses;
  }

  private async recalculate(
    data: Order,
    manager: EntityManager,
    previous?: Order,
  ): Promise<void> {
    const wasCompleted = previous?.status === OrderStatus.COMPLETED;
    const isCompleted = data.status === OrderStatus.COMPLETED;
    if ((!isCompleted && !wasCompleted) || !data.storeId) return;

    const fromDate = previous?.occurredAt || data.occurredAt || data.orderAt;
    if (!fromDate) return;

    const lines = [
      ...(previous?.lines || []),
      ...(previous?.returnLines || []),
      ...(data.lines || []),
      ...(data.returnLines || []),
    ];
    for (const productId of new Set(
      lines
        .map((line) => line.productId)
        .filter((id): id is string => Boolean(id)),
    )) {
      await this.inventory.recalculateProductStoreFromDate(
        productId,
        data.storeId,
        fromDate,
        manager,
      );
    }
  }

  /**
   * Purchase cost is the supplier unit price converted to the base unit. If it
   * differs from the store cost at the time of importing, create a value-only
   * price event before replaying the purchase movement. These rows are linked
   * to OrderLine so replacing/canceling a purchase can remove them safely.
   */
  private async syncPurchasePriceHistories(
    data: Order,
    previous: Order | undefined,
    manager: EntityManager,
  ): Promise<void> {
    const priceRepository = this.priceHistoryRepository.getRepository(manager);
    const lineIds = [...(previous?.lines || []), ...(data.lines || [])]
      .map((line) => line.id)
      .filter((id): id is string => Boolean(id));
    if (lineIds.length) {
      await priceRepository.delete({ purchaseLineId: In(lineIds) } as any);
    }
    if (
      data.type !== OrderType.PURCHASE ||
      data.status === OrderStatus.CANCELED
    )
      return;

    // Phiếu nháp cũng được đánh dấu theo giá vốn hiện tại để người duyệt thấy
    // trước; lịch sử giá vốn chỉ sinh khi phiếu hoàn thành.
    const isCompleted = data.status === OrderStatus.COMPLETED;
    const occurredAt = isCompleted
      ? data.occurredAt || data.orderAt || new Date()
      : new Date();
    const lineRepository = this.orderLineRepository.getRepository(manager);
    const storeProductRepository = manager.getRepository(StoreProduct);
    for (const line of data.lines || []) {
      if (!line.id || !line.productId) continue;
      const conversionRate = Number(line.conversionRateAtTime) || 1;
      const purchaseCost = (Number(line.unitPrice) || 0) / conversionRate;
      const historyBefore = await priceRepository.findOne({
        where: {
          productId: line.productId,
          storeId: data.storeId,
          occurredAt: LessThan(occurredAt),
          deletedAt: IsNull(),
        } as any,
        order: { occurredAt: "DESC", createdAt: "DESC", id: "DESC" } as any,
      });
      const storeProduct = await storeProductRepository.findOne({
        where: { productId: line.productId, storeId: data.storeId } as any,
      });
      const costBefore =
        Number(historyBefore?.costPrice ?? storeProduct?.costPrice) || 0;
      // Giá vốn lưu 2 số lẻ nên chênh lệch dưới nửa đơn vị lẻ không phải thay đổi
      // (VD giá thùng chia cho tỷ lệ quy đổi không hết).
      const isCostPriceChanged = Math.abs(purchaseCost - costBefore) >= 0.005;
      line.isCostPriceChanged = isCostPriceChanged;
      line.costPriceBefore = isCostPriceChanged ? costBefore : null;
      await lineRepository.update(line.id, {
        isCostPriceChanged,
        costPriceBefore: line.costPriceBefore,
      });
      if (!isCompleted || !isCostPriceChanged) continue;

      const productSnapshot = await this.productRepository.getSnapshot(
        line.productId,
        manager,
      );
      if (!productSnapshot) continue;
      await priceRepository.save(
        priceRepository.create({
          storeId: data.storeId,
          productId: line.productId,
          purchaseLineId: line.id,
          productSnapshot,
          code: await generateCode("pricehistory", data.storeId),
          occurredAt,
          creatorId: data.completerId || data.creatorId || null,
          creatorSnapshot:
            data.completerSnapshot || data.creatorSnapshot || null,
          costPrice: purchaseCost,
          deltaCostPrice: purchaseCost - costBefore,
        } as DeepPartial<ProductPriceHistory>),
      );
    }
  }

  async actionAfterCreate(
    data: Order,
    manager: EntityManager,
    req?: RequestContext,
    inputData?: DeepPartial<Order>,
  ): Promise<void> {
    // `repository.create` may not keep the nested relation on the returned
    // entity because payment rows are saved explicitly below. BaseService's
    // shallow input copy shares the normalized payment array from validation.
    const incomeExpenses =
      inputData?.incomeExpenses !== undefined
        ? inputData.incomeExpenses
        : data.incomeExpenses;
    if (incomeExpenses !== undefined) {
      await this.replaceOrderIncomeExpenses(
        data.id,
        incomeExpenses as DeepPartial<IncomeExpense>[],
        manager,
      );
    }
    await this.debtService.syncForOrder(data, manager);
    await this.syncOrderIncomeExpenses(data.id, data.status, manager);
    await this.syncPurchasePriceHistories(data, undefined, manager);
    await this.recalculate(data, manager);
    await this.transferNoteService.revalidateByReferenceCode(
      data.storeId,
      data.code,
      manager,
    );
    if (data.status === OrderStatus.PENDING_PACKING)
      await this.notifyPackingPending(
        data,
        (inputData as any)?.notifyAllPackers === true,
      );
    else await this.notifyCompletionPending(data);
  }

  /**
   * Báo có đơn cần soạn cho người được chọn, hoặc cho mọi người có quyền soạn
   * khi gửi tất cả / không chọn ai. Người lên đơn chỉ nhận khi chọn chính mình
   * hoặc không chọn ai.
   */
  private async notifyPackingPending(
    data: Order,
    notifyAll: boolean,
  ): Promise<void> {
    if (!data.id || !data.storeId) return;
    const recipients =
      data.packerId && !notifyAll
        ? [data.packerId]
        : (
            await this.notificationService.findUsersWithPermission(
              data.storeId,
              "sale",
              "pack",
            )
          ).filter(
            (userId) =>
              !data.packerId ||
              data.packerId === data.creatorId ||
              userId !== data.creatorId,
          );
    if (!recipients.length) return;

    await this.notificationService.createNotificationByEntity(
      {
        id: data.id,
        code: data.code,
        storeId: data.storeId,
        entityType: "Order",
        orderType: data.type,
      },
      NotificationType.ORDER,
      ActionType.ASSIGN,
      recipients,
    );
  }

  private getCompletionModule(type?: OrderType): Module | null {
    switch (type) {
      case OrderType.SALE:
        return "sale";
      case OrderType.SALE_RETURN:
        return "saleReturn";
      case OrderType.PURCHASE:
        return "purchase";
      case OrderType.PURCHASE_RETURN:
        return "purchaseReturn";
      default:
        return null;
    }
  }

  private async notifyCompletionPending(
    data: Order,
    actorId: string | null = data.creatorId,
  ): Promise<void> {
    if (data.status !== OrderStatus.DRAFT || !data.id || !data.storeId) return;
    const module = this.getCompletionModule(data.type);
    if (!module) return;

    const userIds = await this.notificationService.findUsersWithPermission(
      data.storeId,
      module,
      "complete",
    );
    const recipients = userIds.filter((userId) => userId !== actorId);
    if (!recipients.length) return;

    const labels: Record<OrderType, string> = {
      [OrderType.SALE]: "đơn bán",
      [OrderType.SALE_RETURN]: "đơn trả",
      [OrderType.PURCHASE]: "đơn nhập",
      [OrderType.PURCHASE_RETURN]: "đơn trả hàng nhập",
    };
    await this.notificationService.createNotificationByEntity(
      {
        id: data.id,
        code: data.code,
        storeId: data.storeId,
        entityType: "Order",
        orderType: data.type,
        message:
          data.type === OrderType.SALE
            ? `Đơn bán ${data.code} đã soạn xong, chờ thanh toán`
            : `Có ${labels[data.type]} ${data.code} chưa xác nhận hoàn thành`,
      },
      NotificationType.ORDER,
      ActionType.PENDING,
      recipients,
    );
  }
  async actionAfterUpdate(
    data: Order,
    manager: EntityManager,
    _req?: RequestContext,
    inputData?: DeepPartial<Order>,
  ): Promise<void> {
    const previous = (inputData as any)?.__previousOrder as Order | undefined;
    await this.debtService.syncForOrder(data, manager);
    await this.syncOrderIncomeExpenses(data.id, data.status, manager);
    await this.syncPurchasePriceHistories(data, previous, manager);
    await this.recalculate(data, manager, previous);
    await this.transferNoteService.revalidateByReferenceCode(
      data.storeId,
      data.code,
      manager,
    );
    if (previous?.code && previous.code !== data.code) {
      await this.transferNoteService.revalidateByReferenceCode(
        data.storeId,
        previous.code,
        manager,
      );
    }
  }

  async actionAfterDelete(data: Order, manager: EntityManager): Promise<void> {
    await this.debtService.removeForOrder(data, manager);
    await this.syncOrderIncomeExpenses(data.id, OrderStatus.CANCELED, manager);
    await this.transferNoteService.revalidateByReferenceCode(
      data.storeId,
      data.code,
      manager,
    );
  }

  async validateBeforeDelete(data: Order): Promise<void> {
    if (!PendingOrderStatuses.includes(data.status)) {
      throw new Error("order.completed_locked");
    }
  }

  async update(
    id: string,
    data: DeepPartial<Order>,
    manager?: EntityManager,
    req?: RequestContext,
  ): Promise<Order | null> {
    const hasLines = data.lines !== undefined || data.returnLines !== undefined;
    const inputData = { ...data };
    const payload = { ...data } as any;
    const run = async (em: EntityManager): Promise<Order | null> => {
      await this.validateBeforeUpdate(id, payload, em, req);
      const current = await this.repository.findById(id, em);
      const hasIncomeExpenses = payload.incomeExpenses !== undefined;
      const preparedLines = hasLines
        ? {
            lines: (payload.lines || []).map((line: any) => ({
              ...line,
              id: undefined,
              orderId: id,
              returnOrderId: null,
            })),
            returnLines: (payload.returnLines || []).map((line: any) => ({
              ...line,
              id: undefined,
              orderId: null,
              returnOrderId: id,
            })),
          }
        : undefined;
      delete payload.lines;
      delete payload.returnLines;
      const incomeExpenses = hasIncomeExpenses
        ? payload.incomeExpenses
        : undefined;
      delete payload.incomeExpenses;
      const updated = await this.repository.update(id, payload, em);
      if (!updated) return null;
      const lineRepository = this.orderLineRepository.getRepository(em);
      if (preparedLines) {
        await lineRepository.delete([
          { orderId: id },
          { returnOrderId: id },
        ] as any);
        if (preparedLines.lines.length)
          await lineRepository.save(
            lineRepository.create(preparedLines.lines as any),
          );
        if (preparedLines.returnLines.length)
          await lineRepository.save(
            lineRepository.create(preparedLines.returnLines as any),
          );
      }
      if (hasIncomeExpenses)
        await this.replaceOrderIncomeExpenses(id, incomeExpenses, em);
      const result = await this.repository.findById(id, em);
      if (result) {
        await this.actionAfterUpdate(result, em, req, {
          ...inputData,
          __previousOrder: current,
        } as any);
      }
      return result;
    };
    return manager ? run(manager) : withTransaction(run);
  }

  /** Xác nhận soạn xong: ghi nhận người soạn thực tế, chuyển sang chờ thanh toán. */
  async pack(id: string, req?: RequestContext): Promise<Order | null> {
    const existing = await this.getById(id, req);
    const canPack = this.canPack(existing, req);
    if (!canPack.can) throw new BadRequestError(canPack.reason);
    const packerId = req?.userContext?.userId || null;
    const packed = await this.update(
      id,
      {
        status: OrderStatus.DRAFT,
        packerId,
        packerSnapshot: req?.userContext?.userSnapshot || null,
        packedAt: new Date(),
      },
      undefined,
      req,
    );
    if (packed) await this.notifyCompletionPending(packed, packerId);
    return packed;
  }

  async complete(id: string, req?: RequestContext): Promise<Order | null> {
    const existing = await this.getById(id, req);
    const canComplete = await this.canComplete(existing, req);
    if (!canComplete.can) throw new BadRequestError(canComplete.reason);
    return this.update(
      id,
      { status: OrderStatus.COMPLETED, occurredAt: new Date() },
      undefined,
      req,
    );
  }
  async cancel(id: string, req?: RequestContext): Promise<Order | null> {
    const existing = await this.getById(id, req);
    const canCancel = await this.canCancel(existing, req);
    if (!canCancel.can) throw new BadRequestError(canCancel.reason);
    return this.update(
      id,
      { status: OrderStatus.CANCELED, canceledAt: new Date() },
      undefined,
      req,
    );
  }

  /** Hủy phiếu nháp từ scheduler, không phụ thuộc user session. */
  async cancelDraftForSystem(
    id: string,
    storeId: string,
  ): Promise<Order | null> {
    return this.cancel(id, {
      storeContext: {
        storeId,
        companyName: "",
        companyCode: "",
      },
    });
  }
}
