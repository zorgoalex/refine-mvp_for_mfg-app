import { Controller, Get, Inject, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiError } from '../../../common/errors/api-error';
import type { RequestWithCurrentUser } from '../../../permissions/current-user';
import { PermissionsGuard } from '../../../permissions/permissions.guard';
import { RequirePermissions } from '../../../permissions/require-permissions.decorator';
import { PgLabelPrintOrdersRepository, type OrderFolder } from '../adapters/pg-label-print-orders-repository';
import { PgLabelPrintSawOrdersRepository, type LabelPrintFolderLinks } from '../adapters/pg-label-print-saw-orders-repository';
import {
  LABEL_PRINT_ORDER_STATES, LABEL_PRINT_ORDERS_PERIOD_MAX_DAYS, orderProgress, ordersPeriod, type LabelPrintOrderState, type OrderProgress,
} from '../domain/label-print-orders';
import { LabelPrintRuntimeConfigService } from '../label-print-runtime-config.service';

export const LABEL_PRINT_ORDERS_PAGE_MAX = 200;
/** Labels listed in an opened order at most; the numbers are counted over all of them. */
export const LABEL_PRINT_ORDER_LABELS_MAX = 5000;

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;
const single = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const invalid = (message: string) => new ApiError(422, 'VALIDATION_ERROR', message);

export function parseOrdersQuery(query: Record<string, unknown>, now: Date) {
  const positive = (value: unknown, fallback: number, max: number): number => {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 1 ? Math.min(parsed, max) : fallback;
  };
  const offset = single(query.tzOffset) ?? '0';
  if (!/^-?\d{1,3}$/.test(offset) || Math.abs(Number(offset)) > 840) throw invalid('Некорректный часовой пояс');
  const period = ordersPeriod({ dateFrom: single(query.dateFrom), dateTo: single(query.dateTo), tzOffset: Number(offset) }, now);
  if (!period) throw invalid(`Некорректный период: начало не позже конца, не больше ${LABEL_PRINT_ORDERS_PERIOD_MAX_DAYS} дней`);
  const state = single(query.state);
  if (state !== undefined && !(LABEL_PRINT_ORDER_STATES as readonly string[]).includes(state)) throw invalid('Неизвестное состояние заказа');
  const station = Number(query.stationId);
  return {
    ...period, stationId: Number.isSafeInteger(station) && station > 0 ? station : null, q: single(query.q)?.slice(0, 200) ?? null,
    state: (state ?? null) as LabelPrintOrderState | null, unfinished: query.unfinished === 'true',
    page: positive(query.page, 1, 100_000), pageSize: positive(query.pageSize, 50, LABEL_PRINT_ORDERS_PAGE_MAX),
  };
}

/** The tab «Заказы» of «Печать бирок»: the progress of every order folder of the saw centre and its maps. Reads only. */
@ApiTags('Label print')
@ApiBearerAuth('bearerAuth')
@Controller()
@UseGuards(PermissionsGuard)
export class LabelPrintOrdersController {
  constructor(
    @Inject(PgLabelPrintOrdersRepository) private readonly orders: PgLabelPrintOrdersRepository,
    @Inject(PgLabelPrintSawOrdersRepository) private readonly sawOrders: PgLabelPrintSawOrdersRepository,
    @Inject(LabelPrintRuntimeConfigService) private readonly config: LabelPrintRuntimeConfigService,
  ) {}

  @ApiOperation({ summary: 'Order folders of the saw centre: labels printed of all, maps finished of all, state' })
  @Get('label-print/orders') @RequirePermissions(['label_print.view'])
  async list(@Query() query: Record<string, unknown>, @Req() request: RequestWithCurrentUser) {
    this.requireEnabled();
    const now = new Date();
    const parsed = parseOrdersQuery(query, now);
    // The numbers and the links of one state of the database.
    return this.orders.snapshot(async (tx) => {
      const all = (await this.orders.folders({ from: parsed.from, to: parsed.to, stationId: parsed.stationId, q: parsed.q }, tx))
        .map((folder) => ({ folder, progress: orderProgress(folder, now) }));
      // Counted before the state filters, so the numbers on them do not change when one is pressed.
      const counts = Object.fromEntries([['all', all.length], ...LABEL_PRINT_ORDER_STATES.map((state) => [state, 0])]) as Record<'all' | LabelPrintOrderState, number>;
      for (const { progress } of all) counts[progress.state] += 1;
      const shown = all
        .filter(({ progress }) => (parsed.state === null || progress.state === parsed.state) && (!parsed.unfinished || progress.state !== 'done'))
        .sort((a, b) => (b.progress.lastPrintAt?.getTime() ?? 0) - (a.progress.lastPrintAt?.getTime() ?? 0)
          || a.folder.stationId - b.folder.stationId || (a.folder.orderFolder < b.folder.orderFolder ? -1 : 1));
      const page = shown.slice((parsed.page - 1) * parsed.pageSize, parsed.page * parsed.pageSize);
      const permissions = request.user?.permissions ?? [];
      const links = await this.sawOrders.folderLinks(page.map(({ folder }) => folder),
        { sawOrders: permissions.includes('bazis_saw_orders.view'), cutSets: permissions.includes('cut.view') }, tx);
      const linkOf = new Map(links.map((link) => [`${link.stationId}:${link.orderFolder}`, link]));
      return {
        total: shown.length, page: parsed.page, pageSize: parsed.pageSize, counts,
        items: page.map(({ folder, progress }) => orderRow(folder, progress, linkOf.get(`${folder.stationId}:${folder.orderFolder}`))),
      };
    });
  }

