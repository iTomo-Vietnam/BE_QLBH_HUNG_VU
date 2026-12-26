import { inject, injectable } from "inversify";
import { DeepPartial, EntityManager, In, IsNull, LessThan } from "typeorm";
import { BaseService } from "@/shared/base/BaseService";
import { AttributeType, Product } from "@/database/models";
import { ProductPriceHistory } from "@/database/models/store/ProductPriceHistory";
import { StoreProduct } from "@/database/models/store/StoreProduct";
import { ProductExtraUnit } from "@/database/models/ProductExtraUnit";
import { StoreProductLocation } from "@/database/models/store/StoreProductLocation";
import { ProductRepository } from "./product.repository";
import { PRODUCT_TYPES } from "./product.types";
import { CreateProductDto, ProductQueryDto } from "./product.validator";
import { RequestContext } from "@/shared/types/interfaces";
import { generateCode } from "@/shared/utils/code.utils";
import { InventoryRecalculateService } from "../inventory/inventoryRecalculate.service";
import { INVENTORY_TYPES } from "../inventory/inventory.types";
import { withTransaction } from "@/shared/base/TransactionManager";
import {
  BadRequestError,
  NotFoundError,
  ValidationError,
} from "@/shared/types/errors";
import { AttributeRepository } from "../attribute/attribute.repository";
import { ATTRIBUTE_TYPES } from "../attribute/attribute.types";
import { STORE_PRODUCT_TYPES } from "../storeProduct/storeProduct.types";
import { StoreProductRepository } from "../storeProduct/storeProduct.repository";
import { PRODUCT_PRICE_HISTORY_TYPES } from "../productPriceHistory/productPriceHistory.types";
import { ProductPriceHistoryRepository } from "../productPriceHistory/productPriceHistory.repository";
import { getPricePermission } from "@/shared/utils/pricePermission.utils";

@injectable()
export class ProductService extends BaseService<Product> {
  protected repository: ProductRepository;
  protected uniqueFields: (keyof Product)[] = ["code"];
  protected searchableFields = ["name", "code", "barcode"];
  constructor(
    @inject(PRODUCT_TYPES.ProductRepository) repository: ProductRepository,
    @inject(ATTRIBUTE_TYPES.AttributeRepository)
    private attributeRepository: AttributeRepository,
    @inject(INVENTORY_TYPES.InventoryRecalculateService)
    private inventory: InventoryRecalculateService,
    @inject(STORE_PRODUCT_TYPES.Repository)
    private storeProductRepository: StoreProductRepository,
    @inject(PRODUCT_PRICE_HISTORY_TYPES.Repository)
    private priceHistoryRepository: ProductPriceHistoryRepository,
  ) {
    super();
    this.repository = repository;
  }

  protected async attachMoreDataToEntities(
    entities: Product[],
    req?: RequestContext,
  ): Promise<void> {
    for (const entity of entities) {
      await this.attachMoreDataToEntity(entity, req);
    }
  }

  protected async attachMoreDataToEntity(
    entity: Product,
    req?: RequestContext,
  ): Promise<void> {
    const storeId = req?.storeContext?.storeId;
    const { stockQuantity, stockValue } = await this.repository.calculateStock(
      entity,
      storeId,
    );
    entity.stockQuantity = stockQuantity;
    entity.stockValue = stockValue;
    this.stripPricesByPermission(entity, req);
  }

  /**
   * Ẩn dữ liệu giá theo quyền trước khi trả về client:
   * - Giá bán (kể cả giá bán theo ĐVT quy đổi): cần quyền bán hàng / hoàn hàng.
   * - Giá vốn, lịch sử giá vốn, giá trị tồn: cần quyền nhập hàng / trả hàng nhập.
   */
  stripPricesByPermission(entity: Product, req?: RequestContext): void {
    const { canSalePrice, canCostPrice } = getPricePermission(req);
    if (!canSalePrice) {
      delete (entity as any).salePrice;
      entity.extraUnits?.forEach((unit) => delete (unit as any).salePrice);
    }
    if (!canCostPrice) {
      entity.storeProducts?.forEach((sp) => delete (sp as any).costPrice);
      delete (entity as any).priceHistories;
      delete entity.stockValue;
      if (entity.stockMetadata) {
        const { total, byStore } = entity.stockMetadata;
        entity.stockMetadata = {
          total: { quantity: total?.quantity } as any,
          byStore: Object.fromEntries(
            Object.entries(byStore || {}).map(([storeId, stock]) => [
              storeId,
              { quantity: stock?.quantity } as any,
            ]),
          ),
        };
      }
    }
  }

