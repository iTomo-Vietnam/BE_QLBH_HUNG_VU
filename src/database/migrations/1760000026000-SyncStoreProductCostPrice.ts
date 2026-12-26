import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Trước đây nhập hàng làm đổi giá vốn nhưng không cập nhật store_products, nên
 * giá vốn hiện hành bị lệch. Đưa về mốc mới nhất của lịch sử giá, cùng quy tắc
 * với InventoryRecalculateService.syncStoreCost (bỏ qua hàng chưa có mốc giá gốc).
 */
export class SyncStoreProductCostPrice1760000026000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE store_products sp
      SET "costPrice" = latest."costPrice"
      FROM (
        SELECT DISTINCT ON ("productId", "storeId")
          "productId", "storeId", "costPrice"
        FROM product_price_histories
        WHERE "deletedAt" IS NULL
        ORDER BY "productId", "storeId",
          "occurredAt" DESC, "createdAt" DESC, id DESC
      ) latest
      WHERE sp."productId" = latest."productId"
        AND sp."storeId" = latest."storeId"
        AND sp."costPrice" IS DISTINCT FROM latest."costPrice"
        AND EXISTS (
          SELECT 1 FROM product_price_histories base
          WHERE base."productId" = sp."productId"
            AND base."storeId" = sp."storeId"
            AND base."purchaseLineId" IS NULL
            AND base."deletedAt" IS NULL
        );
    `);
  }

  async down(): Promise<void> {
    // Giá vốn cũ là dữ liệu sai và không được lưu lại nên không hoàn tác.
  }
}
