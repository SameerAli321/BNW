import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Non-taxable deduction: an amount taken off the salary after tax (it does not lower the taxable
 * salary). Kept on the payroll sheet row and copied onto each generated slip.
 */
export class NonTaxableDeduction1763100000000 implements MigrationInterface {
  name = 'NonTaxableDeduction1763100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payroll_entries" ADD "non_taxable_deduction" numeric(12,2) NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(
      `ALTER TABLE "salary_slips" ADD "non_taxable_deduction" numeric(12,2) NOT NULL DEFAULT 0`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "salary_slips" DROP COLUMN "non_taxable_deduction"`);
    await queryRunner.query(`ALTER TABLE "payroll_entries" DROP COLUMN "non_taxable_deduction"`);
  }
}
