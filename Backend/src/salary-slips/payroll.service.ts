import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { Brackets, DataSource, In, IsNull, Repository } from 'typeorm';
import { User } from '../entities/user.entity';
import { EmployeeProfile } from '../entities/employee-profile.entity';
import { SalarySlip } from '../entities/salary-slip.entity';
import { SalarySlipEmailStatus, SecurityDeductionMode } from '../common/enums/salary-slip.enum';
import { RoleName } from '../common/enums/role.enum';
import { UserStatus } from '../common/enums/user-status.enum';
import { JwtUserPayload } from '../common/decorators/current-user.decorator';
import { AuditLogService } from '../audit-log/audit-log.service';
import {
  CreateSalarySlipDto,
  UpdatePayrollEntryDto,
  PayrollWorkingDaysDto,
} from './dto/salary-slip.dto';
import { LoanInstalment, LoansService } from './loans.service';
import { PayrollEntriesService, PayrollEntryInputs } from './payroll-entries.service';
import {
  canManageSalarySlips,
  canViewPayroll,
  SalarySlipDto,
  SalarySlipsService,
  slipReference,
} from './salary-slips.service';
import {
  calculatePayroll,
  daysInMonth,
  formatSalaryMonth,
  maskAccountNumber,
  PayrollTotals,
} from './salary-calc';

const fullName = (u: Pick<User, 'firstName' | 'lastName'>) => `${u.firstName} ${u.lastName}`.trim();
const paisa = (value: number) => Math.round(value * 100);

/** The cells the accountant may fill in — "Give accountants access to this box only". */
const ACCOUNTANT_FIELDS: (keyof UpdatePayrollEntryDto)[] = ['tax', 'paid'];

/** Only the accountant may enter these — not HR or Admin either. */
const ACCOUNTANT_ONLY_FIELDS: (keyof UpdatePayrollEntryDto)[] = ['tax'];

const isAccountant = (caller: JwtUserPayload) => caller.role === RoleName.PAYROLL;

// ---- Bank upload file ---------------------------------------------------
/** The company's salary account, debited for every transfer in the bank file. */
const COMPANY_ACCOUNT_NO = '263416796';
const SENDER_NAME = 'BNW Consultants (SMC-Private) Limited';
/** Header row exactly as in the bank's bulk-transfer template. */
const BANK_FILE_COLUMNS = [
  'Company Account No (Conventional)',
  'Customer Unique ID',
  'Remittance Type',
  'Sender Name',
  'Local Amount',
  'Beneficiary Name',
  'Beneficiary Account No',
  'Beneficiary Bank Code',
  'Beneficiary Bank Name',
  'BeneficiaryEmailId',
  'BeneficiaryPhoneNo',
  'Remarks',
  'UBP Consumer No',
  'UBP Company Code',
  'UBP Bill Nick',
];
/** Quotes a CSV cell only when it needs it (comma, quote or line break). */
const csvCell = (value: string) =>
  /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

export interface PayrollRowDto {
  employeeId: number;
  employeeName: string;
  /** "Staff ID" on the sheet — the employee code. */
  staffId: string | null;
  designation: string | null;
  departmentName: string | null;
  /** "Id Card Number" — CNIC from the employee's profile. */
  nationalId: string | null;
  bankName: string | null;
  bankAccountNumberMasked: string | null;
  employeeStatus: UserStatus;
  /** False until someone saves the row (or generates the slip) — the figures are the defaults. */
  saved: boolean;
  inputs: PayrollEntryInputs;
  loan: LoanInstalment | null;
  /** What comes off this month: the override if set, else the scheduled instalment. */
  loanDeduction: number;
  calc: PayrollTotals;
  slip: {
    id: number;
    reference: string;
    revision: number;
    netSalary: number;
    emailStatus: SalarySlipEmailStatus;
    createdAt: string;
  } | null;
  /** The row changed after the slip was generated — regenerate to bring the slip up to date. */
  slipOutdated: boolean;
}

type PayrollTotalsRow = Record<
  | 'grossSalary'
  | 'taxableSalary'
  | 'unpaidDeduction'
  | 'securityDeduction'
  | 'tax'
  | 'loanDeduction'
  | 'nonTaxableDeduction'
  | 'nonTaxableAddition'
  | 'taxableAddition'
  | 'netSalary'
  | 'paid'
  | 'balance',
  number
>;