  @ApiOperation({ summary: 'Maps of one order folder: missing labels and the labels printed' })
  @Get('label-print/orders/maps') @RequirePermissions(['label_print.view'])
  async maps(@Query() query: Record<string, unknown>) {
    this.requireEnabled();
    const stationId = Number(query.stationId);
    const orderFolder = typeof query.orderFolder === 'string' ? query.orderFolder : '';
    if (!Number.isSafeInteger(stationId) || stationId <= 0 || orderFolder.length < 1 || orderFolder.length > 400) throw invalid('Не указан заказ');
    return this.orders.snapshot(async (tx) => {
      const [folder] = await this.orders.folders({ stationId, orderFolder }, tx);
      if (!folder) throw new ApiError(404, 'NOT_FOUND', 'Заказ не найден');
      const progress = orderProgress(folder, new Date());
      const labels = await this.orders.printedLabels(stationId, orderFolder, tx);
      const sheets = new Map((await this.orders.sheets(stationId, orderFolder, tx)).map((sheet) => [sheet.mapFolder, sheet]));
      const estimates = new Map((await this.orders.bazisEstimates(stationId, orderFolder,
        progress.maps.filter((map) => map.kind === 'no_summary').map((map) => map.mapFolder), tx)).map((item) => [item.mapFolder, item]));
      const facts = new Map(folder.maps.map((map) => [map.mapFolder, map]));
      const printedOf = new Map<string, number[]>();
      for (const label of labels) {
        const numbers = printedOf.get(label.mapFolder);
        if (numbers) numbers.push(label.labelNo);
        else printedOf.set(label.mapFolder, [label.labelNo]);
      }
      return {
        snapshotAt: iso(folder.snapshotAt),
        maps: progress.maps.map((map) => {
          // The sheet a kind without known labels once had says nothing about what is missing now.
          const sheet = map.labels === null ? undefined : sheets.get(map.mapFolder);
          const printed = printedOf.get(map.mapFolder) ?? [];
          const printedSet = new Set(printed);
          const sheetSet = new Set(sheet?.labelNos ?? []);
          const fact = facts.get(map.mapFolder)!;
          const estimate = estimates.get(map.mapFolder);
          return {
            ...map, fileName: sheet?.fileName ?? null, reprints: fact.reprints, lastPrintAt: iso(fact.lastPrintAt),
            missingLabels: sheet ? sheet.labelNos.filter((no) => !printedSet.has(no)) : [],
            extraLabels: sheet ? printed.filter((no) => !sheetSet.has(no)) : [],
            bazis: estimate ? { labels: estimate.labels, printed: estimate.printed } : null,
          };
        }),
        truncated: labels.length > LABEL_PRINT_ORDER_LABELS_MAX,
        labels: labels.slice(0, LABEL_PRINT_ORDER_LABELS_MAX)
          .map((label) => ({ ...label, firstPrintAt: iso(label.firstPrintAt), lastPrintAt: iso(label.lastPrintAt) })),
      };
    });
  }

  private requireEnabled(): void {
    if (!this.config.get().enabled) throw new ApiError(503, 'LABEL_PRINT_DISABLED', 'Раздел «Печать бирок» сейчас выключен');
  }
}

function orderRow(folder: OrderFolder, progress: OrderProgress, link: LabelPrintFolderLinks | undefined) {
  const { maps: _maps, firstPrintAt, lastPrintAt, ...numbers } = progress;
  return {
    stationId: folder.stationId, stationTitle: folder.stationTitle, orderFolder: folder.orderFolder, ...numbers,
    snapshotAt: iso(folder.snapshotAt), firstPrintAt: iso(firstPrintAt), lastPrintAt: iso(lastPrintAt),
    sawOrderId: link?.sawOrderId ?? null, cutSet: link?.cutSet ?? null,
  };
}
