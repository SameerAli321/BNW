import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Not, Repository } from 'typeorm';
import { EmployeeSecurity } from '../entities/employee-security.entity';
import { PayrollEntry } from '../entities/payroll-entry.entity';
import { User } from '../entities/user.entity';
import { SecurityDeductionMode } from '../common/enums/salary-slip.enum';
import { UserStatus } from '../common/enums/user-status.enum';
import { JwtUserPayload } from '../common/decorators/current-user.decorator';
import { AuditLogService } from '../audit-log/audit-log.service';
import { pickInputs } from './payroll-entries.service';
import { calculatePayroll, formatSalaryMonth } from './salary-calc';
import { PayBackSecurityDto, SetPreviousSecurityDto } from './dto/salary-slip.dto';

const fullName = (u: Pick<User, 'firstName' | 'lastName'>) => `${u.firstName} ${u.lastName}`.trim();
const paisa = (value: number) => Math.round(value * 100);
const rupees = (p: number) => p / 100;

/** The security the payroll row deducted (loan never affects it). */
export const securityOf = (entry: PayrollEntry) =>
  calculatePayroll({ ...pickInputs(entry), loanDeduction: 0 }).securityDeduction;

export type SecurityStatus = 'HOLDING' | 'PAID_BACK';

export interface EmployeeSecurityDto {
  employeeId: number;
  employeeName: string;
  employeeCode: string | null;
  /** INACTIVE = has left (or the account was removed) — their security is due back. */
  employeeStatus: UserStatus;
  /** Security deducted before payroll ran in the system, entered by HR. */
  previousAmount: number;
  /** Security deducted on the saved payroll rows. */
  deductedThroughPayroll: number;
  monthsDeducted: number;
  firstMonth: string | null;
  lastMonth: string | null;
  /** previous + deducted through payroll. */
  totalHeld: number;
  paidBack: number;
  paidBackMonth: string | null;
  paidBackMonthLabel: string | null;
  /** totalHeld − paidBack: what the company still owes the employee. */
  balance: number;
  status: SecurityStatus;
  notes: string | null;
}

/**
 * Security deposits, kept like loans in reverse: each employee's security is held back from salary
 * month by month and paid back in one go when they leave. HR enters the security deducted before
 * the system was used ("previous security") and records the pay back; everything payroll deducted
 * comes from the saved payroll rows.
 */
@Injectable()
export class SecurityDepositsService {
  constructor(
    @InjectRepository(EmployeeSecurity) private readonly repo: Repository<EmployeeSecurity>,
    @InjectRepository(PayrollEntry) private readonly entriesRepo: Repository<PayrollEntry>,
    @InjectRepository(User) private readonly usersRepo: Repository<User>,
    private readonly auditLog: AuditLogService,
  ) {}

  async list(query: { employeeId?: number; includePaidBack?: boolean }) {
    const [entries, records] = await Promise.all([
      this.entriesRepo.find({
        select: [
          'employeeId',
          'salaryMonth',
          'grossSalary',
          'workingDays',
          'unpaidDays',
          'securityMode',
          'securityAmount',
          'tax',
          'loanOverride',
          'nonTaxableDeduction',
          'nonTaxableAddition',
          'taxableAddition',
          'paid',
        ],
        where: {
          securityMode: Not(SecurityDeductionMode.NONE),
          ...(query.employeeId ? { employeeId: query.employeeId } : {}),
        },
      }),
      this.repo.find({ where: query.employeeId ? { employeeId: query.employeeId } : {} }),
    ]);
    const ids = [
      ...new Set([...entries.map((e) => e.employeeId), ...records.map((r) => r.employeeId)]),
    ];
    if (!ids.length) return [];
    const users = await this.usersRepo.find({ where: { id: In(ids) }, withDeleted: true });
    const userOf = new Map(users.map((u) => [u.id, u]));
    const recordOf = new Map(records.map((r) => [r.employeeId, r]));

    const rows = ids
      .map((id) =>
        this.toDto(
          id,
          userOf.get(id),
          recordOf.get(id),
          entries.filter((e) => e.employeeId === id),
        ),
      )
      .filter((r) => r.totalHeld > 0 || r.paidBack > 0)
      .filter((r) => query.includePaidBack || r.status === 'HOLDING');
    // Leavers first (their security is due), then by staff ID.
    return rows.sort(
      (a, b) =>
        Number(b.employeeStatus === UserStatus.INACTIVE) -
          Number(a.employeeStatus === UserStatus.INACTIVE) ||
        (a.employeeCode ?? '￿').localeCompare(b.employeeCode ?? '￿', undefined, {
          numeric: true,
        }) ||
        a.employeeName.localeCompare(b.employeeName),
    );
  }

  async findOne(employeeId: number): Promise<EmployeeSecurityDto> {
    const user = await this.usersRepo.findOne({ where: { id: employeeId }, withDeleted: true });
    if (!user) throw new NotFoundException('Employee not found');
    const [record, entries] = await Promise.all([
      this.repo.findOne({ where: { employeeId } }),
      this.entriesRepo.find({
        where: { employeeId, securityMode: Not(SecurityDeductionMode.NONE) },
      }),
    ]);
    return this.toDto(employeeId, user, record ?? undefined, entries);
  }

