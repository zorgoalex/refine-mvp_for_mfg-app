import { Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiSecurity, ApiBody, ApiHeader, ApiOkResponse, ApiOperation, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { CorelService } from './corel.service';

const auth = (scheme = 'Corel') => ApiHeader({ name: 'Authorization', required: true, description: scheme + ' <secret>' });

@ApiTags('CorelDRAW')
@Controller()
export class CorelController {
  constructor(@Inject(CorelService) private readonly service: CorelService) {}

  @Post('corel/pair') @HttpCode(200)
  @ApiOkResponse({ description: 'Одноразовые secret и code на 120 секунд' })
  @ApiOperation({ summary: 'Получить одноразовый код подключения CorelDRAW' })
  pair(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('pair', req, res);
  }

  @Post('auth/corel/approve') @HttpCode(200)
  @ApiSecurity({ bearerAuth: [], erp_refresh_token: [] })
  @ApiBody({ schema: { type: 'object', required: ['code', 'expect'], additionalProperties: false,
    not: { required: ['shift', 'cancel'] },
    properties: {
      code: { type: 'string', pattern: '^[A-F0-9]{10}$' },
      expect: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
      shift: { type: 'boolean', default: false },
      cancel: { type: 'boolean', enum: [true] },
    } } })
  @ApiOperation({ summary: 'Подтвердить или отменить подключение в браузере' })
  @ApiOkResponse({ description: 'При подтверждении approved=true, при отмене approved=false' })
  approve(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('approve', req, res);
  }

  @Post('corel/exchange') @HttpCode(200) @auth('CorelPair')
  @ApiOkResponse({ description: 'Однократная выдача token на 30 минут или до 24 часов при shift=true' })
  @ApiOperation({ summary: 'Обменять подтверждённый код на сеанс CorelDRAW' })
  exchange(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('exchange', req, res);
  }

  @Post('corel/logout') @HttpCode(200) @auth()
  @ApiOperation({ summary: 'Завершить сеанс CorelDRAW' })
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('logout', req, res);
  }

  @Get('corel/orders') @auth()
  @ApiQuery({ name: 'search', required: false, type: String })
  @ApiQuery({ name: 'before', required: false, type: String })
  @ApiOkResponse({ description: 'items до 50 заказов, before для следующей страницы или null' })
  @ApiOperation({ summary: 'Найти доступные заказы с МДФ по началу номера' })
  search(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('search', req, res);
  }

  @Get('corel/orders/:key/details') @auth()
  @ApiParam({ name: 'key', type: String })
  @ApiOkResponse({ description: 'order_id, revision, count и все items в порядке позиций' })
  @ApiOperation({ summary: 'Получить все позиции заказа в порядке отрисовки' })
  details(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.service.handle('details', req, res);
  }
}
