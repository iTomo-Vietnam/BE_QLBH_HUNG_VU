import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateDeviceTokens1760000027000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE device_tokens (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        "tempId" uuid,
        note text,
        "creatorId" uuid,
        "creatorSnapshot" jsonb,
        "updaterId" uuid,
        "updaterSnapshot" jsonb,
        "deleterId" uuid,
        "deleterSnapshot" jsonb,
        "sortOrder" numeric(10,4) NOT NULL DEFAULT 10,
        "createdAt" timestamptz NOT NULL DEFAULT now(),
        "updatedAt" timestamptz DEFAULT now(),
        "deletedAt" timestamptz,
        "isDefault" boolean NOT NULL DEFAULT false,
        "userId" uuid NOT NULL,
        token text NOT NULL,
        platform varchar(20) NOT NULL DEFAULT 'web',
        "lastUsedAt" timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "FK_device_tokens_user" FOREIGN KEY ("userId")
          REFERENCES users(id) ON DELETE CASCADE
      );
      CREATE INDEX "IDX_device_tokens_userId" ON device_tokens ("userId");
      CREATE UNIQUE INDEX "UQ_device_tokens_token" ON device_tokens (token);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE device_tokens`);
  }
}