  /** Sets the security deducted before the system was used. */
  async setPrevious(
    employeeId: number,
    dto: SetPreviousSecurityDto,
    caller: JwtUserPayload,
  ): Promise<EmployeeSecurityDto> {
    const before = await this.findOne(employeeId);
    const record =
      (await this.repo.findOne({ where: { employeeId } })) ?? this.repo.create({ employeeId });
    record.previousAmount = dto.previousAmount;
    if (dto.notes !== undefined) record.notes = dto.notes || null;
    record.updatedById = caller.sub;
    await this.repo.save(record);
    const after = await this.findOne(employeeId);
    if (after.paidBack > after.totalHeld) {
      // Keep paid back ≤ held: lowering previous security below what was already paid back is a mistake.
      await this.repo.update({ employeeId }, { previousAmount: before.previousAmount });
      throw new BadRequestException(
        `${before.employeeName} has already been paid back more than that would leave held`,
      );
    }
    this.auditLog.log({
      actorId: caller.sub,
      action: 'SECURITY_PREVIOUS_SET',
      entity: 'employee_security',
      entityId: record.id,
      before: { previousAmount: before.previousAmount },
      after: { previousAmount: after.previousAmount, notes: record.notes },
    });
    return after;
  }

  /** Records security paid back to the employee — by default everything still held. */
  async payBack(
    employeeId: number,
    dto: PayBackSecurityDto,
    caller: JwtUserPayload,
  ): Promise<EmployeeSecurityDto> {
    const current = await this.findOne(employeeId);
    if (current.balance <= 0) {
      throw new BadRequestException(`No security is held for ${current.employeeName}`);
    }
    const amount = dto.amount ?? current.balance;
    if (paisa(amount) > paisa(current.balance)) {
      throw new BadRequestException(
        `Only ${current.balance.toFixed(2)} is held for ${current.employeeName}`,
      );
    }
    const record =
      (await this.repo.findOne({ where: { employeeId } })) ?? this.repo.create({ employeeId });
    record.paidBackAmount = rupees(paisa(record.paidBackAmount ?? 0) + paisa(amount));
    record.paidBackMonth = dto.month;
    record.paidBackAt = new Date();
    record.updatedById = caller.sub;
    await this.repo.save(record);
    this.auditLog.log({
      actorId: caller.sub,
      action: 'SECURITY_PAID_BACK',
      entity: 'employee_security',
      entityId: record.id,
      before: { paidBack: current.paidBack, balance: current.balance },
      after: { amount, month: dto.month },
    });
    return this.findOne(employeeId);
  }

  /** Undoes a pay back recorded by mistake. */
  async undoPayBack(employeeId: number, caller: JwtUserPayload): Promise<EmployeeSecurityDto> {
    const record = await this.repo.findOne({ where: { employeeId } });
    if (!record || !(record.paidBackAmount > 0)) {
      throw new BadRequestException('No pay back is recorded for this employee');
    }
    const before = { paidBack: record.paidBackAmount, month: record.paidBackMonth };
    record.paidBackAmount = 0;
    record.paidBackMonth = null;
    record.paidBackAt = null;
    record.updatedById = caller.sub;
    await this.repo.save(record);
    this.auditLog.log({
      actorId: caller.sub,
      action: 'SECURITY_PAY_BACK_UNDONE',
      entity: 'employee_security',
      entityId: record.id,
      before,
      after: { paidBack: 0 },
    });
    return this.findOne(employeeId);
  }

  private toDto(
    employeeId: number,
    user: User | undefined,
    record: EmployeeSecurity | undefined,
    entries: PayrollEntry[],
  ): EmployeeSecurityDto {
    const deducted = entries
      .map((e) => ({ month: e.salaryMonth, amount: securityOf(e) }))
      .filter((d) => d.amount > 0)
      .sort((a, b) => a.month.localeCompare(b.month));
    const previous = paisa(record?.previousAmount ?? 0);
    const throughPayroll = deducted.reduce((sum, d) => sum + paisa(d.amount), 0);
    const paidBack = paisa(record?.paidBackAmount ?? 0);
    const held = previous + throughPayroll;
    const balance = held - paidBack;
    return {
      employeeId,
      employeeName: user ? fullName(user) : `Employee #${employeeId}`,
      employeeCode: user?.employeeCode ?? null,
      employeeStatus: !user || user.deletedAt ? UserStatus.INACTIVE : user.status,
      previousAmount: rupees(previous),
      deductedThroughPayroll: rupees(throughPayroll),
      monthsDeducted: deducted.length,
      firstMonth: deducted[0]?.month ?? null,
      lastMonth: deducted[deducted.length - 1]?.month ?? null,
      totalHeld: rupees(held),
      paidBack: rupees(paidBack),
      paidBackMonth: record?.paidBackMonth ?? null,
      paidBackMonthLabel: record?.paidBackMonth ? formatSalaryMonth(record.paidBackMonth) : null,
      balance: rupees(balance),
      status: paidBack > 0 && balance <= 0 ? 'PAID_BACK' : 'HOLDING',
      notes: record?.notes ?? null,
    };
  }
}
