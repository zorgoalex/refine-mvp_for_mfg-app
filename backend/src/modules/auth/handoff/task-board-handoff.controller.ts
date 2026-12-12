import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { Request } from 'express';
import type { RequestWithCurrentUser } from '../../../permissions/current-user';
import { bearerFrom } from './handoff-codes';
import {
  type ExchangeHandoffResult,
  type IssueHandoffResult,
  TaskBoardHandoffService,
} from './task-board-handoff.service';

type HandoffRequest = Request & RequestWithCurrentUser & { requestId?: string };

const schema = (value: unknown): SchemaObject => value as SchemaObject;

const issueBodySchema = {
  type: 'object',
  required: ['target', 'state', 'expect'],
  properties: {
    target: { type: 'string', enum: ['task-board'] },
    state: { type: 'string', pattern: '^[A-Za-z0-9_-]{43,128}$', description: 'state of the board (browser binding)' },
    expect: { type: 'string', pattern: '^[1-9][0-9]{0,19}$', description: 'ERP user id the menu click came from' },
  },
} as const;

const issueResponseSchema = {
  type: 'object',
  required: ['url', 'expiresAt'],
  properties: {
    url: { type: 'string', description: 'Board callback with the one-time code and state' },
    expiresAt: { type: 'string', format: 'date-time' },
  },
} as const;

const exchangeBodySchema = {
  type: 'object',
  required: ['code', 'state'],
  properties: {
    code: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
    state: { type: 'string', pattern: '^[A-Za-z0-9_-]{43,128}$' },
  },
} as const;

const exchangeResponseSchema = {
  type: 'object',
  required: ['user'],
  properties: {
    user: {
      type: 'object',
      required: ['id', 'username', 'employeeId', 'fullName', 'role'],
      properties: {
        id: { type: 'string' },
        username: { type: 'string' },
        employeeId: { type: 'integer', nullable: true },
        fullName: { type: 'string', nullable: true },
        role: { type: 'string' },
      },
    },
  },
} as const;

/** «Доска задач»: passwordless handoff ERP → task board (feature flag BACKEND_ENABLE_TASK_BOARD_HANDOFF; off → 404). */
@ApiTags('Auth')
@Controller()
export class TaskBoardHandoffController {
  constructor(@Inject(TaskBoardHandoffService) private readonly handoff: TaskBoardHandoffService) {}

  @ApiBearerAuth('bearerAuth')
  @ApiBody({ schema: schema(issueBodySchema) })
  @ApiResponse({ status: 201, description: 'One-time code issued', schema: schema(issueResponseSchema) })
  @ApiResponse({ status: 401, description: 'Authentication required, or the ERP session is revoked (HANDOFF_SESSION_REVOKED)' })
  @ApiResponse({ status: 403, description: 'User inactive (USER_INACTIVE)' })
  @ApiResponse({ status: 404, description: 'Handoff is disabled' })
  @ApiResponse({ status: 409, description: 'Another ERP user is signed in in this browser (HANDOFF_IDENTITY_MISMATCH)' })
  @ApiResponse({ status: 422, description: 'Invalid target, state or expect' })
  @ApiResponse({ status: 429, description: 'Too many handoff requests' })
  @ApiOperation({ operationId: 'authIssueHandoffCode', summary: 'Issue a one-time task board handoff code' })
  @Post('auth/handoff-codes')
  @HttpCode(201)
  issue(@Req() request: HandoffRequest, @Body() body: unknown): Promise<IssueHandoffResult> {
    return this.handoff.issue(
      { currentUser: request.user, body },
      { requestId: request.requestId ?? '', userAgent: request.get('user-agent') ?? undefined, ipAddress: request.ip },
    );
  }

  @ApiBearerAuth('taskBoardHandoffSecret')
  @ApiBody({ schema: schema(exchangeBodySchema) })
  @ApiResponse({ status: 200, description: 'Who the code belongs to', schema: schema(exchangeResponseSchema) })
  @ApiResponse({ status: 400, description: 'Code unknown, expired, used or of another state (HANDOFF_CODE_INVALID)' })
  @ApiResponse({ status: 401, description: 'Missing or wrong server-pair secret (HANDOFF_UNAUTHORIZED)' })
  @ApiResponse({ status: 404, description: 'Handoff is disabled' })
  @ApiResponse({ status: 429, description: 'Too many exchanges' })
  @ApiOperation({ operationId: 'authExchangeHandoffCode', summary: 'Exchange a handoff code for the user (task board server)' })
  @Post('auth/handoff-codes/exchange')
  @HttpCode(200)
  exchange(@Req() request: HandoffRequest, @Body() body: unknown): Promise<ExchangeHandoffResult> {
    return this.handoff.exchange(
      bearerFrom(request.headers.authorization),
      body,
      { requestId: request.requestId ?? '', userAgent: request.get('user-agent') ?? undefined, ipAddress: request.ip },
    );
  }
}
