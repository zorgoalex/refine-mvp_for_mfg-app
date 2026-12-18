import { humanName } from '../../shared/human-name-schema';
import { Body, Controller, Get, Header, Headers, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import { cadGroupSchema, cadRecipeSchema } from '../../shared/cad-api';
import { CAD_MAX_GROUPS } from '../../shared/cad-workspace';
import { bindingTarget,bindSheet,exportDrawing,prepareSheets,previewSheets,saveSheets } from '../../shared/cad-sheets';
import { CadService } from './cad.service';

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(422, 'CAD_VALIDATION_ERROR', 'Invalid CAD request', { issues: result.error.issues });
  return result.data;
}
const numberId = (value: string) => parse(z.coerce.number().int().positive(), value);
const uuid = (value: string) => parse(z.string().uuid(), value);
const versionBody = z.object({ version: z.number().int().positive() }).strict();
const saveBody = versionBody.extend({ groups: z.array(cadGroupSchema).max(CAD_MAX_GROUPS), sourceIds: z.array(z.string().uuid()).min(1).max(500) }).strict();
const cloneBody = z.object({ name: humanName(100, 1), refresh: z.boolean().default(false) }).strict();
const packageBody = versionBody.extend({ reviewId: z.string().uuid(), acknowledgeStale: z.boolean().default(false) }).strict();