  async validateBeforeCreate(
    data: DeepPartial<Product> & CreateProductDto,
    _manager: EntityManager,
    _req?: RequestContext,
  ): Promise<void> {
    delete (data as any).storeProducts;
    if (!getPricePermission(_req).canSalePrice) {
      // Không có quyền giá bán: không nhận giá bán từ client.
      data.salePrice = 0;
      ((data as any).extraUnits || []).forEach((unit: any) => {
        if (unit) unit.salePrice = 0;
      });
    }
    await this.validateExtraUnits((data as any).extraUnits, _manager);
    await this.validateProductGroup(data.groupId, _manager);
    await this.validateProductBrand(data.brandId, _manager);

    if (data.salePrice == null) data.salePrice = 0;
    this.fillBarcodeIfEmpty(data, data.code);
  }
  async validateBeforeUpdate(
    id: string,
    data: DeepPartial<Product>,
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    // Không có quyền giá bán: giữ nguyên giá bán hiện tại.
    if (!getPricePermission(req).canSalePrice) delete (data as any).salePrice;
    if (
      Object.prototype.hasOwnProperty.call(data, "barcode") &&
      !String(data.barcode ?? "").trim()
    ) {
      const existing = await this.getById(id, req, manager);
      this.fillBarcodeIfEmpty(data, data.code || existing.code);
    }
    if (Array.isArray((data as any).extraUnits)) {
      await this.validateExtraUnits((data as any).extraUnits, manager);
      // BaseRepository.update uses UPDATE ... SET and cannot update a OneToMany.
      // The original array is kept in BaseService.inputData for syncExtraUnits().
      delete (data as any).extraUnits;
    }
    delete (data as any).storeProducts;
    await this.validateProductGroup(data.groupId, manager);
    await this.validateProductBrand(data.brandId, manager);
  }

  private fillBarcodeIfEmpty(
    data: DeepPartial<Product>,
    code?: string | null,
  ): void {
    if (String(data.barcode ?? "").trim() || !code) return;

    const digits = code.replace(/[^0-9]/g, "");
    data.barcode = digits.padStart(8, "0");
  }

  async actionAfterCreate(
    data: Product,
    manager: EntityManager,
    req?: RequestContext,
    inputData?: DeepPartial<Product>,
  ): Promise<void> {
    await this.syncStoreProducts(
      data.id,
      (inputData as any)?.storeProducts,
      manager,
      req,
      data.createdAt,
      data.creatorId,
      data.creatorSnapshot,
    );
  }

  async actionAfterUpdate(
    data: Product,
    manager: EntityManager,
    req?: RequestContext,
    inputData?: DeepPartial<Product>,
  ): Promise<void> {
    if (Array.isArray((inputData as any)?.storeProducts)) {
      await this.syncStoreProducts(
        data.id,
        (inputData as any).storeProducts,
        manager,
        req,
        data.updatedAt || new Date(),
        data.updaterId || data.creatorId,
        data.updaterSnapshot || data.creatorSnapshot,
      );
    }
    if (Array.isArray((inputData as any)?.extraUnits)) {
      await this.syncExtraUnits(
        data.id,
        (inputData as any).extraUnits,
        manager,
        req,
      );
    }
  }

  private async validateExtraUnits(
    rows: any,
    _manager: EntityManager,
  ): Promise<void> {
    if (!Array.isArray(rows)) return;

    const unitIds = rows.map((row) => row?.unitId).filter(Boolean);
    if (new Set(unitIds).size !== unitIds.length) {
      throw new ValidationError("input.invalid", [
        { field: "extraUnits", message: "Không được chọn trùng đơn vị tính" },
      ]);
    }

    const purchaseUnits = rows.filter((row) => row?.isPurchaseUnit === true);
    if (purchaseUnits.length > 1) {
      throw new ValidationError("input.invalid", [
        {
          field: "extraUnits",
          message: "Chỉ được chọn một đơn vị tính nhập hàng mặc định",
        },
      ]);
    }
  }

