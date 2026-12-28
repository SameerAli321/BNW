import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { CurrentUser, JwtUserPayload } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RoleName } from '../common/enums/role.enum';
import {
  PayBackSecurityDto,
  QuerySecurityDepositsDto,
  SetPreviousSecurityDto,
} from './dto/salary-slip.dto';
import { SecurityDepositsService } from './security-deposits.service';

/** Security held back from salary and paid back when an employee leaves. HR / ADMIN; the accountant can view. */
@Controller('security-deposits')
export class SecurityDepositsController {
  constructor(private readonly service: SecurityDepositsService) {}

  @Roles(RoleName.HR, RoleName.ADMIN, RoleName.PAYROLL)
  @Get()
  async list(@Query() query: QuerySecurityDepositsDto) {
    return this.service.list(query);
  }

  @Roles(RoleName.HR, RoleName.ADMIN)
  @Put(':employeeId/previous')
  async setPrevious(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: SetPreviousSecurityDto,
    @CurrentUser() caller: JwtUserPayload,
  ) {
    return this.service.setPrevious(employeeId, dto, caller);
  }

  @Roles(RoleName.HR, RoleName.ADMIN)
  @Post(':employeeId/pay-back')
  @HttpCode(HttpStatus.OK)
  async payBack(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: PayBackSecurityDto,
    @CurrentUser() caller: JwtUserPayload,
  ) {
    return this.service.payBack(employeeId, dto, caller);
  }

  @Roles(RoleName.HR, RoleName.ADMIN)
  @Post(':employeeId/undo-pay-back')
  @HttpCode(HttpStatus.OK)
  async undoPayBack(
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @CurrentUser() caller: JwtUserPayload,
  ) {
    return this.service.undoPayBack(employeeId, caller);
  }
}
