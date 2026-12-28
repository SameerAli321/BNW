import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { Between, In, Repository } from 'typeorm';
import { PayrollEntry } from '../entities/payroll-entry.entity';
import { EmployeeProfile } from '../entities/employee-profile.entity';
import { User } from '../entities/user.entity';
import { JwtUserPayload } from '../common/decorators/current-user.decorator';
import { SECURITY_DEDUCTION_LABEL } from '../common/enums/salary-slip.enum';
import { AuditLogService } from '../audit-log/audit-log.service';
import { canViewPayroll } from './salary-slips.service';
import { pickInputs } from './payroll-entries.service';
import { calculatePayroll, formatSalaryMonth } from './salary-calc';
import { LedgerFile } from './tax-ledger.service';

const fullName = (u: Pick<User, 'firstName' | 'lastName'>) => `${u.firstName} ${u.lastName}`.trim();
const MONEY = '#,##0.00';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** The longest range one ledger covers. */
export const MAX_LEDGER_MONTHS = 24;

/** One saved payroll row, as the security deduction ledger shows it. */
type Row = {
  month: string;
  employeeId: number;
  employeeName: string;
  staffId: string | null;
  nationalId: string | null;
  departmentName: string | null;
  grossSalary: number;
  /** "5% of gross", "10% of gross", "Manual" or "None". */
  securityRule: string;
  securityDeduction: number;
};

type Amount = 'grossSalary' | 'securityDeduction';

/** Every month from `from` to `to`, inclusive: '2026-07'…'2026-12'. */
export function monthsBetween(from: string, to: string): string[] {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  const months: string[] = [];
  for (let y = fy, m = fm; y < ty || (y === ty && m <= tm); m === 12 ? (y++, (m = 1)) : m++) {
    months.push(`${y}-${String(m).padStart(2, '0')}`);
  }
  return months;
}

const shortMonth = (month: string) => formatSalaryMonth(month).replace(/^(\w{3})\w*/, '$1');
const sheetName = (name: string) => name.replace(/[:\\/?*[\]]/g, ' ').slice(0, 31);
const slug = (name: string) => name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * The security deduction ledger over a range of months (e.g. the last 6), built from the saved
 * payroll rows like the tax ledger: the security deducted from each employee each month, the total
 * held over the range, and how many months security was deducted — for every employee or for one.
 */
@Injectable()
export class PayrollLedgersService {
  constructor(
    @InjectRepository(PayrollEntry) private readonly entriesRepo: Repository<PayrollEntry>,
    @InjectRepository(EmployeeProfile) private readonly profilesRepo: Repository<EmployeeProfile>,
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
    private readonly auditLog: AuditLogService,
  ) {}

  async deductions(
    from: string,
    to: string,
    employeeId: number | undefined,
    caller: JwtUserPayload,
  ): Promise<LedgerFile> {
    this.assertCanView(caller);
    const months = this.range(from, to);
    const rows = await this.rows(months, employeeId);
    const label = this.rangeLabel(months);
    const workbook = this.workbook();

    if (employeeId) {
      const user = await this.employee(employeeId);
      this.employeeSheet(workbook, user, rows, months, label);
      this.logExport(caller, 'PAYROLL_SECURITY_LEDGER_EXPORTED', from, to, employeeId);
      return this.file(
        workbook,
        `Security-Deduction-Ledger-${slug(fullName(user)) || employeeId}-${from}-to-${to}.xlsx`,
      );
    }

    // 1. One line per employee: security deducted over the range.
    const ws = workbook.addWorksheet('Employee totals');
    this.title(ws, `Security deduction ledger — ${label}`, 7);
    ws.addRow([]);
    const head = this.header(
      ws.addRow([
        'Staff ID',
        'Employee',
        'CNIC',
        'Department',
        'Security rule',
        'Months deducted',
        'Total security deducted',
      ]),
    );
    const first = head.number + 1;
    const employees = this.employeesOf(rows);
    for (const e of employees) {
      const mine = rows.filter((r) => r.employeeId === e.employeeId);
      ws.addRow([
        e.staffId ?? '',
        e.employeeName,
        e.nationalId ?? '',
        e.departmentName ?? '',
        e.securityRule,
        mine.filter((r) => r.securityDeduction > 0).length,
        this.sum(mine, 'securityDeduction'),
      ]);
    }
    this.finish(ws, employees.length, first, {
      totals: ['', 'Total', '', '', '', 'F', 'G'],
      widths: [12, 28, 18, 18, 16, 12, 20],
      money: [7],
      empty: `No payroll rows saved for ${label}`,
    });

    // 2. Employee × month: security deducted each month.
    this.employeeMonthMatrix(
      workbook.addWorksheet('Employee by month'),
      `Security deducted per employee per month — ${label}`,
      employees,
      rows,
      months,
      'securityDeduction',
      'Total security',
    );

    // 3. Month-by-month totals.
    const summary = workbook.addWorksheet('Monthly summary');
    this.title(summary, `Security deducted per month — ${label}`, 3);
    summary.addRow([]);
    const sHead = this.header(summary.addRow(['Month', 'Employees deducted', 'Security deducted']));
    const sFirst = sHead.number + 1;
    for (const month of months) {
      const inMonth = rows.filter((r) => r.month === month);
      summary.addRow([
        formatSalaryMonth(month),
        inMonth.filter((r) => r.securityDeduction > 0).length,
        this.sum(inMonth, 'securityDeduction'),
      ]);
    }
    this.finish(summary, months.length, sFirst, {
      totals: ['Total', '', 'C'],
      widths: [18, 18, 20],
      money: [3],
    });

    this.logExport(caller, 'PAYROLL_SECURITY_LEDGER_EXPORTED', from, to);
    return this.file(workbook, `Security-Deduction-Ledger-${from}-to-${to}.xlsx`);
  }

