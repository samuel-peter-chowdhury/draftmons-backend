import { MigrationInterface, QueryRunner } from "typeorm";

export class AddTeamShowdownUsername1797811712087 implements MigrationInterface {
    name = 'AddTeamShowdownUsername1797811712087'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "team" ADD "showdown_username" character varying(18)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "team" DROP COLUMN "showdown_username"`);
    }

}