  private async syncExtraUnits(
    productId: string,
    rows: any[],
    manager: EntityManager,
    req?: RequestContext,
  ): Promise<void> {
    const repo = manager.getRepository(ProductExtraUnit);
    const { canSalePrice } = getPricePermission(req);
    // Không có quyền giá bán: giữ giá bán cũ của ĐVT quy đổi (ĐVT mới = 0).
    const oldSalePrices = new Map<string, number>();
    if (!canSalePrice) {
      const existing = await repo.find({ where: { productId } as any });
      existing.forEach((unit) =>
        oldSalePrices.set(unit.unitId, Number(unit.salePrice) || 0),
      );
    }
    await repo.delete({ productId } as any);

    if (!rows.length) return;

    await repo.save(
      rows.map((row) =>
        repo.create({
          id: row.id,
          productId,
          unitId: row.unitId,
          conversionRate: Number(row.conversionRate) || 1,
          salePrice: canSalePrice
            ? Number(row.salePrice) || 0
            : oldSalePrices.get(row.unitId) || 0,
          isPurchaseUnit: row.isPurchaseUnit === true,
        }),
      ),
    );
  }

  private async syncStoreProducts(
    productId: string,
    rows: any,
    manager: EntityManager,
    req?: RequestContext,
    occurredAt: Date = new Date(),
    creatorId?: string | null,
    creatorSnapshot?: Product["creatorSnapshot"],
  ): Promise<void> {
    if (!Array.isArray(rows)) return;

    // In a store context, only the current store row is writable. Other rows
    // may still be returned to FE, but must never be updated or removed here.
    const contextStoreId = req?.storeContext?.storeId;
    const editableRows = contextStoreId
      ? rows.filter((row) => row?.storeId === contextStoreId)
      : rows;
    const storeIds = editableRows.map((row) => row?.storeId).filter(Boolean);
    if (new Set(storeIds).size !== storeIds.length) {
      throw new ValidationError("input.invalid", [
        { field: "storeProducts", message: "Không được chọn trùng chi nhánh" },
      ]);
    }

    const repo = this.storeProductRepository.getRepository(manager);
    const locationRepo = manager.getRepository(StoreProductLocation);
    const existing = await repo.find({
      where: { productId } as any,
      withDeleted: true,
    });
    const editableExisting = contextStoreId
      ? existing.filter((item) => item.storeId === contextStoreId)
      : existing;
    const incomingIds = new Set(storeIds);
    const { canCostPrice } = getPricePermission(req);

    for (const [rowIndex, row] of editableRows.entries()) {
      const current = editableExisting.find(
        (item) => item.storeId === row.storeId,
      );
      const locationIds = Array.from(
        new Set<string>(
          (Array.isArray(row.locationIds)
            ? row.locationIds
            : row.locationId
              ? [row.locationId]
              : []
          ).filter(Boolean),
        ),
      );
      await this.validateStoreProductLocations(
        row.storeId,
        locationIds,
        manager,
        rowIndex,
      );

      // Không có quyền giá vốn: giữ giá vốn hiện tại (chi nhánh mới = 0).
      const costPrice = canCostPrice
        ? Number(row.costPrice) || 0
        : Number(current?.costPrice) || 0;
      const savedStoreProduct = (await repo.save(
        repo.create({
          ...(current || {}),
          productId,
          storeId: row.storeId,
          costPrice,
          isSelling: row.isSelling !== false,
          deletedAt: null,
        } as any),
      )) as unknown as StoreProduct;

      await this.ensureCostHistory(
        productId,
        savedStoreProduct.storeId,
        costPrice,
        current,
        occurredAt,
        creatorId,
        creatorSnapshot,
        manager,
      );

      await locationRepo.delete({ storeProductId: savedStoreProduct.id });
      if (locationIds.length) {
        await locationRepo.save(
          locationIds.map((locationId) =>
            locationRepo.create({
              storeProductId: savedStoreProduct.id,
              locationId,
            }),
          ),
        );
      }
    }

    const removedIds = editableExisting
      .filter((item) => !incomingIds.has(item.storeId) && !item.deletedAt)
      .map((item) => item.id);
    if (removedIds.length) await repo.softDelete(removedIds);
  }

