import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import ExcelJS from 'exceljs';
import { Between, In, LessThan, Not, Repository } from 'typeorm';
import { PayrollEntry } from '../entities/payroll-entry.entity';
import { EmployeeProfile } from '../entities/employee-profile.entity';
import { User } from '../entities/user.entity';
import { EmployeeSecurity } from '../entities/employee-security.entity';
import { UserStatus } from '../common/enums/user-status.enum';
import { JwtUserPayload } from '../common/decorators/current-user.decorator';
import { SECURITY_DEDUCTION_LABEL, SecurityDeductionMode } from '../common/enums/salary-slip.enum';
import { AuditLogService } from '../audit-log/audit-log.service';
import { canViewPayroll } from './salary-slips.service';
import { pickInputs } from './payroll-entries.service';
import { calculatePayroll, formatSalaryMonth } from './salary-calc';
import { LedgerFile } from './tax-ledger.service';
import { securityOf } from './security-deposits.service';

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
 * payroll rows like the tax ledger. Security is kept like a loan in reverse: "Previous security" is
 * everything held before the range (security deducted before the system, entered on the Security
 * tab, plus earlier payroll rows), then each month's deduction, anything paid back, and the
 * balance still owed to the employee — for every employee or for one.
 */
/** Per employee, what is carried into the range and what was paid back inside it (paisa). */
type Carry = { previous: number; paidBackInRange: number; paidBackMonth: string | null };

