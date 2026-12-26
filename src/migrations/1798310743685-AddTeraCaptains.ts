import { MigrationInterface, QueryRunner } from "typeorm";

export class AddTeraCaptains1798310743685 implements MigrationInterface {
    name = 'AddTeraCaptains1798310743685'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "season_pokemon_team_tera_types" ("season_pokemon_team_id" integer NOT NULL, "pokemon_type_id" integer NOT NULL, CONSTRAINT "PK_3fe919a4cd56cf1db6659123b03" PRIMARY KEY ("season_pokemon_team_id", "pokemon_type_id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_298423c8abd32c9e2c85bfce60" ON "season_pokemon_team_tera_types" ("season_pokemon_team_id") `);
        await queryRunner.query(`CREATE INDEX "IDX_7d937a7e3d56a67aff23d8f79f" ON "season_pokemon_team_tera_types" ("pokemon_type_id") `);
        await queryRunner.query(`CREATE TABLE "season_tera_banned_types" ("season_id" integer NOT NULL, "pokemon_type_id" integer NOT NULL, CONSTRAINT "PK_2ddaa9d1adcdc99939e60c4e063" PRIMARY KEY ("season_id", "pokemon_type_id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_a5285afcd10bb2c4fb6fe1add9" ON "season_tera_banned_types" ("season_id") `);
        await queryRunner.query(`CREATE INDEX "IDX_83d0150f41789939f410ccbb10" ON "season_tera_banned_types" ("pokemon_type_id") `);
        await queryRunner.query(`ALTER TABLE "pokemon_type" ADD "is_tera_only" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team" ADD "is_tera_captain" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`CREATE TYPE "public"."season_pokemon_tera_eligibility_enum" AS ENUM('DEFAULT', 'ALLOWED', 'BANNED')`);
        await queryRunner.query(`ALTER TABLE "season_pokemon" ADD "tera_eligibility" "public"."season_pokemon_tera_eligibility_enum" NOT NULL DEFAULT 'DEFAULT'`);
        await queryRunner.query(`ALTER TABLE "season_pokemon" ADD "tera_point_value" integer`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_enabled" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`CREATE TYPE "public"."season_tera_eligibility_mode_enum" AS ENUM('OPEN', 'MAX_POINTS', 'CUSTOM_LIST')`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_eligibility_mode" "public"."season_tera_eligibility_mode_enum" NOT NULL DEFAULT 'OPEN'`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_max_point_value" integer`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_max_captains" integer`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_max_types_per_captain" integer DEFAULT '1'`);
        await queryRunner.query(`CREATE TYPE "public"."season_tera_cost_mode_enum" AS ENUM('NONE', 'MULTIPLIER', 'FLAT_ADD')`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_cost_mode" "public"."season_tera_cost_mode_enum" NOT NULL DEFAULT 'NONE'`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_cost_value" numeric(6,2)`);
        await queryRunner.query(`ALTER TABLE "season" ADD "tera_extra_type_cost" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team_tera_types" ADD CONSTRAINT "FK_298423c8abd32c9e2c85bfce607" FOREIGN KEY ("season_pokemon_team_id") REFERENCES "season_pokemon_team"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team_tera_types" ADD CONSTRAINT "FK_7d937a7e3d56a67aff23d8f79f3" FOREIGN KEY ("pokemon_type_id") REFERENCES "pokemon_type"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "season_tera_banned_types" ADD CONSTRAINT "FK_a5285afcd10bb2c4fb6fe1add90" FOREIGN KEY ("season_id") REFERENCES "season"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        await queryRunner.query(`ALTER TABLE "season_tera_banned_types" ADD CONSTRAINT "FK_83d0150f41789939f410ccbb107" FOREIGN KEY ("pokemon_type_id") REFERENCES "pokemon_type"("id") ON DELETE CASCADE ON UPDATE CASCADE`);
        // Stellar: a tera-only type, hidden from the default pokemon-type list.
        await queryRunner.query(`INSERT INTO "pokemon_type" ("name", "color", "is_tera_only") VALUES ('Stellar', '#40b5a5', true)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DELETE FROM "pokemon_type" WHERE "name" = 'Stellar' AND "is_tera_only" = true`);
        await queryRunner.query(`ALTER TABLE "season_tera_banned_types" DROP CONSTRAINT "FK_83d0150f41789939f410ccbb107"`);
        await queryRunner.query(`ALTER TABLE "season_tera_banned_types" DROP CONSTRAINT "FK_a5285afcd10bb2c4fb6fe1add90"`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team_tera_types" DROP CONSTRAINT "FK_7d937a7e3d56a67aff23d8f79f3"`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team_tera_types" DROP CONSTRAINT "FK_298423c8abd32c9e2c85bfce607"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_extra_type_cost"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_cost_value"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_cost_mode"`);
        await queryRunner.query(`DROP TYPE "public"."season_tera_cost_mode_enum"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_max_types_per_captain"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_max_captains"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_max_point_value"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_eligibility_mode"`);
        await queryRunner.query(`DROP TYPE "public"."season_tera_eligibility_mode_enum"`);
        await queryRunner.query(`ALTER TABLE "season" DROP COLUMN "tera_enabled"`);
        await queryRunner.query(`ALTER TABLE "season_pokemon" DROP COLUMN "tera_point_value"`);
        await queryRunner.query(`ALTER TABLE "season_pokemon" DROP COLUMN "tera_eligibility"`);
        await queryRunner.query(`DROP TYPE "public"."season_pokemon_tera_eligibility_enum"`);
        await queryRunner.query(`ALTER TABLE "season_pokemon_team" DROP COLUMN "is_tera_captain"`);
        await queryRunner.query(`ALTER TABLE "pokemon_type" DROP COLUMN "is_tera_only"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_83d0150f41789939f410ccbb10"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a5285afcd10bb2c4fb6fe1add9"`);
        await queryRunner.query(`DROP TABLE "season_tera_banned_types"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_7d937a7e3d56a67aff23d8f79f"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_298423c8abd32c9e2c85bfce60"`);
        await queryRunner.query(`DROP TABLE "season_pokemon_team_tera_types"`);
    }

}
