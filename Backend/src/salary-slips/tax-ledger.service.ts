import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { Between, In, Repository } from 'typeorm';
import { PayrollEntry } from '../entities/payroll-entry.entity';
import { EmployeeProfile } from '../entities/employee-profile.entity';
import { User } from '../entities/user.entity';
import { JwtUserPayload } from '../common/decorators/current-user.decorator';
import { canViewPayroll } from './salary-slips.service';
import { pickInputs } from './payroll-entries.service';
import { calculatePayroll, formatSalaryMonth } from './salary-calc';

const fullName = (u: Pick<User, 'firstName' | 'lastName'>) => `${u.firstName} ${u.lastName}`.trim();
const MONEY = '#,##0.00';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** One saved payroll row, as the tax ledger shows it. */
type LedgerRow = {
  month: string;
  employeeId: number;
  employeeName: string;
  staffId: string | null;
  nationalId: string | null;
  designation: string | null;
  departmentName: string | null;
  grossSalary: number;
  unpaidDeduction: number;
  securityDeduction: number;
  taxableAddition: number;
  nonTaxableAddition: number;
  nonTaxableDeduction: number;
  taxableSalary: number;
  tax: number;
};

export type LedgerFile = { bytes: Buffer; filename: string; contentType: string };

/**
 * Pakistan's tax year runs July–June and is named after the year it ends in:
 * tax year 2027 = July 2026 … June 2027.
 */
export function taxYearMonths(taxYear: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((6 + i) % 12) + 1; // 7..12, 1..6
    const y = m >= 7 ? taxYear - 1 : taxYear;
    return `${y}-${String(m).padStart(2, '0')}`;
  });
}

const taxYearLabel = (taxYear: number) =>
  `Tax year ${taxYear} (July ${taxYear - 1} – June ${taxYear})`;

/** Sheet names: max 31 chars, none of : \ / ? * [ ] */
const sheetName = (name: string) => name.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31);

/**
 * Tax ledger exports, built from the saved payroll sheet rows — the figures the accountant entered,
 * not the defaults a month starts from. Taxable salary uses the payroll formula (salary-calc.ts).
 *   - monthly: every employee for one month
 *   - annual:  a tax year — month-by-month summary, employee × month matrix, and each month's detail
 *   - employee: one employee's tax year, month by month with running totals
 */
@Injectable()
export class TaxLedgerService {
  constructor(
    @InjectRepository(PayrollEntry) private readonly entriesRepo: Repository<PayrollEntry>,
    @InjectRepository(EmployeeProfile) private readonly profilesRepo: Repository<EmployeeProfile>,
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
  ) {}

  private async rows(months: string[], employeeId?: number): Promise<LedgerRow[]> {
    const entries = await this.entriesRepo.find({
      where: {
        salaryMonth: Between(months[0], months[months.length - 1]),
        ...(employeeId ? { employeeId } : {}),
      },
      relations: { employee: { department: true } },
      withDeleted: true,
    });
    const ids = [...new Set(entries.map((e) => e.employeeId))];
    const profiles = ids.length ? await this.profilesRepo.find({ where: { userId: In(ids) } }) : [];
    const cnicOf = new Map(profiles.map((p) => [p.userId, p.nationalId]));

    return entries
      .map((entry) => {
        // Loan only affects net salary, which the ledger doesn't show.
        const calc = calculatePayroll({ ...pickInputs(entry), loanDeduction: 0 });
        const employee = entry.employee;
        return {
          month: entry.salaryMonth,
          employeeId: entry.employeeId,
          employeeName: employee ? fullName(employee) : `Employee #${entry.employeeId}`,
          staffId: employee?.employeeCode ?? null,
          nationalId: cnicOf.get(entry.employeeId) ?? null,
          designation: employee?.designation ?? null,
          departmentName: employee?.department?.name ?? null,
          grossSalary: entry.grossSalary,
          unpaidDeduction: calc.unpaidDeduction,
          securityDeduction: calc.securityDeduction,
          taxableAddition: entry.taxableAddition,
          nonTaxableAddition: entry.nonTaxableAddition,
          nonTaxableDeduction: entry.nonTaxableDeduction,
          taxableSalary: calc.taxableSalary,
          tax: entry.tax,
        };
      })
      .sort(
        (a, b) =>
          a.month.localeCompare(b.month) ||
          (a.staffId ?? '￿').localeCompare(b.staffId ?? '￿') ||
          a.employeeName.localeCompare(b.employeeName),
      );
  }

