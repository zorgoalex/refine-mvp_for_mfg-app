import { Body, Controller, Get, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import {
  DbReaderAgentGuard, DbReaderGatewayService, type AgentRequest, type QueryBody, type RawResponse, type RowsBody,
} from './db-reader-gateway';
import { DbReaderGatewayErrorFilter } from './db-reader-gateway.filter';

/**
 * DB reader agents' API (contract: backend/contracts/04-api-contract.openapi.yaml, `/api/integration/db-reader/v1/*`).
 * Served only on the agent listener behind the Tailscale-only router (db-reader-http.ts); excluded from the global
 * prefix and from the generated Swagger of the ERP API — the static contract documents it.
 */
@ApiExcludeController()
@Controller('api/integration/db-reader/v1')
@UseGuards(DbReaderAgentGuard)
@UseFilters(DbReaderGatewayErrorFilter)
export class DbReaderGatewayController {
  constructor(@Inject(DbReaderGatewayService) private readonly gateway: DbReaderGatewayService) {}

  @Get('me')
  me(@Req() request: AgentRequest): unknown {
    return this.gateway.me(request.dbReaderAgent!);
  }

  @Get('schema')
  async schema(@Req() request: AgentRequest, @Res() response: RawResponse): Promise<void> {
    await this.gateway.schema(request, response);
  }

  @Post('rows')
  async rows(@Req() request: AgentRequest, @Res() response: RawResponse, @Body() body: RowsBody): Promise<void> {
    await this.gateway.rows(request, response, body);
  }

  @Post('query')
  async query(@Req() request: AgentRequest, @Res() response: RawResponse, @Body() body: QueryBody): Promise<void> {
    await this.gateway.query(request, response, body);
  }
}
