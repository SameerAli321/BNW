import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Drops the Probation End Date, Registered Office, Head Office and Legal Advisors rows from the
 * Contract of Employment details table, and the three office/advisor fields from its form. The
 * probation end date stays a field because section 4 (PROBATION) still quotes it. Rows are removed
 * by exact match, so a body an admin has rewritten is only changed where those rows still appear.
 */
const REMOVED_ROWS = [
  '<tr><th>Probation End Date</th><td>{{probationEndDate}}</td></tr>',
  '<tr><th>Registered Office</th><td>{{registeredOffice}}</td></tr>',
  '<tr><th>Head Office</th><td>{{headOffice}}</td></tr>',
  '<tr><th>Legal Advisors</th><td>{{legalAdvisors}}</td></tr>',
];
const REMOVED_FIELDS = ['registeredOffice', 'headOffice', 'legalAdvisors'];

export class ContractDetailsTrim1762900000000 implements MigrationInterface {
  name = 'ContractDetailsTrim1762900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const row of REMOVED_ROWS) {
      await queryRunner.query(
        `UPDATE "letter_templates"
         SET "body_html" = REPLACE("body_html", $1, ''), "updated_at" = now()
         WHERE "type" = 'CONTRACT' AND POSITION($1 IN "body_html") > 0`,
        [row],
      );
    }
    await queryRunner.query(
      `UPDATE "letter_templates"
       SET "fields_schema" = COALESCE(
         (SELECT jsonb_agg(f) FROM jsonb_array_elements("fields_schema") f
          WHERE NOT (f->>'key' = ANY($1::text[]))),
         '[]'::jsonb)
       WHERE "type" = 'CONTRACT'`,
      [REMOVED_FIELDS],
    );
  }

  public async down(): Promise<void> {
    // Content-only change; the removed rows aren't worth restoring.
  }
}