/**
 * The monthly payroll sheet ("Payroll for IT"): one row per employee with the sheet's columns, the
 * same formulas (salary-calc.ts → calculatePayroll) and a totals row. HR / Admin fill in every cell
 * and generate each employee's slip from their row; the accountant (PAYROLL role) fills in Tax and
 * Paid only.
 */
@Injectable()
export class PayrollService {
  constructor(
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
    @InjectRepository(EmployeeProfile) private readonly profilesRepo: Repository<EmployeeProfile>,
    @InjectRepository(SalarySlip) private readonly slipsRepo: Repository<SalarySlip>,
    private readonly dataSource: DataSource,
    private readonly entries: PayrollEntriesService,
    private readonly loans: LoansService,
    private readonly slips: SalarySlipsService,
    private readonly auditLog: AuditLogService,
  ) {}

  /** Everyone employed during the month, plus anyone who already has a row or slip for it. */
  private async sheetEmployees(month: string, onlyId?: number): Promise<User[]> {
    const monthStart = `${month}-01`;
    const monthEnd = `${month}-${String(daysInMonth(month)).padStart(2, '0')}`;
    const qb = this.usersRepo
      .createQueryBuilder('user')
      .leftJoinAndSelect('user.department', 'department')
      .withDeleted()
      .where(
        new Brackets((b) =>
          b
            .where(
              new Brackets((employed) =>
                employed
                  .where('user.deletedAt IS NULL')
                  .andWhere('user.status = :active', { active: UserStatus.ACTIVE })
                  .andWhere('(user.joinDate IS NULL OR user.joinDate <= :monthEnd)', { monthEnd })
                  .andWhere('(user.leavingDate IS NULL OR user.leavingDate >= :monthStart)', {
                    monthStart,
                  }),
              ),
            )
            .orWhere(
              'user.id IN (SELECT e.employee_id FROM payroll_entries e WHERE e.salary_month = :month)',
              { month },
            )
            .orWhere(
              'user.id IN (SELECT s.employee_id FROM salary_slips s WHERE s.salary_month = :month AND s.superseded_at IS NULL)',
              { month },
            ),
        ),
      )
      .orderBy('user.employeeCode', 'ASC', 'NULLS LAST')
      .addOrderBy('user.firstName', 'ASC')
      .addOrderBy('user.lastName', 'ASC');
    if (onlyId) qb.andWhere('user.id = :onlyId', { onlyId });
    return qb.getMany();
  }

  private async buildRows(employees: User[], month: string): Promise<PayrollRowDto[]> {
    const ids = employees.map((e) => e.id);
    if (!ids.length) return [];
    const [inputs, loans, profiles, slips] = await Promise.all([
      this.entries.inputsFor(employees, month),
      this.loans.instalmentsFor(ids, month),
      this.profilesRepo.find({ where: { userId: In(ids) } }),
      this.slipsRepo.find({
        where: { employeeId: In(ids), salaryMonth: month, supersededAt: IsNull() },
      }),
    ]);
    const profileOf = new Map(profiles.map((p) => [p.userId, p]));
    const slipOf = new Map(slips.map((s) => [s.employeeId, s]));

    return employees.map((employee) => {
      const { inputs: row, entry } = inputs.get(employee.id)!;
      const loan = loans.get(employee.id) ?? null;
      const loanDeduction = row.loanOverride ?? loan?.amount ?? 0;
      const calc = calculatePayroll({ ...row, loanDeduction });
      const profile = profileOf.get(employee.id);
      const slip = slipOf.get(employee.id) ?? null;
      return {
        employeeId: employee.id,
        employeeName: fullName(employee),
        staffId: employee.employeeCode,
        designation: employee.designation,
        departmentName: employee.department?.name ?? null,
        nationalId: profile?.nationalId ?? null,
        bankName: profile?.bankName ?? null,
        bankAccountNumberMasked: maskAccountNumber(profile?.bankAccountNumber ?? null),
        employeeStatus: employee.deletedAt ? UserStatus.INACTIVE : employee.status,
        saved: !!entry,
        inputs: row,
        loan,
        loanDeduction,
        calc,
        slip: slip
          ? {
              id: slip.id,
              reference: slipReference(slip),
              revision: slip.revision,
              netSalary: slip.netSalary,
              emailStatus: slip.emailStatus,
              createdAt: slip.createdAt.toISOString(),
            }
          : null,
        slipOutdated:
          !!slip &&
          (paisa(slip.netSalary) !== paisa(calc.netSalary) ||
            paisa(slip.grossSalary) !== paisa(calc.totalEarnings) ||
            paisa(slip.totalDeductions) !== paisa(calc.totalDeductions)),
      };
    });
  }