  private employeeSheet(
    workbook: ExcelJS.Workbook,
    user: User & { nationalId: string | null },
    rows: Row[],
    months: string[],
    label: string,
  ) {
    const ws = workbook.addWorksheet(sheetName(fullName(user)));
    this.title(ws, `Security deduction ledger — ${fullName(user)}`, 5);
    ws.addRow([label]);
    ws.addRow([
      `Staff ID: ${user.employeeCode ?? '—'}`,
      '',
      `CNIC: ${user.nationalId ?? '—'}`,
      '',
      `Department: ${user.department?.name ?? '—'}`,
    ]);
    ws.addRow([]);
    const head = this.header(
      ws.addRow([
        'Month',
        'Gross salary',
        'Security rule',
        'Security deducted',
        'Cumulative security',
      ]),
    );
    const first = head.number + 1;
    months.forEach((month, i) => {
      const row = rows.find((x) => x.month === month);
      const r = first + i;
      ws.addRow([
        formatSalaryMonth(month),
        row?.grossSalary ?? null,
        row?.securityRule ?? '',
        row?.securityDeduction ?? null,
        { formula: i === 0 ? `N(D${r})` : `E${r - 1}+N(D${r})` },
      ]);
    });
    this.finish(ws, months.length, first, {
      totals: ['Total', '', '', 'D', ''],
      widths: [18, 16, 16, 18, 20],
      money: [2, 4, 5],
    });
    ws.addRow([]);
    ws.addRow([`Months on payroll: ${rows.length} of ${months.length}`]);
    ws.addRow([
      `Months security deducted: ${rows.filter((r) => r.securityDeduction > 0).length}`,
    ]).font = { bold: true };
  }

  // ---- Data -------------------------------------------------------------------------------------

  private async rows(months: string[], employeeId?: number): Promise<Row[]> {
    const entries = await this.entriesRepo.find({
      where: {
        salaryMonth: Between(months[0], months[months.length - 1]),
        ...(employeeId ? { employeeId } : {}),
      },
      relations: { employee: { department: true } },
      withDeleted: true,
    });
    if (!entries.length) return [];
    const ids = [...new Set(entries.map((e) => e.employeeId))];
    const profiles = await this.profilesRepo.find({ where: { userId: In(ids) } });
    const cnicOf = new Map(profiles.map((p) => [p.userId, p.nationalId]));

    return entries
      .map((entry) => {
        // Loan doesn't affect the security figure.
        const calc = calculatePayroll({ ...pickInputs(entry), loanDeduction: 0 });
        const employee = entry.employee;
        return {
          month: entry.salaryMonth,
          employeeId: entry.employeeId,
          employeeName: employee ? fullName(employee) : `Employee #${entry.employeeId}`,
          staffId: employee?.employeeCode ?? null,
          nationalId: cnicOf.get(entry.employeeId) ?? null,
          departmentName: employee?.department?.name ?? null,
          grossSalary: entry.grossSalary,
          securityRule: SECURITY_DEDUCTION_LABEL[entry.securityMode] ?? '',
          securityDeduction: calc.securityDeduction,
        };
      })
      .sort(
        (a, b) =>
          a.month.localeCompare(b.month) ||
          (a.staffId ?? '￿').localeCompare(b.staffId ?? '￿') ||
          a.employeeName.localeCompare(b.employeeName),
      );
  }

  private async employee(employeeId: number) {
    const user = await this.usersRepo.findOne({
      where: { id: employeeId },
      relations: { department: true },
      withDeleted: true,
    });
    if (!user) throw new NotFoundException('Employee not found');
    const profile = await this.profilesRepo.findOne({ where: { userId: employeeId } });
    return Object.assign(user, { nationalId: profile?.nationalId ?? null });
  }