  /** Every employee's tax for one month. */
  async monthly(month: string, caller: JwtUserPayload): Promise<LedgerFile> {
    this.assertCanView(caller);
    const rows = await this.rows([month]);
    const workbook = this.workbook();
    this.addMonthSheet(workbook, rows, formatSalaryMonth(month));
    return this.file(workbook, `Tax-Ledger-${month}.xlsx`);
  }

  /** A whole tax year for every employee: summary, employee × month matrix, and each month. */
  async annual(taxYear: number, caller: JwtUserPayload): Promise<LedgerFile> {
    this.assertCanView(caller);
    const months = taxYearMonths(taxYear);
    const rows = await this.rows(months);
    const workbook = this.workbook();

    // 1. Month-by-month totals.
    const summary = workbook.addWorksheet('Monthly summary');
    this.title(summary, `Tax ledger — ${taxYearLabel(taxYear)}`, 6);
    summary.addRow([]);
    const sHead = summary.addRow([
      'Month',
      'Employees',
      'Gross salary',
      'Taxable salary',
      'Tax deducted',
      'Cumulative tax',
    ]);
    this.header(sHead);
    const sFirst = sHead.number + 1;
    months.forEach((month, i) => {
      const inMonth = rows.filter((r) => r.month === month);
      const r = sFirst + i;
      summary.addRow([
        formatSalaryMonth(month),
        inMonth.length,
        this.sum(inMonth, 'grossSalary'),
        this.sum(inMonth, 'taxableSalary'),
        this.sum(inMonth, 'tax'),
        { formula: i === 0 ? `E${r}` : `F${r - 1}+E${r}` },
      ]);
    });
    const sLast = sFirst + months.length - 1;
    this.totalRow(summary, ['Total', '', `C`, `D`, `E`, ''], sFirst, sLast);
    this.widths(summary, [18, 12, 18, 18, 18, 18]);
    this.money(summary, [3, 4, 5, 6], sFirst);

    // 2. Employee × month matrix of tax deducted.
    const matrix = workbook.addWorksheet('Employee annual');
    this.title(matrix, `Tax deducted per employee — ${taxYearLabel(taxYear)}`, 18);
    matrix.addRow([]);
    const mHead = matrix.addRow([
      'Staff ID',
      'Employee',
      'CNIC',
      'Department',
      ...months.map((m) => formatSalaryMonth(m).replace(/^(\w{3})\w*/, '$1')),
      'Taxable salary',
      'Total tax',
    ]);
    this.header(mHead);
    const mFirst = mHead.number + 1;
    const employees = this.employeesOf(rows);
    const firstMonthCol = 5;
    const lastMonthCol = firstMonthCol + 11;
    employees.forEach((employee, i) => {
      const mine = rows.filter((r) => r.employeeId === employee.employeeId);
      const r = mFirst + i;
      matrix.addRow([
        employee.staffId ?? '',
        employee.employeeName,
        employee.nationalId ?? '',
        employee.departmentName ?? '',
        ...months.map((m) => mine.find((x) => x.month === m)?.tax ?? null),
        this.sum(mine, 'taxableSalary'),
        { formula: `SUM(${col(firstMonthCol)}${r}:${col(lastMonthCol)}${r})` },
      ]);
    });
    if (employees.length) {
      const mLast = mFirst + employees.length - 1;
      const letters = Array.from({ length: 14 }, (_, k) => col(firstMonthCol + k));
      this.totalRow(matrix, ['', 'Total', '', '', ...letters], mFirst, mLast);
    }
    this.widths(matrix, [12, 28, 18, 18, ...Array(12).fill(13), 16, 16]);
    this.money(
      matrix,
      Array.from({ length: 14 }, (_, k) => firstMonthCol + k),
      mFirst,
    );
    matrix.views = [{ state: 'frozen', xSplit: 2, ySplit: mHead.number }];

    // 3. One detail sheet per month that has rows.
    for (const month of months) {
      const inMonth = rows.filter((r) => r.month === month);
      if (inMonth.length) this.addMonthSheet(workbook, inMonth, formatSalaryMonth(month));
    }

    return this.file(workbook, `Tax-Ledger-TY${taxYear}.xlsx`);
  }

