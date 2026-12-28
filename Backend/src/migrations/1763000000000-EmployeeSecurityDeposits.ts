import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Security held back from salary, per employee: the security deducted before payroll ran in the
 * system ("previous security") and what has been paid back when the employee leaves. Security
 * deducted through payroll is still read from payroll_entries.
 */
export class EmployeeSecurityDeposits1763000000000 implements MigrationInterface {
  name = 'EmployeeSecurityDeposits1763000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "employee_security_deposits" (
        "id" SERIAL NOT NULL,
        "employee_id" integer NOT NULL,
        "previous_amount" numeric(12,2) NOT NULL DEFAULT 0,
        "notes" text,
        "paid_back_amount" numeric(12,2) NOT NULL DEFAULT 0,
        "paid_back_month" character varying(7),
        "paid_back_at" TIMESTAMP,
        "updated_by_id" integer,
        "created_at" TIMESTAMP NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_employee_security_deposits_id" PRIMARY KEY ("id"),
        CONSTRAINT "CHK_employee_security_previous" CHECK ("previous_amount" >= 0),
        CONSTRAINT "CHK_employee_security_paid_back" CHECK ("paid_back_amount" >= 0),
        CONSTRAINT "CHK_employee_security_month"
          CHECK ("paid_back_month" IS NULL OR "paid_back_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        CONSTRAINT "FK_employee_security_employee" FOREIGN KEY ("employee_id")
          REFERENCES "users"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_employee_security_updated_by" FOREIGN KEY ("updated_by_id")
          REFERENCES "users"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_employee_security_employee" ON "employee_security_deposits" ("employee_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."UQ_employee_security_employee"`);
    await queryRunner.query(`DROP TABLE "employee_security_deposits"`);
  }
}
