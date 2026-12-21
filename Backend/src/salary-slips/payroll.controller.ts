import { Body, Controller, Get, Param, ParseIntPipe, Post, Put, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { CurrentUser, JwtUserPayload } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RoleName } from '../common/enums/role.enum';
import {
  GenerateFromPayrollDto,
  PayrollQueryDto,
  PayrollWorkingDaysDto,
  TaxYearQueryDto,
  UpdatePayrollEntryDto,
} from './dto/salary-slip.dto';
import { PayrollService } from './payroll.service';
import { LedgerFile, TaxLedgerService } from './tax-ledger.service';

const sendFile = (res: Response, { bytes, filename, contentType }: LedgerFile) => {
  res.set({
    'Content-Type': contentType,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': String(bytes.length),
  });
  res.send(bytes);
};

/** The monthly payroll sheet. HR / ADMIN edit everything; the accountant (PAYROLL) Tax and Paid. */
@Controller('payroll')
export class PayrollController {
  constructor(
    private readonly service: PayrollService,
    private readonly taxLedger: TaxLedgerService,
  ) {}

  // Tax ledger: every employee for one month.
  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get('tax-ledger/monthly')
  async taxLedgerMonthly(
    @Query() query: PayrollQueryDto,
    @CurrentUser() caller: JwtUserPayload,
    @Res() res: Response,
  ) {
    sendFile(res, await this.taxLedger.monthly(query.month, caller));
  }

  // Tax ledger: a tax year for every employee — monthly summary, per-employee totals, each month.
  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get('tax-ledger/annual')
  async taxLedgerAnnual(
    @Query() query: TaxYearQueryDto,
    @CurrentUser() caller: JwtUserPayload,
    @Res() res: Response,
  ) {
    sendFile(res, await this.taxLedger.annual(query.taxYear, caller));
  }

  // Tax ledger: one employee's tax year, month by month.
  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get('tax-ledger/employee/:employeeId')
  async taxLedgerEmployee(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Query() query: TaxYearQueryDto,
    @CurrentUser() caller: JwtUserPayload,
    @Res() res: Response,
  ) {
    sendFile(res, await this.taxLedger.employee(employeeId, query.taxYear, caller));
  }

  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get()
  async sheet(@Query() query: PayrollQueryDto, @CurrentUser() caller: JwtUserPayload) {
    return this.service.getSheet(query.month, caller);
  }

  // Employee name + net salary for the month, as an Excel file.
  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get('export')
  async export(
    @Query() query: PayrollQueryDto,
    @CurrentUser() caller: JwtUserPayload,
    @Res() res: Response,
  ) {
    const { bytes, filename } = await this.service.exportSheet(query.month, caller);
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': String(bytes.length),
    });
    res.send(bytes);
  }

  // The bank's bulk-transfer upload file (.csv) for the month.
  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get('bank-file')
  async bankFile(
    @Query() query: PayrollQueryDto,
    @CurrentUser() caller: JwtUserPayload,
    @Res() res: Response,
  ) {
    const { bytes, filename } = await this.service.exportBankFile(query.month, caller);
    sendFile(res, { bytes, filename, contentType: 'text/csv; charset=utf-8' });
  }

  // Declared before ':employeeId' so 'working-days' isn't parsed as an id.
  @Roles(RoleName.HR, RoleName.ADMIN)
  @Put('working-days')
  async workingDays(@Body() dto: PayrollWorkingDaysDto, @CurrentUser() caller: JwtUserPayload) {
    return this.service.setWorkingDays(dto, caller);
  }

  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Put(':employeeId')
  async update(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: UpdatePayrollEntryDto,
    @CurrentUser() caller: JwtUserPayload,
  ) {
    return this.service.updateEntry(employeeId, dto, caller);
  }

  @Roles(RoleName.HR, RoleName.ADMIN)
  @Post(':employeeId/generate')
  async generate(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: GenerateFromPayrollDto,
    @CurrentUser() caller: JwtUserPayload,
  ) {
    return this.service.generate(employeeId, dto.month, dto.regenerate, caller);
  }
}
