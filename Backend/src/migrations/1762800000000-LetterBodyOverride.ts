import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * HR can rewrite a single letter's wording before the CEO signs it (client request, Dec 2026).
 * `body_html` holds that letter's own text; null means the letter uses its template's body.
 */
export class LetterBodyOverride1762800000000 implements MigrationInterface {
  name = 'LetterBodyOverride1762800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "letters" ADD COLUMN IF NOT EXISTS "body_html" text`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "letters" DROP COLUMN IF EXISTS "body_html"`);
  }
}
