import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from './user.entity';

const money = {
  to: (value: number | null) => value,
  from: (value: string | null) => (value === null ? null : parseFloat(value)),
};

/**
 * The security an employee has had held back from salary, kept like a loan in reverse: the company
 * owes it back when they leave. What payroll deducted is read from the saved payroll rows; this
 * record adds the security deducted before the system was used (`previousAmount`) and what has been
 * paid back. Held = previous + deducted through payroll − paid back. One record per employee.
 */
@Entity('employee_security_deposits')
export class EmployeeSecurity {
  @PrimaryGeneratedColumn()
  id: number;

  @Index({ unique: true })
  @Column({ name: 'employee_id', type: 'int' })
  employeeId: number;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'employee_id' })
  employee: User;

  /** Security deducted before payroll was run in the system. */
  @Column({
    name: 'previous_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: money,
  })
  previousAmount: number;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  /** Total paid back to the employee (normally all of it, when they leave). */
  @Column({
    name: 'paid_back_amount',
    type: 'numeric',
    precision: 12,
    scale: 2,
    default: 0,
    transformer: money,
  })
  paidBackAmount: number;

  /** 'YYYY-MM' — the month it was paid back in. */
  @Column({ name: 'paid_back_month', type: 'varchar', length: 7, nullable: true })
  paidBackMonth: string | null;

  @Column({ name: 'paid_back_at', type: 'timestamp', nullable: true })
  paidBackAt: Date | null;

  @Column({ name: 'updated_by_id', type: 'int', nullable: true })
  updatedById: number | null;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;
}