@Injectable()
export class PayrollLedgersService {
  constructor(
    @InjectRepository(PayrollEntry) private readonly entriesRepo: Repository<PayrollEntry>,
    @InjectRepository(EmployeeProfile) private readonly profilesRepo: Repository<EmployeeProfile>,
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
    @InjectRepository(EmployeeSecurity) private readonly securityRepo: Repository<EmployeeSecurity>,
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
    const [rows, carry] = await Promise.all([
      this.rows(months, employeeId),
      this.carry(from, to, employeeId),
    ]);
    const label = this.rangeLabel(months);
    const workbook = this.workbook();

    if (employeeId) {
      const user = await this.employee(employeeId);
      this.employeeSheet(workbook, user, rows, months, label, carry.get(employeeId));
      this.logExport(caller, 'PAYROLL_SECURITY_LEDGER_EXPORTED', from, to, employeeId);
      return this.file(
        workbook,
        `Security-Deduction-Ledger-${slug(fullName(user)) || employeeId}-${from}-to-${to}.xlsx`,
      );
    }

    const employees = await this.employeesWith(rows, carry);
    const carryOf = (id: number) =>
      carry.get(id) ?? { previous: 0, paidBackInRange: 0, paidBackMonth: null };

    // 1. One line per employee: previous security, deducted in the range, paid back, balance.
    const ws = workbook.addWorksheet('Employee totals');
    this.title(ws, `Security deduction ledger — ${label}`, 11);
    ws.addRow([]);
    const head = this.header(
      ws.addRow([
        'Staff ID',
        'Employee',
        'CNIC',
        'Department',
        'Security rule',
        `Previous security (before ${shortMonth(from)})`,
        'Months deducted',
        'Deducted in period',
        'Total held',
        'Paid back',
        'Balance to pay back',
      ]),
    );
    const first = head.number + 1;
    for (const e of employees) {
      const mine = rows.filter((r) => r.employeeId === e.employeeId);
      const c = carryOf(e.employeeId);
      const r = ws.rowCount + 1;
      ws.addRow([
        e.staffId ?? '',
        e.employeeName,
        e.nationalId ?? '',
        e.departmentName ?? '',
        e.securityRule,
        c.previous / 100,
        mine.filter((x) => x.securityDeduction > 0).length,
        this.sum(mine, 'securityDeduction'),
        { formula: `F${r}+H${r}` },
        c.paidBackInRange ? c.paidBackInRange / 100 : null,
        { formula: `I${r}-N(J${r})` },
      ]);
    }
    this.finish(ws, employees.length, first, {
      totals: ['', 'Total', '', '', '', 'F', 'G', 'H', 'I', 'J', 'K'],
      widths: [12, 28, 18, 18, 16, 20, 12, 18, 16, 14, 20],
      money: [6, 8, 9, 10, 11],
      empty: `No security held for ${label}`,
    });
    ws.views = [{ state: 'frozen', xSplit: 2, ySplit: head.number }];

    // 2. Employee × month: previous security, each month's deduction, paid back and balance.
    const matrix = workbook.addWorksheet('Employee by month');
    const prevCol = 4;
    const firstMonthCol = prevCol + 1;
    const lastMonthCol = firstMonthCol + months.length - 1;
    const paidCol = lastMonthCol + 1;
    const balanceCol = paidCol + 1;
    this.title(matrix, `Security deducted per employee per month — ${label}`, balanceCol);
    matrix.addRow([]);
    const mHead = this.header(
      matrix.addRow([
        'Staff ID',
        'Employee',
        'CNIC',
        'Previous security',
        ...months.map(shortMonth),
        'Paid back',
        'Balance to pay back',
      ]),
    );
    const mFirst = mHead.number + 1;
    for (const e of employees) {
      const mine = rows.filter((r) => r.employeeId === e.employeeId);
      const c = carryOf(e.employeeId);
      const r = matrix.rowCount + 1;
      matrix.addRow([
        e.staffId ?? '',
        e.employeeName,
        e.nationalId ?? '',
        c.previous / 100,
        ...months.map((m) => mine.find((x) => x.month === m)?.securityDeduction ?? null),
        c.paidBackInRange ? c.paidBackInRange / 100 : null,
        {
          formula: `SUM(${col(prevCol)}${r}:${col(lastMonthCol)}${r})-N(${col(paidCol)}${r})`,
        },
      ]);
    }
    const mAmountCols = Array.from({ length: balanceCol - prevCol + 1 }, (_, k) => prevCol + k);
    this.finish(matrix, employees.length, mFirst, {
      totals: ['', 'Total', '', ...mAmountCols.map(col)],
      widths: [12, 28, 18, 18, ...Array(months.length).fill(13), 14, 20],
      money: mAmountCols,
      empty: `No security held for ${label}`,
    });
    matrix.views = [{ state: 'frozen', xSplit: 2, ySplit: mHead.number }];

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
    carry: Carry | undefined,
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
      ws.addRow(['Month', 'Gross salary', 'Security rule', 'Security deducted', 'Security held']),
    );
    // Opening line: everything held before the range.
    const opening = ws.addRow([
      `Previous security (before ${formatSalaryMonth(months[0])})`,
      null,
      '',
      (carry?.previous ?? 0) / 100,
      { formula: `D${head.number + 1}` },
    ]);
    opening.font = { italic: true };
    const first = opening.number;
    months.forEach((month) => {
      const row = rows.find((x) => x.month === month);
      const r = ws.rowCount + 1;
      ws.addRow([
        formatSalaryMonth(month),
        row?.grossSalary ?? null,
        row?.securityRule ?? '',
        row?.securityDeduction ?? null,
        { formula: `E${r - 1}+N(D${r})` },
      ]);
    });
    if (carry?.paidBackInRange) {
      const r = ws.rowCount + 1;
      const paid = ws.addRow([
        `Paid back${carry.paidBackMonth ? ` (${formatSalaryMonth(carry.paidBackMonth)})` : ''}`,
        null,
        '',
        -carry.paidBackInRange / 100,
        { formula: `E${r - 1}+D${r}` },
      ]);
      paid.font = { color: { argb: 'FFC00000' } };
    }
    const lastRow = ws.rowCount;
    this.finish(ws, lastRow - first + 1, first, {
      totals: ['Balance to pay back', '', '', 'D', ''],
      widths: [32, 16, 16, 18, 18],
      money: [2, 4, 5],
    });
    ws.addRow([]);
    ws.addRow([`Months on payroll: ${rows.length} of ${months.length}`]);
    ws.addRow([
      `Months security deducted: ${rows.filter((r) => r.securityDeduction > 0).length}`,
    ]).font = { bold: true };
  }

  /**
   * Previous security per employee = security entered as deducted before the system + security on
   * saved payroll rows before `from` − anything paid back before `from`. Also what was paid back
   * within the range.
   */
  private async carry(from: string, to: string, employeeId?: number): Promise<Map<number, Carry>> {
    const [earlier, records] = await Promise.all([
      this.entriesRepo.find({
        where: {
          salaryMonth: LessThan(from),
          securityMode: Not(SecurityDeductionMode.NONE),
          ...(employeeId ? { employeeId } : {}),
        },
      }),
      this.securityRepo.find({ where: employeeId ? { employeeId } : {} }),
    ]);
    const result = new Map<number, Carry>();
    const get = (id: number) => {
      let c = result.get(id);
      if (!c) result.set(id, (c = { previous: 0, paidBackInRange: 0, paidBackMonth: null }));
      return c;
    };
    for (const e of earlier) get(e.employeeId).previous += Math.round(securityOf(e) * 100);
    for (const rec of records) {
      const c = get(rec.employeeId);
      c.previous += Math.round(rec.previousAmount * 100);
      const paid = Math.round(rec.paidBackAmount * 100);
      if (paid > 0 && rec.paidBackMonth) {
        if (rec.paidBackMonth < from) c.previous -= paid;
        else if (rec.paidBackMonth <= to) {
          c.paidBackInRange = paid;
          c.paidBackMonth = rec.paidBackMonth;
        }
      }
    }
    return result;
  }

  /** Employees with a row in the range, plus anyone still holding previous security or paid back in it. */
  private async employeesWith(rows: Row[], carry: Map<number, Carry>): Promise<Row[]> {
    const list = this.employeesOf(rows);
    const have = new Set(list.map((e) => e.employeeId));
    const missing = [...carry.entries()]
      .filter(([id, c]) => !have.has(id) && (c.previous !== 0 || c.paidBackInRange !== 0))
      .map(([id]) => id);
    if (!missing.length) return list;
    const [users, profiles] = await Promise.all([
      this.usersRepo.find({
        where: { id: In(missing) },
        relations: { department: true },
        withDeleted: true,
      }),
      this.profilesRepo.find({ where: { userId: In(missing) } }),
    ]);
    const cnicOf = new Map(profiles.map((p) => [p.userId, p.nationalId]));
    for (const u of users) {
      list.push({
        month: '',
        employeeId: u.id,
        employeeName: fullName(u),
        staffId: u.employeeCode ?? null,
        nationalId: cnicOf.get(u.id) ?? null,
        departmentName: u.department?.name ?? null,
        grossSalary: 0,
        securityRule: u.deletedAt || u.status !== UserStatus.ACTIVE ? 'Left' : '',
        securityDeduction: 0,
      });
    }
    return list.sort(
      (a, b) =>
        (a.staffId ?? '￿').localeCompare(b.staffId ?? '￿', undefined, { numeric: true }) ||
        a.employeeName.localeCompare(b.employeeName),
    );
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