@ApiTags('CAD preparation')
@ApiBearerAuth('bearerAuth')
@Controller('cad')
export class CadController {
  constructor(@Inject(CadService) private readonly cad: CadService) {}
  private user(req: RequestWithCurrentUser) { if (!req.user) throw new ApiError(401, 'AUTH_REQUIRED', 'Authentication required'); return req.user; }
  @ApiOperation({ summary: 'Get CAD availability and capabilities' })
  @Get('capabilities')
  async capabilities(@Req() req: RequestWithCurrentUser) {
    const user = this.user(req);
    if (!user.permissions.includes('cad.view')) throw new ApiError(403, 'PERMISSION_DENIED', 'CAD permission required');
    if (!this.cad.enabled) return { enabled: false };
    this.cad.require(user, 'cad.view');
    const remote = await this.cad.client.capabilities();
    return { enabled: true, ...remote,
      sheetsEnabled: this.cad.editorEnabled && remote.editor_version === 2 && user.permissions.includes('cad.edit')
        && user.permissions.includes('cut.view') && await this.cad.sheets.available(),
      editorEnabled: this.cad.editorEnabled && remote.editor_version === 2,
      independentInstances: this.cad.editorEnabled && remote.max_parts === CAD_MAX_GROUPS && remote.bounded_runs === true && remote.file_pages === true && remote.readiness_pages === true };
  }
  @ApiOperation({summary:'Count matching positions for a sheet planning rule'})
  @Post('sheets/bindings/impact')
  async bindingImpact(@Req() req:RequestWithCurrentUser,@Body() body:unknown){
    const user=this.user(req);await this.cad.sheets.require(user);
    return this.cad.bindings.impact(user,parse(bindingTarget,body));
  }
  @ApiOperation({summary:'Assign a milling template to sheet planning'})
  @Post('sheets/bindings')
  async assignBinding(@Req() req:RequestWithCurrentUser,@Headers('idempotency-key') key:string,@Body() body:unknown){
    const user=this.user(req);await this.cad.sheets.require(user);
    return this.cad.bindings.assign(user,key,req.requestId??'unknown',parse(bindSheet,body));
  }
  @ApiOperation({ summary: 'List personal CAD sheet plans' })
  @Get('sheets')
  sheets(@Req() req: RequestWithCurrentUser, @Query('page') page='1') {
    return this.cad.sheets.list(this.user(req), parse(z.coerce.number().int().min(1).max(100000),page));
  }
  @ApiOperation({ summary: 'Get a personal CAD sheet plan' })
  @Get('sheets/:id')
  getSheet(@Req() req: RequestWithCurrentUser,@Param('id') id:string,@Query('bindings') bindings?:string) {
    return this.cad.sheets.get(this.user(req),uuid(id),bindings==='1');
  }
  @ApiOperation({ summary: 'Prepare sheet planning sources' })
  @Post('sheets/prepare')
  prepareSheet(@Req() req: RequestWithCurrentUser,@Body() body:unknown,@Query('bindings') bindings?:string) {
    return this.cad.sheets.prepare(this.user(req),parse(prepareSheets,body).orderIds,bindings==='1');
  }
  @ApiOperation({ summary: 'Download a draft CAD sheet or part drawing' })
  @Post('sheets/drawing')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  drawing(@Req() req: RequestWithCurrentUser, @Body() body: unknown) {
    return this.cad.sheets.drawing(this.user(req), parse(exportDrawing, body), req.requestId ?? 'unknown');
  }
  @ApiOperation({ summary: 'Preview assigned or illustrative CAD sheet drawings' })
  @Post('sheets/preview')
  previewSheet(@Req() req: RequestWithCurrentUser,@Body() body:unknown,@Query('bindings') bindings?:string) {
    return this.cad.sheets.preview(this.user(req),parse(previewSheets,body),bindings==='1');
  }
  @ApiOperation({ summary: 'Save a personal CAD sheet plan' })
  @Post('sheets/save')
  saveSheet(@Req() req: RequestWithCurrentUser,@Headers('idempotency-key') key:string,@Body() body:unknown,@Query('bindings') bindings?:string) {
    return this.cad.sheets.save(this.user(req),key,req.requestId??'unknown',parse(saveSheets,body),bindings==='1');
  }
  @ApiOperation({ summary: 'List CAD recipes' })
  @Get('recipes')
  async recipes(@Req() req: RequestWithCurrentUser) { this.cad.require(this.user(req), 'cad.view'); return this.cad.client.catalog(); }
  @ApiOperation({ summary: 'List milling type recipe mappings' })
  @Get('mappings')
  mappings(@Req() req: RequestWithCurrentUser) { return this.cad.mappings(this.user(req)); }
  @ApiOperation({ summary: 'Update a milling type recipe mapping' })
  @Post('mappings/:id')
  map(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const value = parse(z.object({ recipe: cadRecipeSchema, revision: z.number().int().nonnegative() }).strict(), body);
    return this.cad.mapRecipe(this.user(req), numberId(id), value.recipe, value.revision, key);
  }
  @ApiOperation({ summary: 'Get the CAD workspace for an order' })
  @Get('orders/:id')
  workspace(@Req() req: RequestWithCurrentUser, @Param('id') id: string) { return this.cad.workspace(this.user(req), numberId(id)); }
  @ApiOperation({ summary: 'Create and render the original CAD variant' })
  @Post('orders/:id/render')
  create(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string) { return this.cad.create(this.user(req), numberId(id), key); }
  @ApiOperation({ summary: 'Capture an order source snapshot' })
  @Post('orders/:id/source')
  source(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string) { return this.cad.source(this.user(req), numberId(id), key); }
  @ApiOperation({ summary: 'Save a CAD variant revision' })
  @Post('variants/:id/save')
  save(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const v = parse(saveBody, body); return this.cad.save(this.user(req), uuid(id), v.version, v.groups, v.sourceIds, key);
  }
  @ApiOperation({ summary: 'Fork own draft from an exact archived CAD revision' })
  @Post('variants/:id/fork')
  fork(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const v = parse(saveBody.extend({ name: humanName(100, 1) }).strict(), body);
    return this.cad.fork(this.user(req), uuid(id), v.version, v.name, v.groups, v.sourceIds, key);
  }
  @ApiOperation({ summary: 'Preview up to twenty CAD parts without export artifacts' })
  @Post('variants/:id/preview')
  preview(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Body() body: unknown) {
    const v = parse(versionBody.extend({ groups: z.array(cadGroupSchema).min(1).max(20) }).strict(), body);
    return this.cad.preview(this.user(req), uuid(id), v.version, v.groups);
  }
  @ApiOperation({ summary: 'Review CAD export eligibility and current source differences' })
  @Post('variants/:id/preflight')
  preflight(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    return this.cad.preflight(this.user(req), uuid(id), parse(versionBody, body).version, key);
  }
  @ApiOperation({ summary: 'Request a scoped approval for one frozen CAD part' })
  @Post('variants/:id/approve')
  approve(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const v = parse(versionBody.extend({ groupId: z.string().uuid(), manufacturingHash: z.string().regex(/^[a-f0-9]{64}$/), reason: z.string().trim().min(1).max(1000) }).strict(), body);
    return this.cad.requestApproval(this.user(req), uuid(id), v.version, v.groupId, v.manufacturingHash, v.reason, key);
  }
  @ApiOperation({ summary: 'Get the durable CAD approval receipt status' })
  @Get('approval-commands/:id')
  approval(@Req() req: RequestWithCurrentUser, @Param('id') id: string) { return this.cad.approvalStatus(this.user(req), uuid(id)); }
  @ApiOperation({ summary: 'Compare CAD sources with current order details' })
  @Get('variants/:id/source-status')
  sourceStatus(@Req() req: RequestWithCurrentUser, @Param('id') id: string) { return this.cad.sourceStatus(this.user(req), uuid(id)); }
  @ApiOperation({ summary: 'Clone a CAD variant' })
  @Post('variants/:id/clone')
  clone(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const v = parse(cloneBody, body); return this.cad.clone(this.user(req), uuid(id), v.name, v.refresh, key);
  }
  @ApiOperation({ summary: 'Render a CAD variant revision' })
  @Post('variants/:id/render')
  render(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    return this.cad.render(this.user(req), uuid(id), parse(versionBody, body).version, key);
  }
  @ApiOperation({ summary: 'Get the render run for a CAD revision' })
  @Get('variants/:id/runs/:revision')
  run(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Param('revision') revision: string) { return this.cad.run(this.user(req), uuid(id), numberId(revision)); }
  @ApiOperation({ summary: 'Request an approved CAD production package' })
  @Post('variants/:id/package')
  package(@Req() req: RequestWithCurrentUser, @Param('id') id: string, @Headers('idempotency-key') key: string, @Body() body: unknown) {
    const v = parse(packageBody, body);
    return this.cad.requestPackage(this.user(req), uuid(id), v.version, key, v.reviewId, v.acknowledgeStale);
  }
  @ApiOperation({ summary: 'List one page of CAD run artifact metadata' })
  @Get('runs/:runId/files')
  files(@Req() req: RequestWithCurrentUser, @Param('runId') runId: string, @Query('offset') offset: string) {
    return this.cad.files(this.user(req), uuid(runId), parse(z.coerce.number().int().min(0).max(20000), offset ?? 0));
  }
  @ApiOperation({ summary: 'List one page of unresolved CAD run checks' })
  @Get('runs/:runId/readiness')
  readiness(@Req() req: RequestWithCurrentUser, @Param('runId') runId: string, @Query('offset') offset: string) {
    return this.cad.readiness(this.user(req), uuid(runId), parse(z.coerce.number().int().min(0).max(5000), offset ?? 0));
  }
  @ApiOperation({ summary: 'Download an artifact from an approved CAD run' })
  @Get('runs/:runId/artifacts/:id')
  async download(@Req() req: RequestWithCurrentUser, @Param('runId') runId: string, @Param('id') id: string, @Query('reviewId') reviewId: string, @Res() res: Response) {
    const response = await this.cad.download(this.user(req), uuid(runId), parse(z.string().regex(/^[a-z0-9]{32}$/), id), uuid(reviewId));
    res.setHeader('Content-Type', response.headers.get('Content-Type') ?? 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'attachment');
    res.send(Buffer.from(await response.arrayBuffer()));
  }
}
