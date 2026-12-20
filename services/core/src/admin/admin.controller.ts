import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { AdminService } from './admin.service';
import {
  CreateUserSchema,
  ListUsersSchema,
  UpdateUserSchema,
  type CreateUserDto,
  type ListUsersDto,
  type UpdateUserDto,
} from './admin.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Roles } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';

/**
 * User administration.
 *
 * Every route is restricted to the three administrator roles, and every one of
 * them is additionally scoped to the caller's own organisation subtree inside
 * the service. The decorator says who may call; the service decides what they
 * may see. Both are needed — a contractor admin is legitimately an
 * administrator and must still not reach a rival contractor's users.
 */
@Controller('v1/admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN')
  @Get('users')
  list(
    @CurrentUser() principal: Principal,
    @Query(new ZodValidationPipe(ListUsersSchema)) query: ListUsersDto,
  ) {
    return this.admin.list(principal, query);
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN')
  @Post('users')
  create(
    @CurrentUser() principal: Principal,
    @Body(new ZodValidationPipe(CreateUserSchema)) body: CreateUserDto,
  ) {
    return this.admin.create(principal, body);
  }

  /**
   * Change a role, move an organisation, or deactivate.
   *
   * There is no DELETE. A user id appears on attendance marks, ledger entries
   * and the audit log — removing the row would either break those references
   * or orphan the evidence they exist to provide. Deactivation is the
   * operation people actually mean.
   */
  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN')
  @Patch('users/:id')
  update(
    @CurrentUser() principal: Principal,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateUserSchema)) body: UpdateUserDto,
  ) {
    return this.admin.update(principal, id, body);
  }
}
