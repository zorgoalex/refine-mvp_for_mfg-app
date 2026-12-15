import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOkResponse, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CorelService } from './corel.service';

const auth = (scheme = 'Corel') => ApiHeader({ name: 'Authorization', required: true, description: scheme + ' <secret>' });

@ApiTags('CorelDRAW')
@Controller('corel')
export class CorelController {
  constructor(@Inject(CorelService) private readonly service: CorelService) {}

  @Post('pair') @HttpCode(200)
  @ApiOkResponse({ description: 'Одноразовые secret и code на 120 секунд' })
  pair(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('pair', req, res);
  }

  @Post('approve') @HttpCode(200) @ApiBearerAuth()
  @ApiBody({ schema: { type: 'object', required: ['code', 'expect'],
    properties: { code: { type: 'string', pattern: '^[A-F0-9]{10}$' }, expect: { type: 'string' } } } })
  approve(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('approve', req, res);
  }

  @Post('exchange') @HttpCode(200) @auth('CorelPair')
  @ApiOkResponse({ description: 'Однократная выдача token на 30 минут' })
  exchange(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('exchange', req, res);
  }

  @Post('logout') @HttpCode(200) @auth()
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('logout', req, res);
  }

  @Get('orders') @auth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'before', required: false, type: String })
  @ApiOkResponse({ description: 'items до 50 заказов, before для следующей страницы или null' })
  search(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('search', req, res);
  }

  @Get('orders/:key/details') @auth()
  @ApiParam({ name: 'key', type: String })
  @ApiOkResponse({ description: 'order_id, revision, count и все items в порядке позиций' })
  details(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('details', req, res);
  }
}
