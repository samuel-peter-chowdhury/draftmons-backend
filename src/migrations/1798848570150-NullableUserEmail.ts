import { MigrationInterface, QueryRunner } from "typeorm";

export class NullableUserEmail1798848570150 implements MigrationInterface {
    name = 'NullableUserEmail1798848570150'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL`);
        // The old Google strategy stored '' when Google returned no email; make those NULL.
        await queryRunner.query(`UPDATE "user" SET "email" = NULL WHERE "email" = ''`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        // Caveat: email is unique, so this only succeeds while at most one user has a NULL email.
        await queryRunner.query(`UPDATE "user" SET "email" = '' WHERE "email" IS NULL`);
        await queryRunner.query(`ALTER TABLE "user" ALTER COLUMN "email" SET NOT NULL`);
    }

}