  async getSheet(month: string, caller: JwtUserPayload) {
    this.assertCanView(caller);
    const rows = await this.buildRows(await this.sheetEmployees(month), month);
    const totals = rows.reduce<PayrollTotalsRow>(
      (sum, r) => {
        const add = (key: keyof PayrollTotalsRow, value: number) => {
          sum[key] = (paisa(sum[key]) + paisa(value)) / 100;
        };
        add('grossSalary', r.inputs.grossSalary);
        add('taxableSalary', r.calc.taxableSalary);
        add('unpaidDeduction', r.calc.unpaidDeduction);
        add('securityDeduction', r.calc.securityDeduction);
        add('tax', r.inputs.tax);
        add('loanDeduction', r.loanDeduction);
        add('nonTaxableDeduction', r.inputs.nonTaxableDeduction);
        add('nonTaxableAddition', r.inputs.nonTaxableAddition);
        add('taxableAddition', r.inputs.taxableAddition);
        add('netSalary', r.calc.netSalary);
        add('paid', r.inputs.paid);
        add('balance', r.calc.balance);
        return sum;
      },
      {
        grossSalary: 0,
        taxableSalary: 0,
        unpaidDeduction: 0,
        securityDeduction: 0,
        tax: 0,
        loanDeduction: 0,
        nonTaxableDeduction: 0,
        nonTaxableAddition: 0,
        taxableAddition: 0,
        netSalary: 0,
        paid: 0,
        balance: 0,
      },
    );
    return {
      month,
      monthLabel: formatSalaryMonth(month),
      workingDays: await this.entries.workingDaysFor(month),
      daysInMonth: daysInMonth(month),
      /** ALL = HR / Admin (every cell but Tax); TAX_AND_PAID = the accountant. */
      editable: canManageSalarySlips(caller) ? 'ALL' : 'TAX_AND_PAID',
      /** Tax is entered by the accountant only. */
      canEditTax: isAccountant(caller),
      rows,
      totals,
    };
  }

  /**
   * The month's salary sheet as Excel, in the "Payments through Banking Channel" layout HR keeps:
   * a two-line title (month, then the caption), a grouped header (Deductions / Additions over their
   * sub-columns), one row per employee with every figure from the payroll sheet, and a totals row.
   */
  async exportSheet(
    month: string,
    caller: JwtUserPayload,
  ): Promise<{ bytes: Buffer; filename: string }> {
    const sheet = await this.getSheet(month, caller);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'BNW OMS';
    const ws = workbook.addWorksheet(sheet.monthLabel, {
      views: [{ state: 'frozen', ySplit: 4, xSplit: 2 }],
    });

    const solid = (argb: string): ExcelJS.Fill => ({
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb },
    });
    const TITLE_FILL = solid('FF4FD65A');
    const HEADER_FILL = solid('FF8EE38F');
    const SUBHEADER_FILL = solid('FFC6EFCE');
    const NET_FILL = solid('FFC6EFCE');
    const BALANCE_FILL = solid('FFFFFF00');
    const TOTAL_FILL = solid('FFD9D9D9');
    const thin: ExcelJS.Border = { style: 'thin', color: { argb: 'FF000000' } };
    const border: Partial<ExcelJS.Borders> = { top: thin, left: thin, bottom: thin, right: thin };
    const AMOUNT = '_-* #,##0_-;-* #,##0_-;_-* "-"??_-;_-@_-';

    // A..O: Staff ID, Name, CNIC, Gross, Taxable, 5 deductions, 2 additions, Net, Paid, Balance.
    const widths = [10, 30, 18, 14, 14, 14, 14, 10, 15, 16, 20, 18, 12, 12, 12];
    widths.forEach((width, i) => (ws.getColumn(i + 1).width = width));
    const LAST_COL = 'O';

    // Rows 1–2: title.
    ws.mergeCells(`A1:${LAST_COL}1`);
    ws.mergeCells(`A2:${LAST_COL}2`);
    const [year, mon] = month.split('-').map(Number);
    const monthCell = ws.getCell('A1');
    monthCell.value = new Date(Date.UTC(year, mon - 1, 1));
    monthCell.numFmt = 'mmm-yy';
    ws.getCell('A2').value = 'Payments through Banking Channel';
    for (const r of [1, 2]) {
      const row = ws.getRow(r);
      row.height = 24;
      const cell = ws.getCell(`A${r}`);
      cell.font = { bold: true, size: 16 };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.fill = TITLE_FILL;
    }