  /**
   * Mỗi cặp sản phẩm/chi nhánh phải có mốc giá vốn đầu tiên. Các mốc tiếp theo
   * chỉ được tạo khi giá thực sự thay đổi; lịch sử do phiếu nhập sẽ được gắn
   * purchaseLineId ở OrderService và không đi qua hàm này.
   */
  private async ensureCostHistory(
    productId: string,
    storeId: string,
    costPrice: number,
    current: StoreProduct | undefined,
    occurredAt: Date,
    creatorId: string | null | undefined,
    creatorSnapshot: Product["creatorSnapshot"] | undefined,
    manager: EntityManager,
  ): Promise<void> {
    const historyRepository =
      this.priceHistoryRepository.getRepository(manager);
    const latest = await historyRepository.findOne({
      where: {
        productId,
        storeId,
        occurredAt: LessThan(occurredAt),
        deletedAt: IsNull(),
      } as any,
      order: { occurredAt: "DESC", createdAt: "DESC", id: "DESC" } as any,
    });
    const before = Number(latest?.costPrice ?? current?.costPrice) || 0;
    if (latest && Math.abs(costPrice - before) < 0.000001) return;

    const productSnapshot = await this.repository.getSnapshot(
      productId,
      manager,
    );
    if (!productSnapshot) throw new Error("product.not_found");
    await historyRepository.save(
      historyRepository.create({
        storeId,
        productId,
        productSnapshot,
        code: await generateCode("pricehistory", storeId),
        occurredAt,
        creatorId: creatorId || null,
        creatorSnapshot: creatorSnapshot || null,
        costPrice,
        deltaCostPrice: costPrice - before,
        purchaseLineId: null,
      }),
    );
    await this.inventory.recalculateProductStoreFromDate(
      productId,
      storeId,
      occurredAt,
      manager,
    );
  }

  private async validateStoreProductLocations(
    storeId: string,
    locationIds: string[],
    manager: EntityManager,
    rowIndex: number,
  ): Promise<void> {
    if (!locationIds.length) return;

    const locations = await this.attributeRepository
      .getRepository(manager)
      .find({
        where: { id: In(locationIds) } as any,
      });
    const valid =
      locations.length === locationIds.length &&
      locations.every(
        (location) =>
          location.type === AttributeType.LOCATION &&
          location.storeId === storeId,
      );
    if (!valid) {
      throw new ValidationError("input.invalid", [
        {
          field: `storeProducts.${rowIndex}.locationIds`,
          message: "Vị trí phải là vị trí thuộc đúng chi nhánh",
        },
      ]);
    }
  }

  private async validateProductGroup(
    groupId: string | null | undefined,
    manager: EntityManager,
  ): Promise<void> {
    if (!groupId) return;
    const group = await this.attributeRepository.getById(groupId, manager);
    if (!group || group.type !== AttributeType.PRODUCT_GROUP) {
      throw new ValidationError("product.group_invalid", [
        { field: "groupId", message: "Nhóm sản phẩm không hợp lệ" },
      ]);
    }
  }

  async changeGroup(
    ids: string[],
    groupId: string | null | undefined,
    manager?: EntityManager,
    req?: RequestContext,
  ): Promise<number> {
    const uniqueIds = Array.from(new Set(ids));
    const run = async (em: EntityManager) => {
      await this.validateProductGroup(groupId, em);

      const products = await this.repository.getRepository(em).find({
        select: { id: true },
        where: { id: In(uniqueIds), deletedAt: IsNull() } as any,
      });
      if (products.length !== uniqueIds.length) {
        throw new NotFoundError("Không tìm thấy một hoặc nhiều hàng hóa");
      }

      const result = await this.repository
        .getRepository(em)
        .update(
          { id: In(uniqueIds), deletedAt: IsNull() } as any,
          { groupId: groupId || null } as any,
        );
      return result.affected || 0;
    };

    return manager ? run(manager) : withTransaction(run);
  }

