import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiError } from '../../common/errors/api-error';
import { parseIdempotencyKey } from '../../permissions/authorization-idempotency';
import type { CurrentUser, RequestWithCurrentUser } from '../../permissions/current-user';
import { PermissionsGuard } from '../../permissions/permissions.guard';
import { RequirePermissions } from '../../permissions/require-permissions.decorator';
import { DB_READER_MANAGE_PERMISSION, DbReaderAdminService, type DbReaderAgentDto, type DbReaderIssueResult } from './db-reader-admin';

const PERMISSION = DB_READER_MANAGE_PERMISSION;

function actor(request: RequestWithCurrentUser): { user: CurrentUser; requestId: string } {
  if (!request.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required');
  if (!request.requestId) throw new ApiError(500, 'INTERNAL_ERROR', 'Missing request id');
  return { user: request.user, requestId: request.requestId };
}

@ApiTags('DB reader agents')
@ApiBearerAuth()
@Controller('db-reader/agents')
@UseGuards(PermissionsGuard)
export class DbReaderAdminController {
  constructor(@Inject(DbReaderAdminService) private readonly admin: DbReaderAdminService) {}

  @Get()
  @ApiOperation({ summary: 'Агенты чтения БД: список (ключи не показываются)' })
  @RequirePermissions([PERMISSION])
  list(@Req() request: RequestWithCurrentUser): Promise<{ agents: DbReaderAgentDto[]; apiEnabled: boolean }> {
    return this.admin.list(actor(request).user);
  }

  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Выдать ключ новому агенту чтения БД (ключ показывается один раз)' })
  @RequirePermissions([PERMISSION])
  issue(@Req() request: RequestWithCurrentUser, @Headers('idempotency-key') idempotencyKey: string | string[] | undefined,
    @Body() body: unknown): Promise<DbReaderIssueResult> {
    const { user, requestId } = actor(request);
    return this.admin.issue(user, requestId, parseIdempotencyKey(idempotencyKey, true)!, body);
  }

  @Post(':agentId/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Отозвать ключ агента чтения БД (идемпотентно); его текущие запросы отменяются' })
  @RequirePermissions([PERMISSION])
  revoke(@Req() request: RequestWithCurrentUser, @Param('agentId') agentId: string): Promise<DbReaderAgentDto> {
    const { user, requestId } = actor(request);
    return this.admin.revoke(user, requestId, agentId);
  }
}