  private range(from: string, to: string): string[] {
    if (from > to)
      throw new BadRequestException('The start month must be on or before the end month');
    const months = monthsBetween(from, to);
    if (months.length > MAX_LEDGER_MONTHS) {
      throw new BadRequestException(`A ledger covers at most ${MAX_LEDGER_MONTHS} months`);
    }
    return months;
  }

  private rangeLabel(months: string[]) {
    const first = formatSalaryMonth(months[0]);
    const last = formatSalaryMonth(months[months.length - 1]);
    const count = `${months.length} month${months.length === 1 ? '' : 's'}`;
    return months.length === 1 ? first : `${first} – ${last} (${count})`;
  }

  private employeesOf(rows: Row[]) {
    const seen = new Map<number, Row>();
    // Latest month wins so the name, department and security rule are current.
    for (const r of rows) seen.set(r.employeeId, r);
    return [...seen.values()].sort(
      (a, b) =>
        (a.staffId ?? '￿').localeCompare(b.staffId ?? '￿', undefined, { numeric: true }) ||
        a.employeeName.localeCompare(b.employeeName),
    );
  }

  private sum(rows: Row[], key: Amount) {
    return rows.reduce((total, r) => total + Math.round(r[key] * 100), 0) / 100;
  }

  // ---- Excel ------------------------------------------------------------------------------------

  /** Staff ID, Employee, CNIC, one column per month, then a total — with a totals row. */
  private employeeMonthMatrix(
    ws: ExcelJS.Worksheet,
    title: string,
    employees: Row[],
    rows: Row[],
    months: string[],
    key: Amount,
    totalLabel: string,
  ) {
    const firstMonthCol = 4;
    const lastMonthCol = firstMonthCol + months.length - 1;
    const totalCol = lastMonthCol + 1;
    this.title(ws, title, totalCol);
    ws.addRow([]);
    const head = this.header(
      ws.addRow(['Staff ID', 'Employee', 'CNIC', ...months.map(shortMonth), totalLabel]),
    );
    const first = head.number + 1;
    for (const e of employees) {
      const mine = rows.filter((r) => r.employeeId === e.employeeId);
      const r = ws.rowCount + 1;
      ws.addRow([
        e.staffId ?? '',
        e.employeeName,
        e.nationalId ?? '',
        ...months.map((m) => mine.find((x) => x.month === m)?.[key] ?? null),
        { formula: `SUM(${col(firstMonthCol)}${r}:${col(lastMonthCol)}${r})` },
      ]);
    }
    const amountCols = Array.from({ length: months.length + 1 }, (_, k) => firstMonthCol + k);
    this.finish(ws, employees.length, first, {
      totals: ['', 'Total', '', ...amountCols.map(col)],
      widths: [12, 28, 18, ...Array(months.length).fill(13), 18],
      money: amountCols,
      empty: 'No payroll rows saved for these months',
    });
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: head.number }];
  }

  /** Totals row (or an "empty" note), column widths and money formats. */
  private finish(
    ws: ExcelJS.Worksheet,
    count: number,
    first: number,
    opts: { totals: string[]; widths: number[]; money: number[]; empty?: string },
  ) {
    if (count) {
      const last = first + count - 1;
      const row = ws.addRow(
        opts.totals.map((c, i) =>
          /^[A-Z]{1,2}$/.test(c) && i > 0 ? { formula: `SUM(${c}${first}:${c}${last})` } : c,
        ),
      );
      row.font = { bold: true };
      row.eachCell((cell) => {
        cell.border = { top: { style: 'thin' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } };
      });
    } else if (opts.empty) {
      ws.addRow(['', opts.empty]);
    }
    opts.widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    for (const c of opts.money) {
      ws.getColumn(c).eachCell((cell, rowNumber) => {
        if (rowNumber >= first) cell.numFmt = MONEY;
      });
    }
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
    ws.mergeCells(row.number, 1, row.number, Math.max(span, 1));
  }

  private header(row: ExcelJS.Row) {
    row.font = { bold: true };
    row.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    row.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF8EE38F' } };
      cell.border = { bottom: { style: 'thin' } };
    });
    return row;
  }

  private async file(workbook: ExcelJS.Workbook, filename: string): Promise<LedgerFile> {
    return {
      bytes: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename,
      contentType: XLSX_TYPE,
    };
  }

  private logExport(
    caller: JwtUserPayload,
    action: string,
    from: string,
    to: string,
    employeeId?: number,
  ) {
    this.auditLog.log({
      actorId: caller.sub,
      action,
      entity: 'payroll_entry',
      entityId: null,
      after: { from, to, ...(employeeId ? { employeeId } : {}) },
    });
  }

  private assertCanView(caller: JwtUserPayload) {
    if (!canViewPayroll(caller)) {
      throw new ForbiddenException(
        'Only HR, Admin or the Internal Payroll Team can export payroll ledgers',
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