    // Rows 3–4: grouped header. Single headers span both rows; groups split into sub-columns.
    const header3 = [
      'Staff ID',
      'Employee Name',
      'Id Card Number',
      'Gross Salary',
      'Taxable Salary',
      'Deductions',
      '',
      '',
      '',
      '',
      'Additions',
      '',
      'Net Salary',
      'Paid',
      'Balance',
    ];
    const header4 = [
      '',
      '',
      '',
      '',
      '',
      'Unpaid holidays',
      'Security Deduction',
      'Tax',
      'Loan Deduction',
      'Non taxable deduction',
      'Non taxable addition',
      'Taxable addition',
      '',
      '',
      '',
    ];
    ws.getRow(3).values = header3;
    ws.getRow(4).values = header4;
    for (const col of ['A', 'B', 'C', 'D', 'E', 'M', 'N', 'O']) ws.mergeCells(`${col}3:${col}4`);
    ws.mergeCells('F3:J3');
    ws.mergeCells('K3:L3');
    for (const r of [3, 4]) {
      const row = ws.getRow(r);
      row.height = r === 4 ? 30 : 20;
      row.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.font = { bold: true };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.fill = r === 4 && col >= 6 && col <= 12 ? SUBHEADER_FILL : HEADER_FILL;
        cell.border = border;
      });
    }

    // One row per employee.
    const first = 5;
    for (const row of sheet.rows) {
      const staffId =
        row.staffId && /^\d+$/.test(row.staffId) ? Number(row.staffId) : (row.staffId ?? '');
      const added = ws.addRow([
        staffId,
        row.employeeName,
        row.nationalId ?? '',
        row.inputs.grossSalary,
        row.calc.taxableSalary,
        row.calc.unpaidDeduction,
        row.calc.securityDeduction,
        row.inputs.tax,
        row.loanDeduction,
        row.inputs.nonTaxableDeduction,
        row.inputs.nonTaxableAddition,
        row.inputs.taxableAddition,
        row.calc.netSalary,
        row.inputs.paid,
        // Balance = Net − Paid, as a live formula so editing Paid in Excel updates it.
        null,
      ]);
      added.eachCell({ includeEmpty: true }, (cell, col) => {
        cell.border = border;
        if (col >= 4) cell.numFmt = AMOUNT;
        if (col === 1) cell.alignment = { horizontal: 'center' };
        if (col === 13) cell.fill = NET_FILL;
        if (col === 15) {
          cell.value = { formula: `M${added.number}-N${added.number}`, result: row.calc.balance };
          cell.fill = BALANCE_FILL;
        }
      });
    }
    const last = first + sheet.rows.length - 1;

    // Totals row: live SUM formulas (with cached results) over every amount column.
    const t = sheet.totals;
    const totalsByCol: Record<string, number> = {
      D: t.grossSalary,
      E: t.taxableSalary,
      F: t.unpaidDeduction,
      G: t.securityDeduction,
      H: t.tax,
      I: t.loanDeduction,
      J: t.nonTaxableDeduction,
      K: t.nonTaxableAddition,
      L: t.taxableAddition,
      M: t.netSalary,
      N: t.paid,
      O: t.balance,
    };
    const totalRow = ws.addRow([]);
    for (const [col, result] of Object.entries(totalsByCol)) {
      const cell = totalRow.getCell(col);
      cell.value = sheet.rows.length ? { formula: `SUM(${col}${first}:${col}${last})`, result } : 0;
    }
    totalRow.height = 20;
    for (let col = 1; col <= 15; col++) {
      const cell = totalRow.getCell(col);
      cell.fill = TOTAL_FILL;
      cell.border = border;
      cell.font = { bold: true };
      if (col >= 4) cell.numFmt = AMOUNT;
    }

    return {
      bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename: `Salaries-${month}.xlsx`,
    };
  }

  /**
   * The month's bank file (.xlsx): each employee's name and the salary to transfer (net salary),
   * with a total — the simple list sent to the bank.
   */
  async exportBankSalaryFile(
    month: string,
    caller: JwtUserPayload,
  ): Promise<{ bytes: Buffer; filename: string }> {
    const sheet = await this.getSheet(month, caller);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'BNW OMS';
    const ws = workbook.addWorksheet(sheet.monthLabel);
    ws.columns = [
      { header: 'Employee Name', key: 'name', width: 36 },
      { header: 'Salary', key: 'salary', width: 18, style: { numFmt: '#,##0' } },
    ];
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8EE38F' } };
      cell.alignment = { horizontal: 'center' };
    });
    for (const row of sheet.rows) ws.addRow({ name: row.employeeName, salary: row.calc.netSalary });
    const total = ws.addRow({
      name: 'Total',
      salary: sheet.rows.length
        ? { formula: `SUM(B2:B${sheet.rows.length + 1})`, result: sheet.totals.netSalary }
        : 0,
    });
    total.font = { bold: true };
    this.auditLog.log({
      actorId: caller.sub,
      action: 'PAYROLL_BANK_SALARY_FILE_EXPORTED',
      entity: 'payroll_entry',
      entityId: null,
      after: { month, rows: sheet.rows.length },
    });
    return {
      bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename: `Bank-File-${month}.xlsx`,
    };
  }

  /**
   * The month's bank upload file (.csv), in the column layout the bank's bulk-transfer template
   * uses: one row per employee with their staff ID, net salary and full bank account details.
   * Remittance Type and Beneficiary Bank Code are left blank for HR to fill in before uploading
   * (the system stores bank names, not bank codes); the UBP (bill payment) columns aren't used.
   */
  async exportBankFile(
    month: string,
    caller: JwtUserPayload,
  ): Promise<{ bytes: Buffer; filename: string }> {
    this.assertCanView(caller);
    const employees = await this.sheetEmployees(month);
    const rows = await this.buildRows(employees, month);
    const profiles = employees.length
      ? await this.profilesRepo.find({ where: { userId: In(employees.map((e) => e.id)) } })
      : [];
    const profileOf = new Map(profiles.map((p) => [p.userId, p]));
    const employeeOf = new Map(employees.map((e) => [e.id, e]));
    const remarks = `Salary ${formatSalaryMonth(month)}`;

    const lines = [BANK_FILE_COLUMNS];
    for (const row of rows) {
      const profile = profileOf.get(row.employeeId);
      lines.push([
        COMPANY_ACCOUNT_NO,
        row.staffId ?? '',
        '', // Remittance Type — HR fills in FT / IBFT
        SENDER_NAME,
        row.calc.netSalary.toFixed(2),
        row.employeeName,
        profile?.bankAccountNumber?.replace(/\s+/g, '') ?? '',
        '', // Beneficiary Bank Code — not stored in the system
        profile?.bankName ?? '',
        employeeOf.get(row.employeeId)?.email ?? '',
        profile?.phone ?? '',
        remarks,
        '',
        '',
        '',
      ]);
    }
    const csv = lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n') + '\r\n';

    this.auditLog.log({
      actorId: caller.sub,
      action: 'PAYROLL_BANK_FILE_EXPORTED',
      entity: 'payroll_entry',
      entityId: null,
      after: { month, rows: rows.length },
    });
    return { bytes: Buffer.from(csv, 'utf8'), filename: `Bank-Transfer-${month}.csv` };
  }

  private async row(employeeId: number, month: string): Promise<PayrollRowDto> {
    const [employee] = await this.sheetEmployees(month, employeeId);
    if (!employee) {
      // Not on this month's sheet (joined later / left earlier) — still allow it if they exist.
      const user = await this.usersRepo.findOne({
        where: { id: employeeId },
        relations: ['department'],
      });
      if (!user) throw new NotFoundException('Employee not found');
      return (await this.buildRows([user], month))[0];
    }
    return (await this.buildRows([employee], month))[0];
  }

  /** Save the cells that changed on one row. */
  async updateEntry(employeeId: number, dto: UpdatePayrollEntryDto, caller: JwtUserPayload) {
    this.assertCanView(caller);
    const { month, ...cells } = dto;
    const changed = (Object.keys(cells) as (keyof typeof cells)[]).filter(
      (key) => cells[key] !== undefined,
    );
    if (!changed.length) return this.row(employeeId, month);
    if (!isAccountant(caller) && changed.some((key) => ACCOUNTANT_ONLY_FIELDS.includes(key))) {
      throw new ForbiddenException(
        'Only the Internal Payroll Team can enter Tax on the payroll sheet',
      );
    }
    if (!canManageSalarySlips(caller)) {
      const blocked = changed.filter((key) => !ACCOUNTANT_FIELDS.includes(key));
      if (blocked.length) {
        throw new ForbiddenException(
          'The Internal Payroll Team can only fill in Tax and Paid on the payroll sheet',
        );
      }
    }

    const current = await this.row(employeeId, month);
    const next: PayrollEntryInputs = { ...current.inputs };
    for (const key of changed) {
      const value = cells[key];
      if (key === 'securityMode') next.securityMode = value as SecurityDeductionMode;
      else if (key === 'loanOverride') next.loanOverride = value === null ? null : Number(value);
      else (next[key] as number) = Number(value);
    }
    if (next.securityMode !== SecurityDeductionMode.MANUAL) next.securityAmount = 0;
    if (next.workingDays > daysInMonth(month)) {
      throw new BadRequestException(
        `${formatSalaryMonth(month)} only has ${daysInMonth(month)} days`,
      );
    }
    if (next.unpaidDays > next.workingDays) {
      throw new BadRequestException('Unpaid holidays cannot be more than the working days');
    }
    if (next.loanOverride !== null) {
      this.loans.assertLoanDeduction(next.loanOverride, current.loan, current.employeeName);
    }

    await this.entries.upsert(employeeId, month, next, caller.sub);
    this.auditLog.log({
      actorId: caller.sub,
      action: 'PAYROLL_ENTRY_UPDATED',
      entity: 'payroll_entry',
      entityId: employeeId,
      before: Object.fromEntries(
        changed.map((key) => [key, current.inputs[key as keyof PayrollEntryInputs]]),
      ),
      after: {
        month,
        ...Object.fromEntries(changed.map((key) => [key, next[key as keyof PayrollEntryInputs]])),
      },
    });
    return this.row(employeeId, month);
  }

  /** Apply the month's working days to every row on the sheet. */
  async setWorkingDays(dto: PayrollWorkingDaysDto, caller: JwtUserPayload) {
    this.assertCanManage(caller);
    if (dto.workingDays > daysInMonth(dto.month)) {
      throw new BadRequestException(
        `${formatSalaryMonth(dto.month)} only has ${daysInMonth(dto.month)} days`,
      );
    }
    const rows = await this.buildRows(await this.sheetEmployees(dto.month), dto.month);
    const tooMany = rows.filter((r) => r.inputs.unpaidDays > dto.workingDays);
    if (tooMany.length) {
      throw new BadRequestException(
        `Unpaid holidays would be more than ${dto.workingDays} working days for ${tooMany
          .map((r) => r.employeeName)
          .join(', ')}`,
      );
    }
    await this.dataSource.transaction(async (manager) => {
      for (const r of rows) {
        await this.entries.upsert(
          r.employeeId,
          dto.month,
          { ...r.inputs, workingDays: dto.workingDays },
          caller.sub,
          manager,
        );
      }
    });
    this.auditLog.log({
      actorId: caller.sub,
      action: 'PAYROLL_WORKING_DAYS_SET',
      entity: 'payroll_entry',
      entityId: null,
      after: { month: dto.month, workingDays: dto.workingDays, rows: rows.length },
    });
    return this.getSheet(dto.month, caller);
  }

  /** Generate (or regenerate) the employee's salary slip from their row. */
  async generate(
    employeeId: number,
    month: string,
    regenerate: boolean | undefined,
    caller: JwtUserPayload,
  ): Promise<SalarySlipDto> {
    this.assertCanManage(caller);
    const { inputs } = await this.row(employeeId, month);
    const dto: CreateSalarySlipDto = Object.assign(new CreateSalarySlipDto(), {
      employeeId,
      salaryMonth: month,
      basicSalary: inputs.grossSalary,
      workingDays: inputs.workingDays,
      unpaidDays: inputs.unpaidDays,
      securityMode: inputs.securityMode,
      securityAmount: inputs.securityAmount,
      loanDeduction: inputs.loanOverride ?? undefined,
      nonTaxableDeduction: inputs.nonTaxableDeduction,
      nonTaxableAddition: inputs.nonTaxableAddition,
      taxableAddition: inputs.taxableAddition,
      regenerate,
    });
    return this.slips.create(dto, caller);
  }

  private assertCanView(caller: JwtUserPayload) {
    if (!canViewPayroll(caller)) {
      throw new ForbiddenException(
        'Only HR, Admin or the Internal Payroll Team can open the payroll sheet',
      );
    }
  }

  private assertCanManage(caller: JwtUserPayload) {
    if (!canManageSalarySlips(caller)) {
      throw new ForbiddenException('Only HR or Admin can do this');
    }
  }
}
