import { MigrationInterface, QueryRunner } from "typeorm";

export class AddIncomeExpensePaymentParty1760000024000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TYPE income_expenses_payment_party_type AS ENUM ('customer', 'supplier', 'employee', 'other');
      ALTER TABLE income_expenses
        ADD COLUMN "paymentPartyType" income_expenses_payment_party_type NOT NULL DEFAULT 'other',
        ADD COLUMN "affectsDebt" boolean NOT NULL DEFAULT false,
        ADD COLUMN "paymentEmployeeId" uuid,
        ADD COLUMN "payerName" varchar(255),
        ADD CONSTRAINT "FK_income_expenses_payment_employee" FOREIGN KEY ("paymentEmployeeId")
          REFERENCES users(id) ON DELETE SET NULL;
      UPDATE income_expenses ie
      SET "paymentPartyType" = p.type::text::income_expenses_payment_party_type,
          "affectsDebt" = true
      FROM partners p
      WHERE ie."partnerId" = p.id AND p.type IN ('customer', 'supplier');

      UPDATE debt_transactions dt SET type = 'in'
      FROM income_expenses ie
      WHERE dt."refId" = ie.id AND dt."deletedAt" IS NULL AND dt."refType" IN ('income', 'expense')
        AND dt.type = 'out'
        AND ((ie."paymentPartyType" = 'customer' AND ie.type = 'EXPENSE')
          OR (ie."paymentPartyType" = 'supplier' AND ie.type = 'INCOME'));

      UPDATE debt_transactions dt SET "deletedAt" = TIMESTAMPTZ '2025-10-09 08:53:44+00'
      FROM income_expenses ie
      WHERE dt."refId" = ie.id AND dt."deletedAt" IS NULL AND dt."refType" IN ('income', 'expense')
        AND NOT ie."affectsDebt";
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE debt_transactions dt SET type = 'out'
      FROM income_expenses ie
      WHERE dt."refId" = ie.id AND dt."deletedAt" IS NULL AND dt."refType" IN ('income', 'expense')
        AND dt.type = 'in'
        AND ((ie."paymentPartyType" = 'customer' AND ie.type = 'EXPENSE')
          OR (ie."paymentPartyType" = 'supplier' AND ie.type = 'INCOME'));

      UPDATE debt_transactions SET "deletedAt" = NULL
      WHERE "refType" IN ('income', 'expense') AND "deletedAt" = TIMESTAMPTZ '2025-10-09 08:53:44+00';

      ALTER TABLE income_expenses
        DROP CONSTRAINT "FK_income_expenses_payment_employee",
        DROP COLUMN "paymentPartyType",
        DROP COLUMN "affectsDebt",
        DROP COLUMN "paymentEmployeeId",
        DROP COLUMN "payerName";
      DROP TYPE income_expenses_payment_party_type;
    `);
  }
}