  async stopSelling(
    ids: string[],
    storeId?: string,
    manager?: EntityManager,
    req?: RequestContext,
  ): Promise<number> {
    const uniqueIds = Array.from(new Set(ids));
    const contextStoreId = req?.storeContext?.storeId;
    if (contextStoreId && storeId && contextStoreId !== storeId) {
      throw new BadRequestError("Không thể thao tác với cửa hàng khác");
    }

    const run = async (em: EntityManager) => {
      const products = await this.repository.getRepository(em).find({
        select: { id: true },
        where: { id: In(uniqueIds), deletedAt: IsNull() } as any,
      });
      if (products.length !== uniqueIds.length) {
        throw new NotFoundError("Không tìm thấy một hoặc nhiều hàng hóa");
      }

      const where: any = {
        productId: In(uniqueIds),
        deletedAt: IsNull(),
      };
      if (storeId) where.storeId = storeId;

      const result = await this.storeProductRepository
        .getRepository(em)
        .update(where, { isSelling: false });
      return result.affected || 0;
    };

    return manager ? run(manager) : withTransaction(run);
  }

  private async validateProductBrand(
    brandId: string | null | undefined,
    manager: EntityManager,
  ): Promise<void> {
    if (!brandId) return;
    const brand = await this.attributeRepository.getById(brandId, manager);
    if (brand.type !== AttributeType.BRAND) {
      throw new ValidationError("product.brand_invalid", [
        { field: "brandId", message: "Thương hiệu không hợp lệ" },
      ]);
    }
  }
  async updateStoreCost(
    productId: string,
    storeId: string,
    costPrice: number,
    manager?: EntityManager,
  ): Promise<void> {
    const run = async (em: EntityManager) => {
      const repo = this.storeProductRepository.getRepository(em);
      const current = await repo.findOne({
        where: { productId, storeId } as any,
      });
      await repo.save(
        repo.create({ ...(current || {}), productId, storeId, costPrice }),
      );
      await this.ensureCostHistory(
        productId,
        storeId,
        costPrice,
        current || undefined,
        new Date(),
        undefined,
        undefined,
        em,
      );
    };
    if (manager) await run(manager);
    else await withTransaction(run);
  }
  async getPriceHistories(
    query: ProductQueryDto,
    req?: RequestContext,
  ): Promise<Product[]> {
    const options: any = {
      where: { deletedAt: null },
      relations: { extraUnits: true },
    };
    if (query.productCategoryIds?.length) {
      const categoryIds = await this.attributeRepository.getDescendantIds(
        query.productCategoryIds,
        AttributeType.PRODUCT_GROUP,
      );
      if (!categoryIds.length) return [];
      options.where.groupId = In(categoryIds);
    } else if (query.groupId) {
      options.where.groupId = query.groupId;
    }
    const products = await this.repository.find(options);
    const storeId = (query as any).storeId || req?.storeContext?.storeId;
    if (
      Array.isArray(req?.availableStoreIds) &&
      storeId &&
      !req.availableStoreIds.includes(storeId)
    )
      return [];
    if (!storeId || !products.length) {
      products.forEach((product) => this.stripPricesByPermission(product, req));
      return products;
    }
    const histories = await this.priceHistoryRepository.getRepository().find({
      where: {
        storeId,
        productId: (products as any).map((p: Product) => p.id),
      } as any,
      order: { occurredAt: "DESC", createdAt: "DESC", id: "DESC" } as any,
    });
    const map = new Map<string, ProductPriceHistory[]>();
    for (const history of histories)
      map.set(history.productId || "", [
        ...(map.get(history.productId || "") || []),
        history,
      ]);
    for (const product of products)
      product.priceHistories = map.get(product.id) || [];
    products.forEach((product) => this.stripPricesByPermission(product, req));
    return products;
  }

  async getByCodes(codes: string[], req?: RequestContext): Promise<Product[]> {
    const normalizedCodes = Array.from(
      new Set(codes.map((code) => code.trim()).filter(Boolean)),
    );
    if (!normalizedCodes.length) return [];

    const where: any = { code: In(normalizedCodes), deletedAt: IsNull() };
    if (Array.isArray(req?.availableStoreIds)) {
      if (req.availableStoreIds.length === 0) return [];
      const storeProducts = await this.storeProductRepository
        .getRepository()
        .find({
          where: { storeId: In(req.availableStoreIds) } as any,
          select: { productId: true } as any,
        });
      const productIds = [
        ...new Set(storeProducts.map((item) => item.productId)),
      ];
      if (!productIds.length) return [];
      where.id = In(productIds);
    }
    const products = await this.repository.find({
      where,
      relations: {
        group: true,
        brand: true,
        baseUnit: true,
        extraUnits: { unit: true },
      },
    });
    await this.hydrateEntities(products, req);
    return products;
  }
}
