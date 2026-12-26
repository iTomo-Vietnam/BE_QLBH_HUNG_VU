import { MigrationInterface, QueryRunner } from "typeorm";

export class AddOrderLineVat1760000023000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "orders" ADD COLUMN "vatMode" varchar NOT NULL DEFAULT 'order'`);
    await queryRunner.query(`ALTER TABLE "order_lines"
      ADD COLUMN "taxRate" numeric(15,2) NOT NULL DEFAULT 0,
      ADD COLUMN "discountAmount" numeric(15,2) NOT NULL DEFAULT 0,
      ADD COLUMN "taxAmount" numeric(15,2) NOT NULL DEFAULT 0`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "order_lines"
      DROP COLUMN "taxAmount", DROP COLUMN "discountAmount", DROP COLUMN "taxRate"`);
    await queryRunner.query(`ALTER TABLE "orders" DROP COLUMN "vatMode"`);
  }
}
