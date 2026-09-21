import { MigrationInterface, QueryRunner } from "typeorm";

export class NormalizeInventoryTransactions1760000021000
  implements MigrationInterface
{
  name = "NormalizeInventoryTransactions1760000021000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "inventory_transactions"
      SET
        "quantity" = ABS("quantity"),
        "amount" = ABS("amount")
      WHERE "quantity" < 0 OR "amount" < 0
    `);

    await queryRunner.query(`
      DELETE FROM "inventory_transactions"
      WHERE "refType" = 'product_price_update'
        AND COALESCE("amount", 0) = 0
    `);
  }

  async down(): Promise<void> {
    // The normalized representation is intentionally irreversible.
  }
}
