import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOrderPackingAndCostChange1760000025000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE orders_status_enum ADD VALUE IF NOT EXISTS 'pending_packing' BEFORE 'draft'`,
    );
    await queryRunner.query(`
      ALTER TABLE orders
        ADD COLUMN "packerId" uuid,
        ADD COLUMN "packerSnapshot" jsonb,
        ADD COLUMN "packedAt" timestamptz,
        ADD CONSTRAINT "FK_orders_packer" FOREIGN KEY ("packerId")
          REFERENCES users(id) ON DELETE SET NULL;

      ALTER TABLE order_lines
        ADD COLUMN "isCostPriceChanged" boolean NOT NULL DEFAULT false,
        ADD COLUMN "costPriceBefore" numeric(15,2);

      UPDATE order_lines ol
      SET "isCostPriceChanged" = true,
          "costPriceBefore" = h."costPrice" - h."deltaCostPrice"
      FROM product_price_histories h
      WHERE h."purchaseLineId" = ol.id AND h."deletedAt" IS NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // PostgreSQL không xóa được giá trị enum: giữ 'pending_packing' trong kiểu
    // dữ liệu và đưa các đơn chờ soạn về nháp.
    await queryRunner.query(`
      UPDATE orders SET status = 'draft' WHERE status::text = 'pending_packing';
      ALTER TABLE order_lines
        DROP COLUMN "isCostPriceChanged",
        DROP COLUMN "costPriceBefore";
      ALTER TABLE orders
        DROP CONSTRAINT "FK_orders_packer",
        DROP COLUMN "packerId",
        DROP COLUMN "packerSnapshot",
        DROP COLUMN "packedAt";
    `);
  }
}