  /** One employee's tax year, month by month with running totals. */
  async employee(employeeId: number, taxYear: number, caller: JwtUserPayload): Promise<LedgerFile> {
    this.assertCanView(caller);
    const user = await this.usersRepo.findOne({
      where: { id: employeeId },
      relations: { department: true },
      withDeleted: true,
    });
    if (!user) throw new NotFoundException('Employee not found');
    const profile = await this.profilesRepo.findOne({ where: { userId: employeeId } });
    const months = taxYearMonths(taxYear);
    const rows = await this.rows(months, employeeId);

    const workbook = this.workbook();
    const ws = workbook.addWorksheet(sheetName(fullName(user)));
    this.title(ws, `Tax ledger — ${fullName(user)}`, 11);
    ws.addRow([taxYearLabel(taxYear)]);
    ws.addRow([
      `Staff ID: ${user.employeeCode ?? '—'}`,
      '',
      `CNIC: ${profile?.nationalId ?? '—'}`,
      '',
      `Designation: ${user.designation ?? '—'}`,
      '',
      `Department: ${user.department?.name ?? '—'}`,
    ]);
    ws.addRow([]);
    const head = ws.addRow([
      'Month',
      'Gross salary',
      'Unpaid deduction',
      'Security',
      'Taxable addition',
      'Non-taxable addition',
      'Non-taxable deduction',
      'Taxable salary',
      'Tax deducted',
      'Cumulative taxable',
      'Cumulative tax',
    ]);
    this.header(head);
    const first = head.number + 1;
    months.forEach((month, i) => {
      const row = rows.find((x) => x.month === month);
      const r = first + i;
      ws.addRow([
        formatSalaryMonth(month),
        row?.grossSalary ?? null,
        row?.unpaidDeduction ?? null,
        row?.securityDeduction ?? null,
        row?.taxableAddition ?? null,
        row?.nonTaxableAddition ?? null,
        row?.nonTaxableDeduction ?? null,
        row?.taxableSalary ?? null,
        row?.tax ?? null,
        { formula: i === 0 ? `H${r}` : `J${r - 1}+H${r}` },
        { formula: i === 0 ? `I${r}` : `K${r - 1}+I${r}` },
      ]);
    });
    const last = first + months.length - 1;
    this.totalRow(ws, ['Total', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', '', ''], first, last);
    this.widths(ws, [18, 16, 16, 14, 16, 18, 18, 16, 16, 18, 16]);
    this.money(ws, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], first);

    const slug = fullName(user)
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return this.file(workbook, `Tax-Ledger-${slug || employeeId}-TY${taxYear}.xlsx`);
  }

  // --------------------------------------------------------------------------------------------

  private addMonthSheet(workbook: ExcelJS.Workbook, rows: LedgerRow[], label: string) {
    const ws = workbook.addWorksheet(sheetName(label));
    this.title(ws, `Tax ledger — ${label}`, 13);
    ws.addRow([]);
    const head = ws.addRow([
      'Staff ID',
      'Employee',
      'CNIC',
      'Designation',
      'Department',
      'Gross salary',
      'Unpaid deduction',
      'Security',
      'Taxable addition',
      'Non-taxable addition',
      'Non-taxable deduction',
      'Taxable salary',
      'Tax deducted',
    ]);
    this.header(head);
    const first = head.number + 1;
    for (const r of rows) {
      ws.addRow([
        r.staffId ?? '',
        r.employeeName,
        r.nationalId ?? '',
        r.designation ?? '',
        r.departmentName ?? '',
        r.grossSalary,
        r.unpaidDeduction,
        r.securityDeduction,
        r.taxableAddition,
        r.nonTaxableAddition,
        r.nonTaxableDeduction,
        r.taxableSalary,
        r.tax,
      ]);
    }
    if (rows.length) {
      this.totalRow(
        ws,
        ['', 'Total', '', '', '', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M'],
        first,
        first + rows.length - 1,
      );
    } else {
      ws.addRow(['', `No payroll rows saved for ${label}`]);
    }
    this.widths(ws, [12, 28, 18, 22, 18, 16, 16, 14, 16, 18, 18, 16, 16]);
    this.money(ws, [6, 7, 8, 9, 10, 11, 12, 13], first);
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: head.number }];
  }

  private employeesOf(rows: LedgerRow[]) {
    const seen = new Map<number, LedgerRow>();
    // Latest month wins so the name / department are current.
    for (const r of rows) seen.set(r.employeeId, r);
    return [...seen.values()].sort(
      (a, b) =>
        (a.staffId ?? '￿').localeCompare(b.staffId ?? '￿') ||
        a.employeeName.localeCompare(b.employeeName),
    );
  }

  private sum(rows: LedgerRow[], key: 'grossSalary' | 'taxableSalary' | 'tax') {
    return rows.reduce((total, r) => total + Math.round(r[key] * 100), 0) / 100;
  }

  private workbook() {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'BNW OMS';
    workbook.created = new Date();
    return workbook;
  }

  private title(ws: ExcelJS.Worksheet, text: string, span: number) {
    const row = ws.addRow([text]);
    row.font = { bold: true, size: 14 };
    ws.mergeCells(row.number, 1, row.number, span);
  }

  private header(row: ExcelJS.Row) {
    row.font = { bold: true };
    row.alignment = { vertical: 'middle', wrapText: true };
    row.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE7EEF7' } };
      cell.border = { bottom: { style: 'thin' } };
    });
  }

  /** A bold total row: a column letter sums that column, any other text is written as is. */
  private totalRow(ws: ExcelJS.Worksheet, cells: string[], first: number, last: number) {
    const row = ws.addRow(
      cells.map((c, i) =>
        /^[A-Z]{1,2}$/.test(c) && i > 0 ? { formula: `SUM(${c}${first}:${c}${last})` } : c,
      ),
    );
    row.font = { bold: true };
    row.eachCell((cell) => (cell.border = { top: { style: 'thin' } }));
  }

  private widths(ws: ExcelJS.Worksheet, widths: number[]) {
    widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  }

  private money(ws: ExcelJS.Worksheet, columns: number[], fromRow: number) {
    for (const c of columns) {
      ws.getColumn(c).eachCell((cell, rowNumber) => {
        if (rowNumber >= fromRow) cell.numFmt = MONEY;
      });
    }
  }

  private async file(workbook: ExcelJS.Workbook, filename: string): Promise<LedgerFile> {
    return {
      bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename,
      contentType: XLSX_TYPE,
    };
  }

  private assertCanView(caller: JwtUserPayload) {
    if (!canViewPayroll(caller)) {
      throw new ForbiddenException(
        'Only HR, Admin or the Internal Payroll Team can export the tax ledger',
      );
    }
  }
}

/** 1 → A, 27 → AA. */
function col(n: number): string {
  let s = '';
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26))
    s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
  return s;
}
