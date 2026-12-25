import { createHash } from 'node:crypto';
import { ApiError } from '../../../common/errors/api-error';
import { auditService } from '../../../common/audit/audit.service';
import { DatabaseService } from '../../../database/database.service';
import type { DatabaseClient, TransactionClient } from '../../../database/database.types';
import type { CurrentUser } from '../../../permissions/current-user';
import type { OrderTransactionService } from '../../orders/application/order-transaction.service';
import type { OrderDto } from '../../orders/dto/order.dto';
import type { SaveOrderDetailDto, SaveOrderDto } from '../../orders/dto/save-order.dto';
import { PgOrderReadRepository } from '../../orders/adapters/pg-order-read-repository';
import { reconcileBazisPanelOrderLinks } from '../../orders/adapters/pg-bazis-panel-order-link-reconciler';
import { buildBazisCutXls, buildBazisCutXlsFromTemplate } from '../../bazis-cut/application/bazis-xls-writer';
import { ExportTemplatesService } from '../../export-templates/application/export-templates.service';
import {
  mapBazisCutSnapshotFields,
  resolveBazisDetailLabels,
} from '../../bazis-cut/application/bazis-cut-snapshot-mapper';
import type { ParsedBazisMillingUsage, ParsedBazisNode } from '../application/bazis-xml-parser';
import { matchBazisDesignEngineer } from '../application/bazis-design-engineer';
import type {
  AddToOrderCommand,
  BazisRepositoryPort,
  BuildOrderDraftCommand,
  CreateOrderFromDraftCommand,
  CreateOrderFromRevisionCommand,
  DeleteBazisProjectInput,
  ExportBazisCutXlsCommand,
  ImportRevisionCommand,
  RenameBazisProjectInput,
  SetBazisProjectDesignEngineerInput,
  SetNodeNotesInput,
} from '../application/bazis.types';
import {
  bazisReferenceLookupKey,
  buildDraftDetails,
  clientKeyForNode,
  collectUnmappedMaterialNames,
  collectUnresolvedMillingNames,
  UNMAPPED_MILLING_SUFFIX,
  computeTargetOrderDuplicates,
  normalizeBazisReferenceName,
  orderDtoToSaveDto,
  panelCustomFilmName,
  panelCustomMillingName,
  panelCustomPaintName,
  panelFilmNameCandidates,
  panelLegacyLookupFilmName,
  panelLookupFilmName,
} from './bazis-order-draft';
import type { BazisDraftReferenceLookup } from './bazis-order-draft';
import {
  BAZIS_NAME_NORMALIZED_SQL,
  lockMillingMappingNames,
  syncMillingMappingSpellings,
  upsertMaterialMappingRow,
} from './bazis-material-mapping-writes';
import {
  assertCardCreatable,
  assertCardWritable,
  attachXmlToCard,
  createCardForXml,
  detachXmlFromCard,
  fillCardDesignEngineer,
  linkOrderToCard,
  lockCard,
  lockXmlProjectWithCard,
  resolveCard,
  type CardWriteContext,
  type LockedCard,
  type XmlProjectCardState,
} from './bazis-project-card';
import type {
  BazisAddToOrderResponseDto,
  BazisRevisionEstimateDto,
  BazisImportResponseDto,
  BazisOrderDraftResponseDto,
  BazisProjectDeleteResponseDto,
  BazisProjectDesignEngineerDto,
  BazisNodeCardDto,
  BazisNodeNotesDto,
  BazisNodeSearchItemDto,
  BazisNodeSearchResponseDto,
  BazisProjectCardDto,
  BazisProjectListItemDto,
  BazisProjectNameDto,
  BazisMillingUsageDto,
  BazisRevisionMaterialsSummaryDto,
  BazisRevisionOrderDto,
  BazisTreeNodeDto,
  CreateOrderFromRevisionResponseDto,
  MaterialMappingDto,
  UpsertMaterialMappingDto,
} from '../dto/bazis.dto';
import {
  BazisAddToOrderConflictError,
  BazisIdempotencyFailedError,
  BazisIdempotencyInProgressError,
  BazisIdempotencyKeyReusedError,
  BazisNoPanelsSelectedError,
  BazisNodeNotFoundError,
  BazisProjectCardChangedError,
  BazisProjectCardMismatchError,
  BazisProjectHasOrdersError,
  BazisProjectNotFoundError,
  BazisReferenceNotFoundError,
  BazisRevisionDuplicateError,
  BazisRevisionNotFoundError,
  BazisUnmappedMaterialsError,
} from '../errors/bazis.errors';

const SOURCE = 'backend-bazis-command';
export const MAX_BAZIS_REVISIONS_PER_PROJECT = 3;
const CREATE_ORDER_FROM_REVISION_COMMAND_NAME = 'bazis.create_order';
const CREATE_ORDER_FROM_DRAFT_COMMAND_NAME = 'bazis.create_order_from_draft';
const ADD_TO_ORDER_COMMAND_NAME = 'bazis.add_to_order';
const STALE_PROCESSING_MS = 10 * 60 * 1000;

// raw_json — plain jsonb без shape-constraint: legacy/битая строка не должна
// валить endpoint. Каждый источник — под jsonb_typeof-guard.
const jsonArrayOrEmpty = (expression: string): string =>
  `CASE WHEN jsonb_typeof(${expression}) = 'array' THEN ${expression} ELSE '[]'::jsonb END`;

// Число кромок панели = записи «Кромка» по 4 контейнерам (зеркало FE parseNodeRaw.edges).
const EDGE_COUNT_SQL = `(
    jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'СписокКромок1'->'Кромка'`)})
  + jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'СписокКромок2'->'Кромка'`)})
  + jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'СписокКромок3'->'Кромка'`)})
  + jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'СписокКромок4'->'Кромка'`)})
)::int`;

// Присадка = есть записи отверстий: контейнер «Отверстия->Отверстие» + прямой
// массив «Отверстие» (fallback, зеркало parseNodeRaw.holes).
const HAS_DRILLING_SQL = `(
    jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'Отверстия'->'Отверстие'`)})
  + jsonb_array_length(${jsonArrayOrEmpty(`n.raw_json->'Отверстие'`)})
) > 0`;

// Название плёнки пласти как в bazis-panel-film.parseBazisFaceFilmName: «Экспорт фасадов»
// пишет поставщика отдельной строкой («Название⏎Поставщик») → «Название; Поставщик».
// В штатном экспорте переводов строк нет — название только обрезается по краям.
const BAZIS_FACE_FILM_NAME_SQL = `regexp_replace(
          btrim(e.elem->>'Наименование', ' ' || chr(9) || chr(10) || chr(13)),
          '[[:space:]]*[' || chr(10) || chr(13) || ']+[[:space:]]*',
          '; ',
          'g'
        )`;

// Общий SELECT-фрагмент для ОБОИХ tree-запросов (getTreeChildren + listAllTreeNodes).
const TREE_NODE_EXTRA_SELECT = `n.notes,
             n.raw_json->'ПользовательскиеСвойства' AS user_properties,
             n.raw_json->'Свойство' AS legacy_user_properties,
             n.raw_json->'ОблицовкаПласти1' AS face_coating_1,
             n.raw_json->'ОблицовкаПласти2' AS face_coating_2,
             ${EDGE_COUNT_SQL} AS edge_count,
             ${HAS_DRILLING_SQL} AS has_drilling`;

interface PruneCandidateRow {
  bazis_revision_id: number | string;
  revision_no: number | string;
  file_name: string | null;
  file_size: number | string | null;
  xml_sha256: string;
  bazis_version: string | null;
  product_name: string | null;
  product_price: number | string | null;
  summary_json: Record<string, unknown> | null;
  imported_by: number | string | null;
  imported_at: string | null;
  request_id: string | null;
  nodes_count: number | string;
}

interface ProjectListRow {
  bazis_project_id: number | string;
  project_id: number | string;
  project_name: string;
  name: string;
  revisions_count: number | string;
  last_revision_no: number | string | null;
  last_imported_at: string | null;
  bazis_order_no: string | null;
  design_engineer_id: number | string | null;
  design_engineer_name: string | null;
  design_engineer_xml_name: string | null;
  design_engineer_source: 'xml' | 'manual' | null;
  linked_order_ids: Array<number | string> | null;
  linked_orders?: Array<{ orderId: number | string; orderName: string | null; orderDeleted?: boolean | null }> | null;
  doweling_order_id: number | string | null;
  card_name: string | null;
  card_order_ids: Array<number | string> | null;
}

interface ProjectRevisionRow {
  bazis_revision_id: number | string;
  revision_no: number | string;
  file_name: string | null;
  file_size: number | string | null;
  xml_sha256: string;
  product_name: string | null;
  product_price: number | string | null;
  summary_json: Record<string, number>;
  imported_at: string;
}

interface TreeNodeRow {
  bazis_node_id: number | string;
  parent_node_id: number | string | null;
  seq: number | string;
  node_kind: string;
  object_type: string | null;
  name: string | null;
  detail_code: string | null;
  position: string | null;
  designation: string | null;
  product_order_no: string | null;
  quantity: number | string | null;
  cumulative_quantity: number | string | null;
  length_mm: number | string | null;
  width_mm: number | string | null;
  thickness_mm: number | string | null;
  main_material_name: string | null;
  notes: string | null;
  user_properties: unknown;
  legacy_user_properties: unknown;
  face_coating_1: unknown;
  face_coating_2: unknown;
  edge_count: number | string;
  has_drilling: boolean;
  linked_orders: Array<{ orderId: number | string; orderName: string | null; orderDeleted?: boolean | null }> | null;
  linked_bazis_cut_sets: Array<{ bazisCutSetId: number | string; name: string | null }> | null;
  children_count: number | string;
}

interface MaterialMappingRow {
  bazis_material_mapping_id: number | string;
  source_kind: string;
  bazis_name: string;
  target_kind: string;
  sheet_material_type_id: number | string | null;
  film_id: number | string | null;
  edge_type_id: number | string | null;
  milling_type_id: number | string | null;
}

interface BazisCommandIdempotencyRow<TResponse = unknown> {
  idempotency_key: string;
  request_hash: string;
  response_json: TResponse | string | null;
  status: string;
  created_at: string;
}

interface RevisionProjectRow {
  bazis_revision_id: number | string;
  bazis_project_id: number | string;
  project_id: number | string;
  bazis_project_name: string;
  revision_bazis_order_no: string | null;
  project_client_id: number | string | null;
  client_name: string | null;
  design_engineer_id: number | string | null;
  design_engineer_name: string | null;
  root_product_count: number | string;
}

interface DraftNodeLookupRow {
  bazis_node_id: number | string;
  object_type: string | null;
}

interface SelectedPanelRow {
  bazis_node_id: number | string;
  object_type: string | null;
  name: string | null;
  position: string | null;
  designation: string | null;
  cumulative_quantity: number | string | null;
  length_mm: number | string | null;
  width_mm: number | string | null;
  texture_orientation: string | null;
  main_material_name: string | null;
  product_name: string | null;
  product_order_no: string | null;
  raw_json: Record<string, unknown> | null;
}

interface NodeCardRow {
  bazis_node_id: number | string;
  revision_id: number | string;
  parent_node_id: number | string | null;
  seq: number | string;
  node_kind: string;
  object_type: string | null;
  name: string | null;
  detail_code: string | null;
  position: string | null;
  designation: string | null;
  quantity: number | string | null;
  cumulative_quantity: number | string | null;
  length_mm: number | string | null;
  width_mm: number | string | null;
  height_mm: number | string | null;
  thickness_mm: number | string | null;
  price: number | string | null;
  is_rectangular: boolean | null;
  texture_orientation: string | null;
  main_material_name: string | null;
  notes: string | null;
  raw_json: Record<string, unknown> | null;
  children_count: number | string;
  bazis_project_id: number | string;
  revision_no: number | string;
  project_id: number | string;
}

interface SearchRow {
  bazis_node_id: number | string;
  node_kind: string;
  object_type: string | null;
  name: string | null;
  position: string | null;
  designation: string | null;
  main_material_name: string | null;
  ancestor_id: number | string;
  ancestor_name: string | null;
  depth: number | string;
}

interface NodeOrderLinkRow {
  order_id: number | string;
  order_detail_id: number | string | null;
  mapping_kind: string;
  order_delete_flag: boolean | null;
}

interface MaterialLookupRow {
  source_kind: string;
  name: string;
  target_kind: string;
  sheet_material_type_id: number | string | null;
  film_id: number | string | null;
  edge_type_id: number | string | null;
  milling_type_id: number | string | null;
}

interface PanelReferenceLookupRow {
  reference_kind: 'film' | 'milling';
  reference_id: number | string;
  name: string;
}

interface CutExportReferenceRow {
  reference_kind: 'sheet' | 'film' | 'milling';
  reference_id: number | string;
  reference_name: string;
  thickness_mm: number | string | null;
}

interface PanelsSummaryRow {
  sheet_material_type_name?: string | null;
  main_material_name: string | null;
  panel_count: number | string;
  total_quantity: number | string;
  total_area_m2: number | string;
  target_kind: string | null;
  sheet_material_type_id: number | string | null;
}

interface HardwareSummaryRow {
  name: string | null;
  total_quantity: number | string;
}

interface RawUsageRow {
  total_length_mm?: string | number | null;
  name: string;
  usage_count: number | string;
}

interface RevisionOrderRow {
  order_id: number | string;
  order_name: string | null;
  order_delete_flag: boolean | null;
  created_at: string;
  nodes_mapped: number | string;
  details_created: number | string;
}

type BazisOrderTransactions = Pick<OrderTransactionService, 'create'> &
  Partial<Pick<OrderTransactionService, 'update'>>;

export class PgBazisRepository implements BazisRepositoryPort {
  constructor(
    private readonly database: DatabaseService,
    private readonly orderTransactions?: BazisOrderTransactions,
    // Паритет с orders-модулем: SP3 sheet-колонки в read-пути гейтятся тем же
    // BACKEND_SHEET_ORDERS_READS, а не захардкоженным default'ом.
    private readonly sheetOrdersReads: boolean = true,
    private readonly exportTemplates?: ExportTemplatesService,
  ) {}

  async importRevision(command: ImportRevisionCommand): Promise<BazisImportResponseDto> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, command.currentUser.id);
      const requestId = requestIdOrFallback(command.requestId, 'bazis-import');
      const bazisOrderNo =
        command.parsed.bazisOrderNo ?? firstRootProductOrderNo(command.parsed.nodes);
      const warnings: string[] = [];
      const activeEmployees = await tx.query<{ employee_id: number | string; full_name: string }>(
        `
        SELECT employee_id, full_name
        FROM employees
        WHERE is_active = true
        ORDER BY employee_id
        `,
      );
      const xmlDesignEngineer = matchBazisDesignEngineer(
        command.parsed.designEngineerName,
        activeEmployees.rows.map((row) => ({
          employeeId: Number(row.employee_id),
          fullName: row.full_name,
        })),
      );
      if (command.parsed.designEngineerName && !xmlDesignEngineer) {
        warnings.push(
          `Конструктор «${command.parsed.designEngineerName}» из XML не найден однозначно в справочнике сотрудников`,
        );
      }

      // Route /bazis/cards/imports: idempotency first (a lost answer and a retry give the same XML project and card),
      // then the locks group → card → XML project (plan v8 §0a). The legacy route keeps the previous behaviour.
      const cardsRoute = command.cards ?? null;
      const cardContext: CardWriteContext = { database: this.database, tx, currentUser: command.currentUser, requestId, source: SOURCE };
      if (cardsRoute) {
        const idempotency = await reconcileBazisIdempotency<BazisImportResponseDto>(tx, {
          currentUser: command.currentUser,
          idempotencyKey: cardsRoute.idempotencyKey,
          commandName: 'bazis.import',
          requestHash: createHash('sha256').update(JSON.stringify([
            command.currentUser.id, command.xmlSha256, command.projectId, command.bazisProjectId, cardsRoute.dowelingOrderId,
          ])).digest('hex'),
          entityType: 'bazis_project',
        });
        if (idempotency.completedResponse) {
          return idempotency.completedResponse;
        }
      }
      let requestedCard: LockedCard | null = null;
      let cardState: XmlProjectCardState | null = null;
      const requestedCardId = cardsRoute?.dowelingOrderId ?? null;
      if (command.bazisProjectId != null) {
        // A new revision of an existing XML project, on both routes (R1 #1): group → every card involved (the current
        // one, the candidates and the requested one, as one id-ordered set, R1 #4) → XML project.
        cardState = await lockXmlProjectWithCard(tx, command.bazisProjectId, requestedCardId == null ? [] : [requestedCardId]);
        if (requestedCardId != null) requestedCard = cardState.cards.get(requestedCardId) ?? null;
        if (cardState.linkedCardId !== null) {
          if (requestedCardId != null && requestedCardId !== cardState.linkedCardId) {
            throw new BazisProjectCardMismatchError(command.bazisProjectId, cardState.linkedCardId, requestedCardId);
          }
          // The XML of a card changes the card: its right and scope, on the legacy route too.
          await assertCardWritable(cardContext, cardState.linkedCardId);
        }
      } else if (requestedCardId != null) {
        if (command.projectId == null) throw new BazisReferenceNotFoundError('projectId');
        await tx.query('SELECT project_id FROM projects WHERE project_id = $1 FOR SHARE', [command.projectId]);
        requestedCard = await lockCard(tx, requestedCardId);
      }
      if (requestedCardId != null) {
        if (!requestedCard) {
          throw new ApiError(404, 'BAZIS_PROJECT_CARD_NOT_FOUND', 'Базис-проект не найден', { dowelingOrderId: requestedCardId });
        }
        if (requestedCard.deleted) {
          throw new ApiError(409, 'BAZIS_PROJECT_CARD_INACTIVE', 'Базис-проект неактивен: включите его или выберите другой', {
            dowelingOrderId: requestedCard.cardId,
          });
        }
        if (requestedCard.cardId !== cardState?.linkedCardId) await assertCardWritable(cardContext, requestedCard.cardId);
      }

      let bazisProjectId = command.bazisProjectId;
      let projectId = command.projectId;
      let bazisProjectName: string;
      let effectiveDesignEngineerId = xmlDesignEngineer?.employeeId ?? null;
      let effectiveDesignEngineerSource: 'xml' | 'manual' | null = xmlDesignEngineer ? 'xml' : null;

      if (bazisProjectId != null) {
        const existing = await tx.query<{
          bazis_project_id: number;
          project_id: number;
          name: string;
          design_engineer_id: number | string | null;
          design_engineer_source: 'xml' | 'manual' | null;
        }>(
          `
          SELECT bazis_project_id, project_id, name, design_engineer_id, design_engineer_source
          FROM bazis_projects
          WHERE bazis_project_id = $1
          FOR UPDATE
          `,
          [bazisProjectId],
        );
        if (existing.rows.length === 0) {
          throw new BazisProjectNotFoundError(bazisProjectId);
        }
        projectId = Number(existing.rows[0].project_id);
        bazisProjectName = existing.rows[0].name;
        if (existing.rows[0].design_engineer_source === 'manual') {
          effectiveDesignEngineerId = nullableNumber(existing.rows[0].design_engineer_id);
          effectiveDesignEngineerSource = 'manual';
          await tx.query(
            `
            UPDATE bazis_projects
            SET design_engineer_xml_name = $2
            WHERE bazis_project_id = $1
            `,
            [bazisProjectId, command.parsed.designEngineerName],
          );
        } else {
          await tx.query(
            `
            UPDATE bazis_projects
            SET design_engineer_id = $2,
                design_engineer_xml_name = $3,
                design_engineer_source = CASE WHEN $2::bigint IS NULL THEN NULL ELSE 'xml' END
            WHERE bazis_project_id = $1
            `,
            [bazisProjectId, xmlDesignEngineer?.employeeId ?? null, command.parsed.designEngineerName],
          );
        }
      } else {
        if (projectId == null) {
          throw new BazisReferenceNotFoundError('projectId');
        }
        bazisProjectName = bazisOrderNo ?? projectNameFromFileName(command.fileName);
        const inserted = await tx.query<{ bazis_project_id: number | string }>(
          `
          INSERT INTO bazis_projects
            (project_id, name, created_by, design_engineer_id,
             design_engineer_xml_name, design_engineer_source)
          VALUES ($1, $2, $3, $4, $5, CASE WHEN $4::bigint IS NULL THEN NULL ELSE 'xml' END)
          RETURNING bazis_project_id
          `,
          [
            projectId,
            bazisProjectName,
            numericUserId(command.currentUser),
            xmlDesignEngineer?.employeeId ?? null,
            command.parsed.designEngineerName,
          ],
        );
        bazisProjectId = Number(inserted.rows[0].bazis_project_id);

        await auditService.record(tx, {
          event: 'bazis.project_created',
          entityType: 'bazis_project',
          entityId: String(bazisProjectId),
          actorUserId: command.currentUser.id,
          actorUsername: command.currentUser.username,
          actorRole: command.currentUser.role,
          requestId,
          source: SOURCE,
          relatedEntities: [
            { entityType: 'project', entityId: projectId },
            { entityType: 'bazis_project', entityId: bazisProjectId },
          ],
          before: {},
          after: {
            bazisProjectId,
            projectId,
            name: bazisProjectName,
            designEngineerId: effectiveDesignEngineerId,
            designEngineerXmlName: command.parsed.designEngineerName,
            designEngineerSource: effectiveDesignEngineerSource,
          },
          metadata: {
            source: SOURCE,
            action: 'bazis_project_create',
            requestId,
          },
        });
      }

      // The card of the XML project (route /bazis/cards/imports only).
      let cardId: number | null = cardState?.linkedCardId ?? null;
      // The card the XML project ends up with: the linked one, the requested one, the adopted candidate or a new one.
      let finalCard: LockedCard | null = cardId === null ? null : cardState?.cards.get(cardId) ?? null;
      if (cardsRoute && cardId === null && bazisProjectId != null && projectId != null) {
        const groupClientId = cardState?.groupClientId ?? Number((await tx.query<{ client_id: string | number }>(
          'SELECT client_id FROM projects WHERE project_id = $1', [projectId])).rows[0].client_id);
        const resolution = cardState ? resolveCard(cardState) : { kind: 'none' as const };
        if (requestedCard) {
          if (resolution.kind === 'adopt' && resolution.card.cardId !== requestedCard.cardId) {
            throw new BazisProjectCardMismatchError(bazisProjectId, resolution.card.cardId, requestedCard.cardId);
          }
          if (requestedCard.clientId !== groupClientId) {
            throw new ApiError(409, 'BAZIS_PROJECT_CLIENT_MISMATCH', 'Клиент Базис-проекта не совпадает с клиентом группы XML', {
              dowelingOrderId: requestedCard.cardId, bazisProjectId,
            });
          }
          await attachXmlToCard(cardContext, { bazisProjectId, projectId, card: requestedCard, origin: 'bazis_import' });
          cardId = requestedCard.cardId;
          finalCard = requestedCard;
        } else if (resolution.kind === 'adopt') {
          await assertCardWritable(cardContext, resolution.card.cardId);
          await attachXmlToCard(cardContext, { bazisProjectId, projectId, card: resolution.card, origin: 'adopt' });
          cardId = resolution.card.cardId;
          finalCard = resolution.card;
        } else if (command.currentUser.permissions.includes('doweling.create')) {
          // Without a design engineer too (migration 326): «Экспорт фасадов» carries none, it is set later.
          const card = await createCardForXml(cardContext, {
            bazisProjectId,
            projectId,
            groupClientId,
            name: bazisProjectName,
            designEngineerId: effectiveDesignEngineerId,
            productionStatusId: null,
            partsCount: 0,
            origin: 'bazis_import',
            clientSource: 'manual',
            createdKey: `bazis-import-card-${bazisProjectId}`,
          });
          cardId = card.cardId;
          finalCard = card;
        } else {
          warnings.push('Карточка Базис-проекта не создана: нет права на создание');
        }
      }
      // A card without a design engineer takes the one of this revision (a later XML with «Разработчик», or the manual
      // engineer of the XML project); the right to write an existing card is checked above.
      if (finalCard && bazisProjectId != null && effectiveDesignEngineerId != null) {
        await fillCardDesignEngineer(cardContext, {
          card: finalCard, designEngineerId: effectiveDesignEngineerId, origin: 'bazis_import', bazisProjectId,
        });
      }
      if (finalCard && !finalCard.deleted && finalCard.designEngineerId === null) {
        warnings.push('У Базис-проекта не указан конструктор: выберите его на странице XML-проекта');
      }

      const dupSame = await tx.query<{ revision_no: number | string }>(
        `
        SELECT revision_no
        FROM bazis_project_revisions
        WHERE bazis_project_id = $1 AND xml_sha256 = $2
        `,
        [bazisProjectId, command.xmlSha256],
      );
      if (dupSame.rows.length > 0) {
        throw new BazisRevisionDuplicateError(Number(dupSame.rows[0].revision_no));
      }

      const dupOther = await tx.query<{ bazis_project_id: number | string; name: string }>(
        `
        SELECT r.bazis_project_id, p.name
        FROM bazis_project_revisions r
        JOIN bazis_projects p ON p.bazis_project_id = r.bazis_project_id
        WHERE r.xml_sha256 = $1
        LIMIT 1
        `,
        [command.xmlSha256],
      );
      if (dupOther.rows.length > 0) {
        warnings.push(`Такой же файл уже импортирован в Базис-проект «${dupOther.rows[0].name}»`);
      }

      const revisionNoRow = await tx.query<{ next: number | string }>(
        `
        SELECT COALESCE(MAX(revision_no), 0) + 1 AS next
        FROM bazis_project_revisions
        WHERE bazis_project_id = $1
        `,
        [bazisProjectId],
      );
      const revisionNo = Number(revisionNoRow.rows[0].next);
      const revisionRow = await tx.query<{ bazis_revision_id: number | string }>(
        `
        INSERT INTO bazis_project_revisions
          (bazis_project_id, revision_no, file_name, file_size, xml_sha256, raw_xml,
           bazis_version, bazis_order_no, product_name, product_price, summary_json, imported_by, request_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13)
        RETURNING bazis_revision_id
        `,
        [
          bazisProjectId,
          revisionNo,
          command.fileName,
          command.fileSize,
          command.xmlSha256,
          command.rawXmlGzip,
          command.parsed.bazisVersion,
          bazisOrderNo,
          command.parsed.productName,
          command.parsed.productPrice,
          JSON.stringify(command.parsed.summary),
          numericUserId(command.currentUser),
          requestId,
        ],
      );
      const revisionId = Number(revisionRow.rows[0].bazis_revision_id);

      const idByIndex = new Map<number, number>();
      for (const node of command.parsed.nodes) {
        const parentId = node.parentIndex === null ? null : idByIndex.get(node.parentIndex) ?? null;
        const insertedNode = await tx.query<{ bazis_node_id: number | string }>(
          `
          INSERT INTO bazis_nodes
            (revision_id, parent_node_id, seq, node_kind, object_type, name, detail_code,
             position, designation, quantity, cumulative_quantity, length_mm, width_mm,
             height_mm, thickness_mm, price, is_rectangular, texture_orientation,
             main_material_name, raw_json)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
          RETURNING bazis_node_id
          `,
          [
            revisionId,
            parentId,
            node.seq,
            node.nodeKind,
            node.objectType,
            node.name,
            node.detailCode,
            node.position,
            node.designation,
            node.quantity,
            node.cumulativeQuantity,
            node.lengthMm,
            node.widthMm,
            node.heightMm,
            node.thicknessMm,
            node.price,
            node.isRectangular,
            node.textureOrientation,
            node.mainMaterialName,
            JSON.stringify(node.raw),
          ],
        );
        idByIndex.set(node.index, Number(insertedNode.rows[0].bazis_node_id));
      }

      await tx.query(
        `
        UPDATE bazis_projects
        SET current_revision_id = $1
        WHERE bazis_project_id = $2
        `,
        [revisionId, bazisProjectId],
      );

      // Project links are durable provenance. When a new current revision is
      // imported, project its already-linked ERP orders onto exact panels of
      // this revision before retention considers old revisions.
      const linkedOrderCandidates = await tx.query<{
        order_id: string | number;
        detail_ids: Array<string | number>;
      }>(
        `
        SELECT link.order_id,
               array_agg(detail.detail_id ORDER BY detail.detail_id) AS detail_ids
        FROM bazis_order_links link
        JOIN orders erp_order
          ON erp_order.order_id = link.order_id
         AND erp_order.delete_flag = false
        JOIN order_details detail
          ON detail.order_id = link.order_id
         AND detail.delete_flag = false
        WHERE link.bazis_project_id = $1
          AND NULLIF(btrim(detail.basis_project), '') IS NOT NULL
          AND NULLIF(btrim(detail.basis_designation), '') IS NOT NULL
          AND NULLIF(btrim(detail.basis_data), '') IS NOT NULL
          AND NULLIF(btrim(detail.detail_name), '') IS NOT NULL
        GROUP BY link.order_id
        ORDER BY link.order_id
        `,
        [bazisProjectId],
      );
      for (const linkedOrder of linkedOrderCandidates.rows) {
        const orderId = Number(linkedOrder.order_id);
        await reconcileBazisPanelOrderLinks(tx, {
          orderId,
          candidateDetailIds: linkedOrder.detail_ids.map(Number),
          source: 'revision_reprojection',
          currentUser: command.currentUser,
          requestId,
          idempotencyKey: `bazis-revision-${revisionId}-order-${orderId}-panel-links`,
        });
      }

      const lookup = command.parsed.materials.filter((material) => material.kindGuess !== 'hardware');
      const mapped = lookup.length
        ? await tx.query<{ source_kind: string; name: string }>(
            `
            SELECT source_kind, lower(bazis_name) AS name
            FROM bazis_material_mappings
            WHERE (source_kind, lower(bazis_name)) IN
                  (SELECT unnest($1::text[]), unnest($2::text[]))
            `,
            [lookup.map((material) => material.kindGuess), lookup.map((material) => material.name.toLowerCase())],
          )
        : { rows: [], rowCount: 0 };
      const mappedSet = new Set(mapped.rows.map((row) => `${row.source_kind}:${row.name}`));
      const unmappedMaterials: Array<{ name: string; kindGuess: string; usageCount: number }> = [
        ...lookup.filter(
          (material) => !mappedSet.has(`${material.kindGuess}:${material.name.toLowerCase()}`),
        ),
        // Фрезеровки, которых нет ни в справочнике (точное название), ни в сопоставлениях:
        // пользователь выбирает фрезеровку ERP на шаге «Материалы».
        ...(await findUnresolvedMillings(tx, command.parsed.millings ?? [])).map((milling) => ({
          name: milling.name,
          kindGuess: 'milling',
          usageCount: milling.usageCount,
        })),
      ];

      await auditService.record(tx, {
        event: 'bazis.revision_imported',
        entityType: 'bazis_revision',
        entityId: String(revisionId),
        actorUserId: command.currentUser.id,
        actorUsername: command.currentUser.username,
        actorRole: command.currentUser.role,
        requestId,
        source: SOURCE,
        relatedEntities: [
          { entityType: 'project', entityId: projectId ?? 0 },
          { entityType: 'bazis_project', entityId: bazisProjectId },
          { entityType: 'bazis_revision', entityId: revisionId },
        ],
        before: {},
        after: {
          revisionId,
          revisionNo,
          xmlSha256: command.xmlSha256,
          fileName: command.fileName,
          designEngineerId: effectiveDesignEngineerId,
          designEngineerXmlName: command.parsed.designEngineerName,
          designEngineerSource: effectiveDesignEngineerSource,
        },
        metadata: {
          source: SOURCE,
          action: 'bazis_import',
          requestId,
          summary: command.parsed.summary,
        },
      });

      await tx.query(
        `
        INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
        VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          'bazis.revision_imported',
          'bazis_revision',
          String(revisionId),
          JSON.stringify({
            eventType: 'bazis.revision_imported',
            revisionId,
            bazisProjectId,
            projectId,
            actorUserId: command.currentUser.id,
            designEngineerId: effectiveDesignEngineerId,
            designEngineerSource: effectiveDesignEngineerSource,
            requestId,
          }),
          `bazis-revision-imported-${command.xmlSha256}-${bazisProjectId}`,
        ],
      );

      await tx.query(
        `
        INSERT INTO bazis_import_runs (file_name, xml_sha256, status, revision_id, imported_by, request_id)
        VALUES ($1,$2,'parsed',$3,$4,$5)
        `,
        [command.fileName, command.xmlSha256, revisionId, numericUserId(command.currentUser), requestId],
      );

      // Retention: храним максимум MAX_BAZIS_REVISIONS_PER_PROJECT последних
      // ревизий; более старые удаляются жёстко, КРОМЕ ревизий, из которых
      // созданы заказы (provenance деталей не разрушаем). Порядок локов
      // общий с create-order-хуком: revision (FOR UPDATE) → nodes (cascade);
      // links перепроверяются ПОСЛЕ захвата локов свежим снапшотом — окно
      // «link появился между выборкой и удалением» закрыто (Critic R1-1).
      const pruneCandidates = await tx.query<PruneCandidateRow>(
        `
        WITH prune_keep AS (
          SELECT bazis_revision_id
          FROM bazis_project_revisions
          WHERE bazis_project_id = $1
          ORDER BY revision_no DESC
          LIMIT ${MAX_BAZIS_REVISIONS_PER_PROJECT}
        )
        SELECT r.bazis_revision_id, r.revision_no, r.file_name, r.file_size,
               r.xml_sha256, r.bazis_version, r.product_name, r.product_price,
               r.summary_json, r.imported_by, r.imported_at, r.request_id,
               (SELECT count(*) FROM bazis_nodes n
                WHERE n.revision_id = r.bazis_revision_id)::int AS nodes_count
        FROM bazis_project_revisions r
        WHERE r.bazis_project_id = $1
          AND r.bazis_revision_id NOT IN (SELECT bazis_revision_id FROM prune_keep)
        ORDER BY r.revision_no
        FOR UPDATE OF r
        `,
        [bazisProjectId],
      );

      if (pruneCandidates.rows.length > 0) {
        const candidateIds = pruneCandidates.rows.map((row) => Number(row.bazis_revision_id));
        const linked = await tx.query<{ revision_id: number | string }>(
          `
          SELECT DISTINCT revision_id
          FROM bazis_order_links
          WHERE revision_id = ANY($1::bigint[])
          `,
          [candidateIds],
        );
        const protectedIds = new Set(linked.rows.map((row) => Number(row.revision_id)));
        const prunable = pruneCandidates.rows.filter(
          (row) => !protectedIds.has(Number(row.bazis_revision_id)),
        );

        if (prunable.length > 0) {
          const prunedIds = prunable.map((row) => Number(row.bazis_revision_id));
          await tx.query(
            `
            DELETE FROM bazis_import_runs
            WHERE revision_id = ANY($1::bigint[])
            `,
            [prunedIds],
          );
          await tx.query(
            `
            DELETE FROM bazis_project_revisions
            WHERE bazis_revision_id = ANY($1::bigint[])
            `,
            [prunedIds],
          );

          for (const row of prunable) {
            const prunedRevisionId = Number(row.bazis_revision_id);
            const prunedRevisionNo = Number(row.revision_no);
            await auditService.record(tx, {
              event: 'bazis.revision_pruned',
              entityType: 'bazis_revision',
              entityId: String(prunedRevisionId),
              actorUserId: command.currentUser.id,
              actorUsername: command.currentUser.username,
              actorRole: command.currentUser.role,
              requestId,
              source: SOURCE,
              relatedEntities: [
                { entityType: 'project', entityId: projectId ?? 0 },
                { entityType: 'bazis_project', entityId: bazisProjectId },
                { entityType: 'bazis_revision', entityId: prunedRevisionId },
              ],
              // Hard delete: before-снапшот несёт все метаданные ревизии,
              // кроме raw_xml (мегабайты gzip в diff_json не кладём).
              before: {
                revisionId: prunedRevisionId,
                revisionNo: prunedRevisionNo,
                fileName: row.file_name,
                fileSize: nullableNumber(row.file_size),
                xmlSha256: row.xml_sha256,
                bazisVersion: row.bazis_version,
                productName: row.product_name,
                productPrice: nullableNumber(row.product_price),
                summary: row.summary_json ?? {},
                importedBy: nullableNumber(row.imported_by),
                importedAt: row.imported_at,
                importRequestId: row.request_id,
                nodesCount: Number(row.nodes_count ?? 0),
              },
              after: {},
              metadata: {
                source: SOURCE,
                action: 'bazis_revision_prune',
                requestId,
                keepLast: MAX_BAZIS_REVISIONS_PER_PROJECT,
                triggeredByRevisionId: revisionId,
              },
            });
            await tx.query(
              `
              INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
              VALUES ($1,$2,$3,$4::jsonb,$5)
              ON CONFLICT (idempotency_key) DO NOTHING
              `,
              [
                'bazis.revision_pruned',
                'bazis_revision',
                String(prunedRevisionId),
                JSON.stringify({
                  eventType: 'bazis.revision_pruned',
                  revisionId: prunedRevisionId,
                  revisionNo: prunedRevisionNo,
                  bazisProjectId,
                  projectId,
                  actorUserId: command.currentUser.id,
                  requestId,
                }),
                `bazis-revision-pruned-${prunedRevisionId}`,
              ],
            );
            warnings.push(
              `Ревизия №${prunedRevisionNo} удалена: хранятся только ${MAX_BAZIS_REVISIONS_PER_PROJECT} последних ревизии`,
            );
          }
        }
      }

      const response: BazisImportResponseDto = {
        bazisProject: {
          bazisProjectId,
          projectId: projectId ?? 0,
          name: bazisProjectName,
        },
        revision: {
          bazisRevisionId: revisionId,
          revisionNo,
          xmlSha256: command.xmlSha256,
          summary: command.parsed.summary,
        },
        unmappedMaterials,
        warnings,
        requestId,
        ...(cardsRoute ? { dowelingOrderId: cardId } : {}),
      };
      if (cardsRoute) {
        await completeBazisIdempotency(tx, cardsRoute.idempotencyKey, response);
      }
      return response;
    });
  }

  async recordFailedImport(input: {
    currentUser: CurrentUser;
    requestId?: string;
    fileName: string;
    xmlSha256: string | null;
    errorMessage: string;
  }): Promise<void> {
    await this.database.transaction(async (tx) => {
      await setSessionUser(tx, input.currentUser.id);
      await tx.query(
        `
        INSERT INTO bazis_import_runs (file_name, xml_sha256, status, error_json, imported_by, request_id)
        VALUES ($1,$2,'failed',$3::jsonb,$4,$5)
        `,
        [
          input.fileName,
          input.xmlSha256,
          JSON.stringify({ message: input.errorMessage }),
          numericUserId(input.currentUser),
          requestIdOrFallback(input.requestId, 'bazis-import'),
        ],
      );
    });
  }

  async setNodeNotes(input: SetNodeNotesInput): Promise<BazisNodeNotesDto> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, input.currentUser.id);
      const requestId = requestIdOrFallback(input.requestId, 'bazis-node-notes');

      // Лочим ТОЛЬКО строку узла (FOR UPDATE OF n): конкурентный prune ревизии
      // каскадно удалит узел — тогда наш SELECT вернёт 0 строк → 404; глобальный
      // порядок локов revision→nodes не нарушаем (ревизию не лочим вовсе).
      const existing = await tx.query<{
        bazis_node_id: number | string;
        notes: string | null;
        revision_id: number | string;
        bazis_project_id: number | string;
        project_id: number | string;
      }>(
        `
        SELECT n.bazis_node_id, n.notes, n.revision_id, r.bazis_project_id, bp.project_id
        FROM bazis_nodes n
        JOIN bazis_project_revisions r ON r.bazis_revision_id = n.revision_id
        JOIN bazis_projects bp ON bp.bazis_project_id = r.bazis_project_id
        WHERE n.bazis_node_id = $1
        FOR UPDATE OF n
        `,
        [input.nodeId],
      );
      if (existing.rows.length === 0) {
        throw new BazisNodeNotFoundError(input.nodeId);
      }
      const row = existing.rows[0];
      const before = row.notes ?? null;
      if (before === input.notes) {
        // No-op short-circuit: без UPDATE/audit/outbox (паттерн cut-сеттеров).
        return { bazisNodeId: input.nodeId, notes: before };
      }

      await tx.query(
        `
        UPDATE bazis_nodes SET notes = $2 WHERE bazis_node_id = $1
        `,
        [input.nodeId, input.notes],
      );

      const auditId = await auditService.record(tx, {
        event: 'bazis.node_notes_changed',
        entityType: 'bazis_node',
        entityId: String(input.nodeId),
        actorUserId: input.currentUser.id,
        actorUsername: input.currentUser.username,
        actorRole: input.currentUser.role,
        requestId,
        source: SOURCE,
        relatedEntities: [
          { entityType: 'project', entityId: Number(row.project_id) },
          { entityType: 'bazis_project', entityId: Number(row.bazis_project_id) },
          { entityType: 'bazis_revision', entityId: Number(row.revision_id) },
        ],
        before: { notes: before },
        after: { notes: input.notes },
        metadata: {
          source: SOURCE,
          action: 'bazis_node_set_notes',
          requestId,
        },
      });

      // Без requestId fallback-константа схлопнула бы ключ в один и тот же
      // `...-bazis-node-notes` → ON CONFLICT молча дропал бы все последующие
      // события по узлу (code-Critic R1). auditId уникален per-change.
      const outboxIdempotencyKey = input.requestId
        ? `bazis-node-notes-${input.nodeId}-${input.requestId}`
        : `bazis-node-notes-${input.nodeId}-audit-${auditId}`;

      await tx.query(
        `
        INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
        VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          'bazis.node_notes_changed',
          'bazis_node',
          String(input.nodeId),
          JSON.stringify({
            eventType: 'bazis.node_notes_changed',
            bazisNodeId: input.nodeId,
            bazisRevisionId: Number(row.revision_id),
            bazisProjectId: Number(row.bazis_project_id),
            projectId: Number(row.project_id),
            actorUserId: input.currentUser.id,
            requestId,
          }),
          outboxIdempotencyKey,
        ],
      );

      return { bazisNodeId: input.nodeId, notes: input.notes };
    });
  }

  async renameProject(input: RenameBazisProjectInput): Promise<BazisProjectNameDto> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, input.currentUser.id);
      const requestId = requestIdOrFallback(input.requestId, 'bazis-rename');
      const existing = await tx.query<{
        bazis_project_id: number | string;
        project_id: number | string;
        name: string;
      }>(
        `
        SELECT bazis_project_id, project_id, name
        FROM bazis_projects
        WHERE bazis_project_id = $1
        FOR UPDATE
        `,
        [input.bazisProjectId],
      );
      if (existing.rows.length === 0) {
        throw new BazisProjectNotFoundError(input.bazisProjectId);
      }

      const row = existing.rows[0];
      const projectId = Number(row.project_id);
      if (row.name === input.name) {
        return { bazisProjectId: input.bazisProjectId, projectId, name: row.name };
      }

      await tx.query(
        `
        UPDATE bazis_projects
        SET name = $2
        WHERE bazis_project_id = $1
        `,
        [input.bazisProjectId, input.name],
      );

      const auditId = await auditService.record(tx, {
        event: 'bazis.project_renamed',
        entityType: 'bazis_project',
        entityId: String(input.bazisProjectId),
        actorUserId: input.currentUser.id,
        actorUsername: input.currentUser.username,
        actorRole: input.currentUser.role,
        requestId,
        source: SOURCE,
        relatedEntities: [
          { entityType: 'project', entityId: projectId },
          { entityType: 'bazis_project', entityId: input.bazisProjectId },
        ],
        before: { name: row.name },
        after: { name: input.name },
        metadata: {
          source: SOURCE,
          action: 'bazis_project_rename',
          requestId,
        },
      });

      await tx.query(
        `
        INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
        VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          'bazis.project_renamed',
          'bazis_project',
          String(input.bazisProjectId),
          JSON.stringify({
            eventType: 'bazis.project_renamed',
            bazisProjectId: input.bazisProjectId,
            projectId,
            beforeName: row.name,
            name: input.name,
            actorUserId: input.currentUser.id,
            requestId,
          }),
          input.requestId
            ? `bazis-project-renamed-${input.bazisProjectId}-${input.requestId}`
            : `bazis-project-renamed-${input.bazisProjectId}-audit-${auditId}`,
        ],
      );

      return { bazisProjectId: input.bazisProjectId, projectId, name: input.name };
    });
  }

  async setProjectDesignEngineer(
    input: SetBazisProjectDesignEngineerInput,
  ): Promise<BazisProjectDesignEngineerDto> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, input.currentUser.id);
      const requestId = requestIdOrFallback(input.requestId, 'bazis-set-design-engineer');
      // Group → card → XML project (lock hierarchy of the Bazis project card, plan v8 §0a).
      const cardState = await lockXmlProjectWithCard(tx, input.bazisProjectId);
      const existing = await tx.query<{
        project_id: number | string;
        design_engineer_id: number | string | null;
        design_engineer_name: string | null;
        design_engineer_xml_name: string | null;
        design_engineer_source: 'xml' | 'manual' | null;
      }>(
        `
        SELECT bp.project_id,
               bp.design_engineer_id,
               employee.full_name AS design_engineer_name,
               bp.design_engineer_xml_name,
               bp.design_engineer_source
        FROM bazis_projects bp
        LEFT JOIN employees employee ON employee.employee_id = bp.design_engineer_id
        WHERE bp.bazis_project_id = $1
        FOR UPDATE OF bp
        `,
        [input.bazisProjectId],
      );
      if (existing.rows.length === 0) {
        throw new BazisProjectNotFoundError(input.bazisProjectId);
      }

      let designEngineerName: string | null = null;
      if (input.designEngineerId != null) {
        const employee = await tx.query<{ full_name: string }>(
          `
          SELECT full_name
          FROM employees
          WHERE employee_id = $1 AND is_active = true
          `,
          [input.designEngineerId],
        );
        if (employee.rows.length === 0) {
          throw new ApiError(
            422,
            'VALIDATION_ERROR',
            'Выбранный конструктор не найден или неактивен',
            { field: 'designEngineerId' },
          );
        }
        designEngineerName = employee.rows[0].full_name;
      }

      const row = existing.rows[0];
      const unchanged = nullableNumber(row.design_engineer_id) === input.designEngineerId
        && row.design_engineer_source === 'manual';
      if (!unchanged) {
        await tx.query(
          `
          UPDATE bazis_projects
          SET design_engineer_id = $2,
              design_engineer_source = 'manual'
          WHERE bazis_project_id = $1
          `,
          [input.bazisProjectId, input.designEngineerId],
        );

        const auditId = await auditService.record(tx, {
          event: 'bazis.project_design_engineer_changed',
          entityType: 'bazis_project',
          entityId: String(input.bazisProjectId),
          actorUserId: input.currentUser.id,
          actorUsername: input.currentUser.username,
          actorRole: input.currentUser.role,
          requestId,
          source: SOURCE,
          relatedEntities: [
            { entityType: 'project', entityId: Number(row.project_id) },
            { entityType: 'bazis_project', entityId: input.bazisProjectId },
            ...(input.designEngineerId == null
              ? []
              : [{ entityType: 'employee', entityId: input.designEngineerId }]),
          ],
          before: {
            designEngineerId: nullableNumber(row.design_engineer_id),
            designEngineerName: row.design_engineer_name,
            designEngineerSource: row.design_engineer_source,
          },
          after: {
            designEngineerId: input.designEngineerId,
            designEngineerName,
            designEngineerSource: 'manual',
          },
          metadata: { source: SOURCE, action: 'bazis_project_set_design_engineer', requestId },
        });

        await tx.query(
          `
          INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
          VALUES ($1,$2,$3,$4::jsonb,$5)
          ON CONFLICT (idempotency_key) DO NOTHING
          `,
          [
            'bazis.project_design_engineer_changed',
            'bazis_project',
            String(input.bazisProjectId),
            JSON.stringify({
              eventType: 'bazis.project_design_engineer_changed',
              bazisProjectId: input.bazisProjectId,
              projectId: Number(row.project_id),
              designEngineerId: input.designEngineerId,
              actorUserId: input.currentUser.id,
              requestId,
            }),
            input.requestId
              ? `bazis-project-design-engineer-${input.bazisProjectId}-${input.requestId}`
              : `bazis-project-design-engineer-${input.bazisProjectId}-audit-${auditId}`,
          ],
        );
      } else {
        designEngineerName = row.design_engineer_name;
      }

      // An XML project without a card gets one once it has a design engineer (§0a): the single candidate of its client
      // is adopted, otherwise a card is created — with doweling.create; without it the XML project stays without a card.
      // A card that has no design engineer yet (migration 326) — the linked one or the adopted candidate — takes this
      // one; a card with an engineer and an inactive card stay as they are.
      if (input.designEngineerId != null) {
        const cardContext: CardWriteContext = { database: this.database, tx, currentUser: input.currentUser, requestId, source: SOURCE };
        const resolution = resolveCard(cardState);
        if (resolution.kind === 'linked') {
          // Without the right to change cards only the XML project gets the engineer (as before migration 326): the
          // card keeps none until someone who may write it sets one.
          if (!resolution.card.deleted && resolution.card.designEngineerId === null
            && input.currentUser.permissions.includes('doweling.update')) {
            await assertCardWritable(cardContext, resolution.card.cardId);
            await fillCardDesignEngineer(cardContext, {
              card: resolution.card, designEngineerId: input.designEngineerId, origin: 'bazis_design_engineer',
              bazisProjectId: input.bazisProjectId,
            });
          }
        } else if (resolution.kind === 'adopt') {
          await assertCardWritable(cardContext, resolution.card.cardId);
          await attachXmlToCard(cardContext, {
            bazisProjectId: input.bazisProjectId, projectId: cardState.projectId, card: resolution.card, origin: 'adopt',
          });
          await fillCardDesignEngineer(cardContext, {
            card: resolution.card, designEngineerId: input.designEngineerId, origin: 'bazis_design_engineer',
            bazisProjectId: input.bazisProjectId,
          });
        } else if (resolution.kind === 'none' && input.currentUser.permissions.includes('doweling.create')) {
          const project = await tx.query<{ name: string }>('SELECT name FROM bazis_projects WHERE bazis_project_id = $1', [input.bazisProjectId]);
          await createCardForXml(cardContext, {
            bazisProjectId: input.bazisProjectId,
            projectId: cardState.projectId,
            groupClientId: cardState.groupClientId,
            name: project.rows[0].name,
            designEngineerId: input.designEngineerId,
            productionStatusId: null,
            partsCount: 0,
            origin: 'bazis_design_engineer',
            clientSource: 'manual',
            createdKey: `bazis-engineer-card-${input.bazisProjectId}`,
          });
        }
      }

      return {
        bazisProjectId: input.bazisProjectId,
        designEngineerId: input.designEngineerId,
        designEngineerName,
        designEngineerXmlName: row.design_engineer_xml_name,
        designEngineerSource: 'manual',
      };
    });
  }

  async deleteProject(input: DeleteBazisProjectInput): Promise<BazisProjectDeleteResponseDto> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, input.currentUser.id);
      const requestId = requestIdOrFallback(input.requestId, 'bazis-delete');
      const bazisProjectId = input.bazisProjectId;
      // Group → card → XML project; deleting an XML project of a card changes the card: its rights and scope (R3 #4).
      const cardState = await lockXmlProjectWithCard(tx, bazisProjectId);
      const cardContext: CardWriteContext = { database: this.database, tx, currentUser: input.currentUser, requestId, source: SOURCE };
      const linkedCard = cardState.linkedCardId === null ? null : cardState.cards.get(cardState.linkedCardId) ?? null;
      if (linkedCard) {
        await assertCardWritable(cardContext, linkedCard.cardId);
      }

      const existing = await tx.query<{ bazis_project_id: number | string; project_id: number | string; name: string }>(
        `
        SELECT bazis_project_id, project_id, name
        FROM bazis_projects
        WHERE bazis_project_id = $1
        FOR UPDATE
        `,
        [bazisProjectId],
      );
      if (existing.rows.length === 0) {
        throw new BazisProjectNotFoundError(bazisProjectId);
      }
      const projectId = Number(existing.rows[0].project_id);
      const name = existing.rows[0].name;

      const links = await tx.query<{ order_id: number | string }>(
        `
        SELECT order_id
        FROM bazis_order_links
        WHERE bazis_project_id = $1
        ORDER BY order_id
        `,
        [bazisProjectId],
      );
      if (links.rows.length > 0) {
        throw new BazisProjectHasOrdersError(links.rows.map((row) => Number(row.order_id)));
      }

      const counts = await tx.query<{ revisions_count: number | string; nodes_count: number | string }>(
        `
        SELECT (SELECT count(*) FROM bazis_project_revisions WHERE bazis_project_id = $1)::int AS revisions_count,
               (SELECT count(*)
                FROM bazis_nodes n
                JOIN bazis_project_revisions r ON r.bazis_revision_id = n.revision_id
                WHERE r.bazis_project_id = $1)::int AS nodes_count
        `,
        [bazisProjectId],
      );
      const revisionsDeleted = Number(counts.rows[0]?.revisions_count ?? 0);
      const nodesDeleted = Number(counts.rows[0]?.nodes_count ?? 0);

      if (linkedCard) {
        await detachXmlFromCard(cardContext, { bazisProjectId, projectId, card: linkedCard });
      }
      // bazis_import_runs.revision_id без CASCADE — снять до ревизий.
      await tx.query(
        `
        DELETE FROM bazis_import_runs
        WHERE revision_id IN (SELECT bazis_revision_id FROM bazis_project_revisions WHERE bazis_project_id = $1)
        `,
        [bazisProjectId],
      );
      // bazis_nodes и bazis_node_order_detail_map уходят каскадом от ревизий.
      await tx.query(
        `
        DELETE FROM bazis_project_revisions
        WHERE bazis_project_id = $1
        `,
        [bazisProjectId],
      );
      await tx.query(
        `
        DELETE FROM bazis_projects
        WHERE bazis_project_id = $1
        `,
        [bazisProjectId],
      );

      await auditService.record(tx, {
        event: 'bazis.project_deleted',
        entityType: 'bazis_project',
        entityId: String(bazisProjectId),
        actorUserId: input.currentUser.id,
        actorUsername: input.currentUser.username,
        actorRole: input.currentUser.role,
        requestId,
        source: SOURCE,
        relatedEntities: [
          { entityType: 'project', entityId: projectId },
          { entityType: 'bazis_project', entityId: bazisProjectId },
        ],
        before: { bazisProjectId, projectId, name, revisionsDeleted, nodesDeleted },
        after: {},
        metadata: {
          source: SOURCE,
          action: 'bazis_project_delete',
          requestId,
        },
      });

      await tx.query(
        `
        INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
        VALUES ($1,$2,$3,$4::jsonb,$5)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          'bazis.project_deleted',
          'bazis_project',
          String(bazisProjectId),
          JSON.stringify({
            eventType: 'bazis.project_deleted',
            bazisProjectId,
            projectId,
            name,
            actorUserId: input.currentUser.id,
            requestId,
          }),
          `bazis-project-deleted-${bazisProjectId}`,
        ],
      );

      return { bazisProjectId, projectId, name, revisionsDeleted, nodesDeleted };
    });
  }

  async listProjects(filter: { projectId?: number; dowelingOrderId?: number }): Promise<BazisProjectListItemDto[]> {
    const result = await this.database.query<ProjectListRow>(
      `
      SELECT bp.bazis_project_id,
             bp.project_id,
             erp_project.name AS project_name,
             bp.name,
             bp.design_engineer_id,
             employee.full_name AS design_engineer_name,
             bp.design_engineer_xml_name,
             bp.design_engineer_source,
             COUNT(DISTINCT r_all.bazis_revision_id)::int AS revisions_count,
             MAX(r_all.revision_no)::int AS last_revision_no,
             MAX(r_all.imported_at)::text AS last_imported_at,
             COALESCE(
               rev.bazis_order_no,
               (
                 SELECT NULLIF(trim(n.raw_json->>'Заказ'), '')
                 FROM bazis_nodes n
                 WHERE n.revision_id = rev.bazis_revision_id
                   AND n.parent_node_id IS NULL
                   AND NULLIF(trim(n.raw_json->>'Заказ'), '') IS NOT NULL
                 ORDER BY n.seq
                 LIMIT 1
               )
             ) AS bazis_order_no,
             COALESCE(array_remove(array_agg(DISTINCT bol.order_id), NULL), '{}') AS linked_order_ids,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'orderId', l.order_id,
                 'orderName', o.order_name,
                 'orderDeleted', COALESCE(o.delete_flag, false)
               ) ORDER BY l.order_id)
               FROM bazis_order_links l
               JOIN orders o ON o.order_id = l.order_id
               WHERE l.bazis_project_id = bp.bazis_project_id
             ), '[]'::jsonb) AS linked_orders,
             bp.doweling_order_id,
             (SELECT d.doweling_order_name FROM doweling_orders d WHERE d.doweling_order_id = bp.doweling_order_id) AS card_name,
             ARRAY(SELECT odl.order_id FROM order_doweling_links odl
                   WHERE odl.doweling_order_id = bp.doweling_order_id AND odl.delete_flag = false
                   UNION
                   SELECT d.order_id FROM doweling_orders d
                   WHERE d.doweling_order_id = bp.doweling_order_id AND d.order_id IS NOT NULL
                   ORDER BY 1) AS card_order_ids
      FROM bazis_projects bp
      JOIN projects erp_project ON erp_project.project_id = bp.project_id
      LEFT JOIN employees employee ON employee.employee_id = bp.design_engineer_id
      LEFT JOIN bazis_project_revisions r_all ON r_all.bazis_project_id = bp.bazis_project_id
      LEFT JOIN LATERAL (
        SELECT r_latest.bazis_revision_id, r_latest.bazis_order_no
        FROM bazis_project_revisions r_latest
        WHERE r_latest.bazis_project_id = bp.bazis_project_id
        ORDER BY r_latest.revision_no DESC, r_latest.imported_at DESC, r_latest.bazis_revision_id DESC
        LIMIT 1
      ) rev ON TRUE
      LEFT JOIN bazis_order_links bol ON bol.bazis_project_id = bp.bazis_project_id
      WHERE ($1::bigint IS NULL OR bp.project_id = $1)
        AND ($2::bigint IS NULL OR bp.doweling_order_id = $2)
      GROUP BY bp.bazis_project_id, bp.project_id, erp_project.name, bp.name,
               bp.design_engineer_id, employee.full_name, bp.design_engineer_xml_name,
               bp.design_engineer_source, rev.bazis_revision_id, rev.bazis_order_no, bp.doweling_order_id
      ORDER BY bp.bazis_project_id DESC
      `,
      [filter.projectId ?? null, filter.dowelingOrderId ?? null],
    );
    return result.rows.map(mapProjectListRow);
  }

  async getProject(bazisProjectId: number): Promise<BazisProjectCardDto> {
    const project = await this.database.query<ProjectListRow>(
      `
      SELECT bp.bazis_project_id,
             bp.project_id,
             erp_project.name AS project_name,
             bp.name,
             bp.design_engineer_id,
             employee.full_name AS design_engineer_name,
             bp.design_engineer_xml_name,
             bp.design_engineer_source,
             COUNT(DISTINCT r_all.bazis_revision_id)::int AS revisions_count,
             MAX(r_all.revision_no)::int AS last_revision_no,
             MAX(r_all.imported_at)::text AS last_imported_at,
             COALESCE(
               rev.bazis_order_no,
               (
                 SELECT NULLIF(trim(n.raw_json->>'Заказ'), '')
                 FROM bazis_nodes n
                 WHERE n.revision_id = rev.bazis_revision_id
                   AND n.parent_node_id IS NULL
                   AND NULLIF(trim(n.raw_json->>'Заказ'), '') IS NOT NULL
                 ORDER BY n.seq
                 LIMIT 1
               )
             ) AS bazis_order_no,
             COALESCE(array_remove(array_agg(DISTINCT bol.order_id), NULL), '{}') AS linked_order_ids,
             COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                 'orderId', l.order_id,
                 'orderName', o.order_name,
                 'orderDeleted', COALESCE(o.delete_flag, false)
               ) ORDER BY l.order_id)
               FROM bazis_order_links l
               JOIN orders o ON o.order_id = l.order_id
               WHERE l.bazis_project_id = bp.bazis_project_id
             ), '[]'::jsonb) AS linked_orders,
             bp.doweling_order_id,
             (SELECT d.doweling_order_name FROM doweling_orders d WHERE d.doweling_order_id = bp.doweling_order_id) AS card_name,
             ARRAY(SELECT odl.order_id FROM order_doweling_links odl
                   WHERE odl.doweling_order_id = bp.doweling_order_id AND odl.delete_flag = false
                   UNION
                   SELECT d.order_id FROM doweling_orders d
                   WHERE d.doweling_order_id = bp.doweling_order_id AND d.order_id IS NOT NULL
                   ORDER BY 1) AS card_order_ids
      FROM bazis_projects bp
      JOIN projects erp_project ON erp_project.project_id = bp.project_id
      LEFT JOIN employees employee ON employee.employee_id = bp.design_engineer_id
      LEFT JOIN bazis_project_revisions r_all ON r_all.bazis_project_id = bp.bazis_project_id
      LEFT JOIN LATERAL (
        SELECT r_latest.bazis_revision_id, r_latest.bazis_order_no
        FROM bazis_project_revisions r_latest
        WHERE r_latest.bazis_project_id = bp.bazis_project_id
        ORDER BY r_latest.revision_no DESC, r_latest.imported_at DESC, r_latest.bazis_revision_id DESC
        LIMIT 1
      ) rev ON TRUE
      LEFT JOIN bazis_order_links bol ON bol.bazis_project_id = bp.bazis_project_id
      WHERE bp.bazis_project_id = $1
      GROUP BY bp.bazis_project_id, bp.project_id, erp_project.name, bp.name,
               bp.design_engineer_id, employee.full_name, bp.design_engineer_xml_name,
               bp.design_engineer_source, rev.bazis_revision_id, rev.bazis_order_no, bp.doweling_order_id
      `,
      [bazisProjectId],
    );
    if (project.rows.length === 0) {
      throw new BazisProjectNotFoundError(bazisProjectId);
    }

    const revisions = await this.database.query<ProjectRevisionRow>(
      `
      SELECT r.bazis_revision_id,
             r.revision_no,
             r.file_name,
             r.file_size,
             r.xml_sha256,
             r.product_name,
             r.product_price,
             r.summary_json,
             r.imported_at::text AS imported_at
      FROM bazis_project_revisions r
      WHERE r.bazis_project_id = $1
      ORDER BY r.revision_no DESC
      `,
      [bazisProjectId],
    );

    return {
      ...mapProjectListRow(project.rows[0]),
      revisions: revisions.rows.map((row) => ({
        bazisRevisionId: Number(row.bazis_revision_id),
        revisionNo: Number(row.revision_no),
        fileName: row.file_name,
        fileSize: nullableNumber(row.file_size),
        xmlSha256: row.xml_sha256,
        productName: row.product_name,
        productPrice: nullableNumber(row.product_price),
        summary: row.summary_json ?? {},
        importedAt: row.imported_at,
      })),
    };
  }

  async getTreeChildren(revisionId: number, parentNodeId: number | null): Promise<BazisTreeNodeDto[]> {
    const result = await this.database.query<TreeNodeRow>(
      `
      SELECT n.bazis_node_id, n.parent_node_id, n.seq, n.node_kind, n.object_type, n.name,
             n.detail_code, n.position, n.designation,
             CASE WHEN n.parent_node_id IS NULL THEN NULLIF(trim(n.raw_json->>'Заказ'), '') ELSE NULL END AS product_order_no,
             n.quantity, n.cumulative_quantity,
             n.length_mm, n.width_mm, n.thickness_mm, n.main_material_name,
             ${TREE_NODE_EXTRA_SELECT},
             (SELECT jsonb_agg(DISTINCT jsonb_build_object(
                'orderId', m.order_id,
                'orderName', o.order_name,
                'orderDeleted', COALESCE(o.delete_flag, false)
              ))
              FROM bazis_node_order_detail_map m
              JOIN orders o ON o.order_id = m.order_id
              WHERE m.node_id = n.bazis_node_id
                AND (m.order_detail_id IS NOT NULL OR m.mapping_kind = 'imported')
                AND m.mapping_kind <> 'ignored') AS linked_orders,
             (SELECT jsonb_agg(jsonb_build_object(
                'bazisCutSetId', refs.bazis_cut_set_id,
                'name', refs.name
              ) ORDER BY refs.bazis_cut_set_id)
              FROM (
                SELECT DISTINCT s.bazis_cut_set_id, s.name
                FROM bazis_cut_set_details d
                JOIN bazis_cut_sets s ON s.bazis_cut_set_id = d.bazis_cut_set_id
                WHERE d.source_bazis_node_id = n.bazis_node_id
              ) refs) AS linked_bazis_cut_sets,
             (SELECT count(*) FROM bazis_nodes c WHERE c.parent_node_id = n.bazis_node_id)::int AS children_count
      FROM bazis_nodes n
      WHERE n.revision_id = $1 AND n.parent_node_id IS NOT DISTINCT FROM $2
      ORDER BY n.seq
      `,
      [revisionId, parentNodeId],
    );

    if (result.rows.length === 0) {
      // Пустой результат ПОСЛЕ чтения: либо легитимно пустой контейнер, либо
      // ревизию удалил retention-prune. Проверка существования вторым
      // statement'ом (свежий снапшот READ COMMITTED) закрывает TOCTOU: prune,
      // закоммитившийся между чтениями, даёт 404, а не тихое пустое дерево
      // (Critic R1-3/R2). Непустой результат существование доказывает сам.
      await this.assertRevisionExists(revisionId);
    }

    return result.rows.map(mapTreeNodeRow);
  }

  async listAllTreeNodes(revisionId: number): Promise<BazisTreeNodeDto[]> {
    await this.assertRevisionExists(revisionId);

    const result = await this.database.query<TreeNodeRow>(
      `
      SELECT n.bazis_node_id, n.parent_node_id, n.seq, n.node_kind, n.object_type, n.name,
             n.detail_code, n.position, n.designation,
             CASE WHEN n.parent_node_id IS NULL THEN NULLIF(trim(n.raw_json->>'Заказ'), '') ELSE NULL END AS product_order_no,
             n.quantity, n.cumulative_quantity,
             n.length_mm, n.width_mm, n.thickness_mm, n.main_material_name,
             ${TREE_NODE_EXTRA_SELECT},
             (SELECT jsonb_agg(DISTINCT jsonb_build_object(
                'orderId', m.order_id,
                'orderName', o.order_name,
                'orderDeleted', COALESCE(o.delete_flag, false)
              ))
              FROM bazis_node_order_detail_map m
              JOIN orders o ON o.order_id = m.order_id
              WHERE m.node_id = n.bazis_node_id
                AND (m.order_detail_id IS NOT NULL OR m.mapping_kind = 'imported')
                AND m.mapping_kind <> 'ignored') AS linked_orders,
             (SELECT jsonb_agg(jsonb_build_object(
                'bazisCutSetId', refs.bazis_cut_set_id,
                'name', refs.name
              ) ORDER BY refs.bazis_cut_set_id)
              FROM (
                SELECT DISTINCT s.bazis_cut_set_id, s.name
                FROM bazis_cut_set_details d
                JOIN bazis_cut_sets s ON s.bazis_cut_set_id = d.bazis_cut_set_id
                WHERE d.source_bazis_node_id = n.bazis_node_id
              ) refs) AS linked_bazis_cut_sets,
             (SELECT count(*) FROM bazis_nodes c
              WHERE c.parent_node_id = n.bazis_node_id
                AND c.revision_id = n.revision_id)::int AS children_count
      FROM bazis_nodes n
      WHERE n.revision_id = $1
      ORDER BY n.parent_node_id NULLS FIRST, n.seq
      `,
      [revisionId],
    );

    return result.rows.map(mapTreeNodeRow);
  }

  async getNodeCard(nodeId: number): Promise<BazisNodeCardDto> {
    const nodeResult = await this.database.query<NodeCardRow>(
      `
      SELECT n.bazis_node_id, n.revision_id, n.parent_node_id, n.seq, n.node_kind, n.object_type,
             n.name, n.detail_code, n.position, n.designation, n.quantity, n.cumulative_quantity,
             n.length_mm, n.width_mm, n.height_mm, n.thickness_mm, n.price, n.is_rectangular,
             n.texture_orientation, n.main_material_name, n.notes, n.raw_json,
             (SELECT count(*) FROM bazis_nodes c
              WHERE c.parent_node_id = n.bazis_node_id
                AND c.revision_id = n.revision_id)::int AS children_count,
             r.bazis_project_id, r.revision_no, bp.project_id
      FROM bazis_nodes n
      JOIN bazis_project_revisions r ON r.bazis_revision_id = n.revision_id
      JOIN bazis_projects bp ON bp.bazis_project_id = r.bazis_project_id
      WHERE n.bazis_node_id = $1
      `,
      [nodeId],
    );
    if (nodeResult.rows.length === 0) {
      throw new BazisNodeNotFoundError(nodeId);
    }

    const links = await this.database.query<NodeOrderLinkRow>(
      `
      SELECT m.order_id, m.order_detail_id, m.mapping_kind, COALESCE(o.delete_flag, false) AS order_delete_flag
      FROM bazis_node_order_detail_map m
      LEFT JOIN orders o ON o.order_id = m.order_id
      WHERE m.node_id = $1
      ORDER BY m.order_id DESC
      `,
      [nodeId],
    );

    const row = nodeResult.rows[0];
    return {
      bazisNodeId: Number(row.bazis_node_id),
      revisionId: Number(row.revision_id),
      bazisProjectId: Number(row.bazis_project_id),
      projectId: Number(row.project_id),
      revisionNo: Number(row.revision_no),
      parentNodeId: nullableNumber(row.parent_node_id),
      seq: Number(row.seq),
      nodeKind: row.node_kind,
      objectType: row.object_type,
      name: row.name,
      detailCode: row.detail_code,
      position: row.position,
      designation: row.designation,
      quantity: nullableNumber(row.quantity),
      cumulativeQuantity: nullableNumber(row.cumulative_quantity),
      lengthMm: nullableNumber(row.length_mm),
      widthMm: nullableNumber(row.width_mm),
      heightMm: nullableNumber(row.height_mm),
      thicknessMm: nullableNumber(row.thickness_mm),
      price: nullableNumber(row.price),
      isRectangular: row.is_rectangular ?? null,
      textureOrientation: row.texture_orientation,
      mainMaterialName: row.main_material_name,
      notes: row.notes,
      childrenCount: Number(row.children_count),
      rawJson: (row.raw_json ?? {}) as Record<string, unknown>,
      orderLinks: links.rows.map((link) => ({
        orderId: Number(link.order_id),
        orderDetailId: nullableNumber(link.order_detail_id),
        mappingKind: link.mapping_kind,
        ...(link.order_delete_flag === true ? { orderDeleted: true } : {}),
      })),
    };
  }

  async searchNodes(input: {
    revisionId: number;
    q: string | null;
    objectType: string | null;
    limit: number;
  }): Promise<BazisNodeSearchResponseDto> {
    await this.assertRevisionExists(input.revisionId);

    const pattern = input.q == null
      ? null
      : `%${input.q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

    const matchPredicate = `
      n.revision_id = $1
      AND ($2::text IS NULL OR n.object_type = $2)
      AND ($3::text IS NULL
        OR n.name ILIKE $3 OR n.detail_code ILIKE $3 OR n.position ILIKE $3
        OR n.designation ILIKE $3 OR n.main_material_name ILIKE $3)
    `;

    const countResult = await this.database.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM bazis_nodes n WHERE ${matchPredicate}`,
      [input.revisionId, input.objectType, pattern],
    );

    const result = await this.database.query<SearchRow>(
      `
      WITH RECURSIVE matches AS (
        SELECT n.bazis_node_id, n.node_kind, n.object_type, n.name, n.position,
               n.designation, n.main_material_name, n.seq
        FROM bazis_nodes n
        WHERE ${matchPredicate}
        ORDER BY n.bazis_node_id
        LIMIT $4
      ),
      ancestry AS (
        SELECT m.bazis_node_id AS match_id, n.bazis_node_id, n.parent_node_id,
               n.name, n.object_type, n.node_kind, 0 AS depth,
               ARRAY[n.bazis_node_id] AS visited
        FROM matches m
        JOIN bazis_nodes n ON n.bazis_node_id = m.bazis_node_id
        UNION ALL
        SELECT a.match_id, p.bazis_node_id, p.parent_node_id,
               p.name, p.object_type, p.node_kind, a.depth + 1,
               a.visited || p.bazis_node_id
        FROM ancestry a
        JOIN bazis_nodes p ON p.bazis_node_id = a.parent_node_id
        WHERE p.revision_id = $1
          AND NOT p.bazis_node_id = ANY(a.visited)
          AND a.depth < 100
      )
      SELECT m.bazis_node_id, m.node_kind, m.object_type, m.name, m.position,
             m.designation, m.main_material_name,
             a.bazis_node_id AS ancestor_id, a.name AS ancestor_name, a.depth
      FROM matches m
      JOIN ancestry a ON a.match_id = m.bazis_node_id
      ORDER BY m.bazis_node_id, a.depth DESC
      `,
      [input.revisionId, input.objectType, pattern, input.limit],
    );

    const itemsById = new Map<number, BazisNodeSearchItemDto>();
    for (const row of result.rows) {
      const matchId = Number(row.bazis_node_id);
      let item = itemsById.get(matchId);
      if (!item) {
        item = {
          bazisNodeId: matchId,
          nodeKind: row.node_kind,
          objectType: row.object_type,
          name: row.name,
          position: row.position,
          designation: row.designation,
          mainMaterialName: row.main_material_name,
          pathNodeIds: [],
          pathTitles: [],
        };
        itemsById.set(matchId, item);
      }
      // depth DESC → первым приходит корень; depth 0 — сам узел, в путь не входит
      if (Number(row.depth) > 0) {
        item.pathNodeIds.push(Number(row.ancestor_id));
        item.pathTitles.push(row.ancestor_name);
      }
    }

    return { items: [...itemsById.values()], totalMatched: Number(countResult.rows[0]?.total ?? 0) };
  }

  async getMaterialsSummary(revisionId: number): Promise<BazisRevisionMaterialsSummaryDto> {
    const revision = await this.database.query<{ summary_json: Record<string, number> | null }>(
      `SELECT summary_json FROM bazis_project_revisions WHERE bazis_revision_id = $1`,
      [revisionId],
    );
    if (revision.rows.length === 0) {
      throw new BazisRevisionNotFoundError(revisionId);
    }

    const panels = await this.database.query<PanelsSummaryRow>(
      `
      SELECT n.main_material_name,
             count(*)::int AS panel_count,
             COALESCE(SUM(COALESCE(n.cumulative_quantity, n.quantity, 1)), 0)::float8 AS total_quantity,
             (COALESCE(SUM(COALESCE(n.length_mm, 0) * COALESCE(n.width_mm, 0)
               * COALESCE(n.cumulative_quantity, n.quantity, 1)), 0) / 1000000.0)::float8 AS total_area_m2,
             mm.target_kind, mm.sheet_material_type_id,
             smt.name AS sheet_material_type_name
      FROM bazis_nodes n
      LEFT JOIN bazis_material_mappings mm
        ON mm.source_kind = 'sheet' AND lower(mm.bazis_name) = lower(n.main_material_name)
      LEFT JOIN sheet_material_types smt
        ON smt.sheet_material_type_id = mm.sheet_material_type_id
      WHERE n.revision_id = $1 AND n.object_type = 'Панель'
      GROUP BY n.main_material_name, mm.target_kind, mm.sheet_material_type_id, smt.name
      ORDER BY panel_count DESC, n.main_material_name
      `,
      [revisionId],
    );

    const hardware = await this.database.query<HardwareSummaryRow>(
      `
      SELECT n.name,
             COALESCE(SUM(COALESCE(n.cumulative_quantity, n.quantity, 1)), 0)::float8 AS total_quantity
      FROM bazis_nodes n
      WHERE n.revision_id = $1 AND n.object_type = 'Фурнитура'
      GROUP BY n.name
      ORDER BY total_quantity DESC, n.name
      `,
      [revisionId],
    );

    const edges = await this.database.query<RawUsageRow>(
      `
      SELECT e.elem->>'Наименование' AS name, count(*)::int AS usage_count,
             SUM(
               CASE WHEN e.elem->>'Длина' ~ '^[0-9]+([.,][0-9]+)?$'
                    THEN replace(e.elem->>'Длина', ',', '.')::numeric
                    ELSE 0 END
             )::float8 AS total_length_mm
      FROM bazis_nodes n
      CROSS JOIN LATERAL (
        SELECT jsonb_array_elements(
          ${jsonArrayOrEmpty(`n.raw_json->'СписокКромок1'->'Кромка'`)}
          || ${jsonArrayOrEmpty(`n.raw_json->'СписокКромок2'->'Кромка'`)}
          || ${jsonArrayOrEmpty(`n.raw_json->'СписокКромок3'->'Кромка'`)}
          || ${jsonArrayOrEmpty(`n.raw_json->'СписокКромок4'->'Кромка'`)}
        ) AS elem
      ) e
      WHERE n.revision_id = $1
        AND COALESCE(e.elem->>'Наименование', '') <> ''
      GROUP BY 1
      ORDER BY usage_count DESC, name
      `,
      [revisionId],
    );

    const films = await this.database.query<RawUsageRow>(
      `
      SELECT ${BAZIS_FACE_FILM_NAME_SQL} AS name, count(*)::int AS usage_count
      FROM bazis_nodes n
      CROSS JOIN LATERAL (
        SELECT jsonb_array_elements(
          ${jsonArrayOrEmpty(`n.raw_json->'ОблицовкаПласти1'->'Пласть'`)}
          || ${jsonArrayOrEmpty(`n.raw_json->'ОблицовкаПласти2'->'Пласть'`)}
        ) AS elem
      ) e
      WHERE n.revision_id = $1
        AND COALESCE(e.elem->>'Наименование', '') <> ''
      GROUP BY 1
      ORDER BY usage_count DESC, name
      `,
      [revisionId],
    );

    return {
      summary: revision.rows[0].summary_json ?? {},
      panelsByMaterial: panels.rows.map((row) => ({
        materialName: row.main_material_name,
        panelCount: Number(row.panel_count),
        totalQuantity: Number(row.total_quantity),
        totalAreaM2: Number(row.total_area_m2),
        mappingTargetKind: row.target_kind ?? null,
        sheetMaterialTypeId: nullableNumber(row.sheet_material_type_id),
        sheetMaterialTypeName: row.sheet_material_type_name ?? null,
      })),
      hardwareByName: hardware.rows.map((row) => ({
        name: row.name,
        totalQuantity: Number(row.total_quantity),
      })),
      edgesByName: edges.rows.map((row) => ({
        name: row.name,
        usageCount: Number(row.usage_count),
        totalLengthMm: row.total_length_mm != null ? Number(row.total_length_mm) : null,
      })),
      filmsByName: films.rows.map((row) => ({ name: row.name, usageCount: Number(row.usage_count), totalLengthMm: null })),
      millingsByName: await this.loadRevisionMillingUsage(revisionId),
    };
  }

  // Фрезеровки панелей ревизии и их фрезеровка ERP — тем же правилом, что при создании
  // заказа (resolvePanelMillingTypeId): сопоставление 'milling'/'ignore' → точное название.
  private async loadRevisionMillingUsage(revisionId: number): Promise<BazisMillingUsageDto[]> {
    const panels = await this.database.query<{ user_properties: unknown; legacy_user_properties: unknown }>(
      `
      SELECT n.raw_json->'ПользовательскиеСвойства' AS user_properties,
             n.raw_json->'Свойство' AS legacy_user_properties
      FROM bazis_nodes n
      WHERE n.revision_id = $1 AND n.object_type = 'Панель'
      `,
      [revisionId],
    );
    const usage = new Map<string, { name: string; usageCount: number }>();
    for (const row of panels.rows) {
      const name = panelCustomMillingName({
        ПользовательскиеСвойства: row.user_properties,
        Свойство: row.legacy_user_properties,
      });
      if (!name) {
        continue;
      }
      const key = normalizeBazisReferenceName(name);
      const existing = usage.get(key);
      if (existing) {
        existing.usageCount += 1;
      } else {
        usage.set(key, { name, usageCount: 1 });
      }
    }
    if (usage.size === 0) {
      return [];
    }

    const entries = [...usage.values()];
    const resolved = await this.database.query<{
      source: 'mapping' | 'catalog';
      name: string;
      target_kind: string | null;
      milling_type_id: number | string | null;
      milling_type_name: string | null;
      sort_at: Date | string | null;
      sort_id: number | string;
    }>(
      `
      SELECT 'mapping'::text AS source, ${BAZIS_NAME_NORMALIZED_SQL('m.bazis_name')} AS name, m.target_kind,
             m.milling_type_id, mt.milling_type_name, m.updated_at AS sort_at, m.bazis_material_mapping_id AS sort_id
      FROM bazis_material_mappings m
      LEFT JOIN milling_types mt ON mt.milling_type_id = m.milling_type_id
      WHERE m.source_kind = 'milling' AND ${BAZIS_NAME_NORMALIZED_SQL('m.bazis_name')} = ANY($1::text[])
      UNION ALL
      SELECT 'catalog'::text AS source, ${BAZIS_NAME_NORMALIZED_SQL('milling_type_name')} AS name,
             NULL::text AS target_kind, milling_type_id, milling_type_name, NULL::timestamptz, milling_type_id
      FROM milling_types
      WHERE ${BAZIS_NAME_NORMALIZED_SQL('milling_type_name')} = ANY($1::text[])
      `,
      [entries.map((entry) => normalizeBazisReferenceName(entry.name))],
    );
    // Как loadMaterialMappingsForPanels: из нескольких написаний — последнее сохранённое;
    // из справочника — первая по id (как loadPanelReferenceLookup).
    const mappingByKey = new Map<string, (typeof resolved.rows)[number]>();
    const catalogByKey = new Map<string, (typeof resolved.rows)[number]>();
    const sortTime = (value: Date | string | null): number => (value == null ? 0 : new Date(value).getTime());
    const ordered = [...resolved.rows].sort((left, right) =>
      sortTime(left.sort_at) - sortTime(right.sort_at) || Number(left.sort_id) - Number(right.sort_id));
    for (const row of ordered) {
      const key = normalizeBazisReferenceName(row.name);
      if (row.source === 'mapping') {
        mappingByKey.set(key, row);
      } else if (!catalogByKey.has(key)) {
        catalogByKey.set(key, row);
      }
    }

    return entries
      .map((entry) => {
        const key = normalizeBazisReferenceName(entry.name);
        const mapping = mappingByKey.get(key);
        if (mapping?.target_kind === 'ignore') {
          return { ...entry, millingTypeId: null, millingTypeName: null, mappingTargetKind: 'ignore' as const };
        }
        if (mapping?.target_kind === 'milling' && mapping.milling_type_id != null) {
          return {
            ...entry,
            millingTypeId: Number(mapping.milling_type_id),
            millingTypeName: mapping.milling_type_name,
            mappingTargetKind: 'milling' as const,
          };
        }
        const catalog = catalogByKey.get(key);
        return {
          ...entry,
          millingTypeId: catalog?.milling_type_id != null ? Number(catalog.milling_type_id) : null,
          millingTypeName: catalog?.milling_type_name ?? null,
          mappingTargetKind: null,
        };
      })
      .sort((left, right) => right.usageCount - left.usageCount || left.name.localeCompare(right.name, 'ru'));
  }

  async listRevisionOrders(revisionId: number): Promise<BazisRevisionOrderDto[]> {
    await this.assertRevisionExists(revisionId);

    const result = await this.database.query<RevisionOrderRow>(
      `
      SELECT bol.order_id,
             o.order_name,
             COALESCE(o.delete_flag, false) AS order_delete_flag,
             bol.created_at::text AS created_at,
             COALESCE(m.nodes_mapped, 0)::int AS nodes_mapped,
             COALESCE(m.details_created, 0)::int AS details_created
      FROM bazis_order_links bol
      JOIN orders o ON o.order_id = bol.order_id
      LEFT JOIN (
        SELECT map.order_id,
               count(*)::int AS nodes_mapped,
               count(*) FILTER (WHERE map.order_detail_id IS NOT NULL)::int AS details_created
        FROM bazis_node_order_detail_map map
        JOIN bazis_nodes n ON n.bazis_node_id = map.node_id
        WHERE n.revision_id = $1
        GROUP BY map.order_id
      ) m ON m.order_id = bol.order_id
      WHERE bol.revision_id = $1
      ORDER BY bol.order_id DESC
      `,
      [revisionId],
    );

    return result.rows.map((row) => ({
      orderId: Number(row.order_id),
      orderName: row.order_name ?? null,
      ...(row.order_delete_flag === true ? { orderDeleted: true } : {}),
      createdAt: row.created_at,
      nodesMapped: Number(row.nodes_mapped),
      detailsCreated: Number(row.details_created),
    }));
  }

  async getRevisionEstimate(revisionId: number): Promise<BazisRevisionEstimateDto> {
    await this.assertRevisionExists(revisionId);

    // Материалы: ОсновнойМатериал каждого узла (jsonb без shape-constraint —
    // объект проверяем через jsonb_typeof, битые строки не должны 500-ить)
    const materials = await this.database.query<EstimateMaterialRow>(
      `
      SELECT n.bazis_node_id, n.name AS node_name, n.object_type,
             n.raw_json->>'Код' AS node_code,
             'main' AS source,
             m.value->>'ID' AS material_id,
             m.value->>'Код' AS code,
             m.value->>'Наименование' AS name,
             m.value->>'ЕдИзм' AS unit,
             m.value->>'Количество' AS quantity,
             m.value->>'Цена' AS price,
             m.value->>'Стоимость' AS total
      FROM bazis_nodes n
      CROSS JOIN LATERAL (SELECT n.raw_json->'ОсновнойМатериал' AS value) m
      WHERE n.revision_id = $1
        AND jsonb_typeof(n.raw_json->'ОсновнойМатериал') = 'object'
        AND COALESCE(m.value->>'Наименование', '') <> ''
      UNION ALL
      SELECT n.bazis_node_id, n.name AS node_name, n.object_type,
             n.raw_json->>'Код' AS node_code,
             'related' AS source,
             r.value->>'ID' AS material_id,
             r.value->>'Код' AS code,
             r.value->>'Наименование' AS name,
             r.value->>'ЕдИзм' AS unit,
             r.value->>'Количество' AS quantity,
             r.value->>'Цена' AS price,
             r.value->>'Стоимость' AS total
      FROM bazis_nodes n
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(n.raw_json->'СопутствующиеМатериалы'->'СопутствующийМатериал') = 'array'
             THEN n.raw_json->'СопутствующиеМатериалы'->'СопутствующийМатериал'
             ELSE '[]'::jsonb END
      ) AS r(value)
      WHERE n.revision_id = $1
        AND COALESCE(r.value->>'Наименование', '') <> ''
      ORDER BY 1
      `,
      [revisionId],
    );

    const operations = await this.database.query<EstimateOperationRow>(
      `
      SELECT n.bazis_node_id, n.name AS node_name,
             o.value->>'Наименование' AS name,
             o.value->>'Код' AS code,
             o.value->>'ЕдИзм' AS unit,
             o.value->>'Количество' AS quantity,
             o.value->>'Цена' AS price,
             o.value->>'Стоимость' AS total
      FROM bazis_nodes n
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(n.raw_json->'СписокОпераций'->'СдельнаяОперация') = 'array'
             THEN n.raw_json->'СписокОпераций'->'СдельнаяОперация'
             ELSE '[]'::jsonb END
      ) AS o(value)
      WHERE n.revision_id = $1
        AND COALESCE(o.value->>'Наименование', '') <> ''
      ORDER BY n.bazis_node_id
      `,
      [revisionId],
    );

    return {
      materials: materials.rows.map((row) => ({
        nodeId: Number(row.bazis_node_id),
        nodeName: row.node_name,
        nodeObjectType: row.object_type,
        source: row.source === 'related' ? 'related' as const : 'main' as const,
        nodeCode: emptyToNull(row.node_code),
        materialId: emptyToNull(row.material_id),
        code: emptyToNull(row.code),
        name: row.name ?? '',
        unit: emptyToNull(row.unit),
        quantity: parseNumeric(row.quantity),
        price: parseNumeric(row.price),
        total: parseNumeric(row.total),
      })),
      operations: operations.rows.map((row) => ({
        nodeId: Number(row.bazis_node_id),
        nodeName: row.node_name,
        name: row.name ?? '',
        code: emptyToNull(row.code),
        unit: emptyToNull(row.unit),
        quantity: parseNumeric(row.quantity),
        price: parseNumeric(row.price),
        total: parseNumeric(row.total),
      })),
    };
  }

  async listMaterialMappings(names?: string[]): Promise<MaterialMappingDto[]> {
    const loweredNames = names?.map((name) => name.toLowerCase()) ?? null;
    const result = await this.database.query<MaterialMappingRow>(
      `
      SELECT bazis_material_mapping_id,
             source_kind,
             bazis_name,
             target_kind,
             sheet_material_type_id,
             film_id,
             edge_type_id,
             milling_type_id
      FROM bazis_material_mappings
      WHERE ($1::text[] IS NULL OR lower(bazis_name) = ANY($1::text[]))
      ORDER BY source_kind, bazis_name
      `,
      [loweredNames],
    );
    return result.rows.map(mapMaterialMappingRow);
  }

  async upsertMaterialMappings(
    currentUser: CurrentUser,
    requestId: string | undefined,
    items: UpsertMaterialMappingDto[],
  ): Promise<MaterialMappingDto[]> {
    return this.database.transaction(async (tx) => {
      await setSessionUser(tx, currentUser.id);
      const saved: MaterialMappingDto[] = [];
      await lockMillingMappingNames(tx, items);
      const actorUserId = numericUserId(currentUser);

      for (const item of items) {
        try {
          saved.push(mapMaterialMappingRow(await upsertMaterialMappingRow(tx, item, actorUserId)));
          await syncMillingMappingSpellings(tx, item, actorUserId);
        } catch (error) {
          if (isForeignKeyViolation(error)) {
            throw new BazisReferenceNotFoundError(item.bazisName);
          }
          throw error;
        }
      }

      await auditService.record(tx, {
        event: 'bazis.material_mapping_set',
        entityType: 'bazis_material_mapping',
        entityId: 'batch',
        actorUserId: currentUser.id,
        actorUsername: currentUser.username,
        actorRole: currentUser.role,
        requestId: requestIdOrFallback(requestId, 'bazis-material-mapping'),
        source: SOURCE,
        before: {},
        after: { count: saved.length },
        metadata: {
          count: saved.length,
          names: items.map((item) => item.bazisName),
        },
      });

      return saved;
    });
  }

  async createOrderFromRevision(
    command: CreateOrderFromRevisionCommand,
  ): Promise<CreateOrderFromRevisionResponseDto> {
    if (!this.orderTransactions) {
      throw new ApiError(500, 'BAZIS_ORDER_CREATE_UNAVAILABLE', 'Order transaction service is not configured');
    }

    const requestId = requestIdOrFallback(command.requestId, 'bazis-create-order');
    const idempotency = await this.database.transaction(async (tx) => {
      await setSessionUser(tx, command.currentUser.id);
      return reconcileBazisIdempotency<CreateOrderFromRevisionResponseDto>(tx, {
        currentUser: command.currentUser,
        idempotencyKey: command.idempotencyKey,
        commandName: CREATE_ORDER_FROM_REVISION_COMMAND_NAME,
        requestHash: hashCreateOrderFromRevisionRequestShape(command),
        entityType: 'bazis_create_order',
      });
    });
    if (idempotency.completedResponse) {
      return idempotency.completedResponse;
    }

    try {
      const revision = await this.loadRevisionProject(command.revisionId);
      if (!revision) {
        await this.failCreateOrderIdempotency(command);
        throw new BazisRevisionNotFoundError(command.revisionId);
      }
      assertBazisProjectHasDesignEngineer(revision);
      if (revision.projectClientId !== command.clientId) {
        await this.failCreateOrderIdempotency(command);
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'Клиент заказа должен совпадать с клиентом проекта Базис',
          {
            errors: [{ field: 'clientId', message: 'Клиент заказа должен совпадать с клиентом проекта Базис' }],
          },
        );
      }

      const panels = await this.loadSelectedPanels(command.revisionId, command.selectedNodeIds);
      if (panels.length === 0) {
        await this.failCreateOrderIdempotency(command);
        throw new BazisNoPanelsSelectedError();
      }

      const mappings = await this.loadMaterialMappingsForPanels(panels);
      const referenceLookup = await this.loadPanelReferenceLookup(panels);
      const unmappedNames = collectUnmappedMaterialNames(panels, mappings, referenceLookup);
      if (unmappedNames.length > 0) {
        await this.failCreateOrderIdempotency(command);
        throw new BazisUnmappedMaterialsError(unmappedNames);
      }
      const dto = buildOrderCreateDto(command, revision, panels, mappings, referenceLookup);
      let response: CreateOrderFromRevisionResponseDto | null = null;

      await this.orderTransactions.create({
        currentUser: command.currentUser,
        requestId,
        dto,
        postPersistHook: async (uow, created) => {
          response = await this.runCreateOrderHook({
            tx: uow.getTransactionClient(),
            requestId,
            command,
            responseOrderName: command.orderName,
            relatedClientId: command.clientId,
            revision,
            panels,
            created,
            detailsCreated: dto.details.length,
          });
        },
      });

      if (!response) {
        throw new ApiError(500, 'BAZIS_ORDER_CREATE_FAILED', 'Не удалось сохранить результат создания заказа');
      }

      return response;
    } catch (error) {
      await this.failCreateOrderIdempotency(command);
      throw error;
    }
  }

  async createOrderFromDraft(
    command: CreateOrderFromDraftCommand,
  ): Promise<CreateOrderFromRevisionResponseDto> {
    if (!this.orderTransactions) {
      throw new ApiError(500, 'BAZIS_ORDER_CREATE_UNAVAILABLE', 'Order transaction service is not configured');
    }
    if (command.nodes.length === 0) {
      throw validationErrorForField('nodes', 'Выберите хотя бы одну деталь Базис-проекта');
    }

    const requestId = requestIdOrFallback(command.requestId, 'bazis-create-order-from-draft');
    const orderForHash = normalizeDraftOrderForHash(command.order);
    const idempotency = await this.database.transaction(async (tx) => {
      await setSessionUser(tx, command.currentUser.id);
      return reconcileBazisIdempotency<CreateOrderFromRevisionResponseDto>(tx, {
        currentUser: command.currentUser,
        idempotencyKey: command.idempotencyKey,
        commandName: CREATE_ORDER_FROM_DRAFT_COMMAND_NAME,
        requestHash: hashCreateOrderFromDraftRequestShape({
          order: orderForHash,
          nodes: command.nodes,
          actorUserId: numericUserId(command.currentUser),
        }),
        entityType: 'bazis_create_order',
      });
    });
    if (idempotency.completedResponse) {
      return idempotency.completedResponse;
    }

    try {
      const revision = await this.loadRevisionProject(command.revisionId);
      if (!revision) {
        await this.failCreateOrderIdempotency(command);
        throw new BazisRevisionNotFoundError(command.revisionId);
      }
      assertBazisProjectHasDesignEngineer(revision);

      const order = sanitizeDraftOrder(command.order, revision.projectId, {
        rootProductCount: revision.rootProductCount,
        panelClientKeys: new Set(command.nodes.map((node) => node.clientKey)),
      });
      if (revision.projectClientId !== order.header.clientId) {
        await this.failCreateOrderIdempotency(command);
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'Клиент заказа должен совпадать с клиентом проекта Базис',
          {
            errors: [{ field: 'clientId', message: 'Клиент заказа должен совпадать с клиентом проекта Базис' }],
          },
        );
      }

      assertUniqueDraftNodeMappings(command.nodes);
      assertDraftNodeClientKeys(command.nodes, order);

      await this.assertPanelNodesBelongToRevision(
        command.revisionId,
        command.nodes.map((node) => node.bazisNodeId),
        'nodes',
      );
      // Черновик собран раньше (или пришёл прямым POST): фрезеровка панели, которой нет ни в
      // сопоставлениях, ни в справочнике, не должна молча уйти в заказ — как в остальных командах.
      const draftPanels = await this.loadSelectedPanels(
        command.revisionId,
        uniqueNumbers(command.nodes.map((node) => node.bazisNodeId)),
      );
      const unresolvedMillings = collectUnresolvedMillingNames(
        draftPanels,
        await this.loadMaterialMappingsForPanels(draftPanels),
        await this.loadPanelReferenceLookup(draftPanels),
      );
      if (unresolvedMillings.length > 0) {
        await this.failCreateOrderIdempotency(command);
        throw new BazisUnmappedMaterialsError(
          unresolvedMillings.map((name) => `${name}${UNMAPPED_MILLING_SUFFIX}`),
        );
      }
      let response: CreateOrderFromRevisionResponseDto | null = null;
      const clientKeyByNodeId = new Map(command.nodes.map((node) => [node.bazisNodeId, node.clientKey]));

      await this.orderTransactions.create({
        currentUser: command.currentUser,
        requestId,
        dto: order,
        postPersistHook: async (uow, created) => {
          response = await this.runCreateOrderHook({
            tx: uow.getTransactionClient(),
            requestId,
            command,
            responseOrderName: order.header.orderName,
            relatedClientId: order.header.clientId,
            revision,
            panels: command.nodes.map((node) => ({ bazisNodeId: node.bazisNodeId })),
            created,
            detailsCreated: order.details.length,
            clientKeyByNodeId,
            metadataSource: 'panels_draft',
            outboxIdempotencyKey: `bazis-order-created-draft-${created.orderId}`,
          });
        },
      });

      if (!response) {
        throw new ApiError(500, 'BAZIS_ORDER_CREATE_FAILED', 'Не удалось сохранить результат создания заказа');
      }

      return response;
    } catch (error) {
      await this.failCreateOrderIdempotency(command);
      throw error;
    }
  }

  async addToOrder(command: AddToOrderCommand): Promise<BazisAddToOrderResponseDto> {
    if (!this.orderTransactions?.update) {
      throw new ApiError(500, 'BAZIS_ADD_TO_ORDER_UNAVAILABLE', 'Order transaction service is not configured');
    }

    assertValidAddToOrderShape(command);

    const requestId = requestIdOrFallback(command.requestId, 'bazis-add-to-order');
    const idempotency = await this.database.transaction(async (tx) => {
      await setSessionUser(tx, command.currentUser.id);
      return reconcileBazisIdempotency<BazisAddToOrderResponseDto>(tx, {
        currentUser: command.currentUser,
        idempotencyKey: command.idempotencyKey,
        commandName: ADD_TO_ORDER_COMMAND_NAME,
        requestHash: hashAddToOrderRequestShape(command),
        entityType: 'bazis_add_to_order',
      });
    });
    if (idempotency.completedResponse) {
      return idempotency.completedResponse;
    }

    try {
      const revision = await this.loadRevisionProject(command.revisionId);
      if (!revision) {
        await this.failBazisIdempotency(command.currentUser, command.idempotencyKey);
        throw new BazisRevisionNotFoundError(command.revisionId);
      }

      const currentOrder = await this.loadOrderById(command.currentUser, command.orderId);
      if (!currentOrder || currentOrder.header.clientId !== revision.projectClientId) {
        await this.failBazisIdempotency(command.currentUser, command.idempotencyKey);
        throw validationErrorForField(
          'orderId',
          'Заказ должен существовать и принадлежать клиенту проекта Базис',
        );
      }

      const selectedNodeIds = uniqueNumbers([
        ...command.adds,
        ...command.replaces.map((pair) => pair.bazisNodeId),
      ]);
      await this.assertPanelNodesBelongToRevision(command.revisionId, selectedNodeIds, 'adds');
      const panels = await this.loadSelectedPanels(command.revisionId, selectedNodeIds);
      const panelsByNodeId = new Map(panels.map((panel) => [panel.bazisNodeId, panel] as const));

      const mappings = await this.loadMaterialMappingsForPanels(panels);
      const referenceLookup = await this.loadPanelReferenceLookup(panels);
      const unmappedNames = collectUnmappedMaterialNames(panels, mappings, referenceLookup);
      if (unmappedNames.length > 0) {
        await this.failBazisIdempotency(command.currentUser, command.idempotencyKey);
        throw new BazisUnmappedMaterialsError(unmappedNames);
      }

      const merge = buildAddToOrderSaveDto({
        order: currentOrder,
        revision,
        command,
        panelsByNodeId,
        mappings,
        referenceLookup,
      });
      let response: BazisAddToOrderResponseDto | null = null;

      await this.orderTransactions.update({
        currentUser: command.currentUser,
        requestId,
        orderId: command.orderId,
        dto: merge.dto,
        prePersistHook: async (uow) => {
          const conflicts = await detectAddToOrderConflicts({
            db: uow.getTransactionClient(),
            bazisProjectId: revision.bazisProjectId,
            orderId: command.orderId,
            adds: command.adds,
            replaces: command.replaces,
            skips: command.skips,
          });
          if (conflicts) {
            throw new BazisAddToOrderConflictError(conflicts);
          }
        },
        postPersistHook: async (uow, updated) => {
          const tx = uow.getTransactionClient();

          for (const bazisNodeId of command.adds) {
            const clientKey = clientKeyForNode(bazisNodeId);
            const orderDetailId = updated.detailIdsByClientKey.get(clientKey);
            if (!orderDetailId) {
              throw new ApiError(500, 'BAZIS_ADD_TO_ORDER_FAILED', `Detail id missing for ${clientKey}`);
            }
            await upsertBazisNodeOrderDetailMap(tx, {
              bazisNodeId,
              orderDetailId,
              orderId: command.orderId,
            });
          }

          for (const pair of command.replaces) {
            await tx.query(
              `
              DELETE FROM bazis_node_order_detail_map
              WHERE order_id = $1
                AND order_detail_id = $2
                AND mapping_kind <> 'imported'
              `,
              [command.orderId, pair.orderDetailId],
            );
            await upsertBazisNodeOrderDetailMap(tx, {
              bazisNodeId: pair.bazisNodeId,
              orderDetailId: pair.orderDetailId,
              orderId: command.orderId,
            });
          }

          await tx.query(
            `
            INSERT INTO bazis_order_links (bazis_project_id, order_id, revision_id)
            VALUES ($1, $2, $3)
            ON CONFLICT (bazis_project_id, order_id) DO NOTHING
            `,
            [revision.bazisProjectId, command.orderId, revision.revisionId],
          );

          const auditId = await auditService.record(tx, {
            event: 'bazis.order_details_added',
            entityType: 'order',
            entityId: String(command.orderId),
            actorUserId: command.currentUser.id,
            actorUsername: command.currentUser.username,
            actorRole: command.currentUser.role,
            requestId,
            source: SOURCE,
            relatedOrderId: command.orderId,
            relatedClientId: currentOrder.header.clientId,
            before: { replaced: merge.replacedBefore },
            after: {
              addedNodeIds: command.adds,
              replacedPairs: command.replaces,
              detailsAdded: command.adds.length,
              detailsReplaced: command.replaces.length,
            },
            metadata: {
              revisionId: revision.revisionId,
              bazisProjectId: revision.bazisProjectId,
              idempotencyKey: command.idempotencyKey,
            },
            relatedEntities: [
              { entityType: 'project', entityId: revision.projectId },
              { entityType: 'bazis_project', entityId: revision.bazisProjectId },
              { entityType: 'bazis_revision', entityId: revision.revisionId },
            ],
          });

          await tx.query(
            `
            INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
            VALUES ($1, $2, $3, $4::jsonb, $5)
            ON CONFLICT (idempotency_key) DO NOTHING
            `,
            [
              'bazis.order_details_added',
              'order',
              String(command.orderId),
              JSON.stringify({
                orderId: command.orderId,
                clientId: currentOrder.header.clientId,
                bazisProjectId: revision.bazisProjectId,
                revisionId: revision.revisionId,
                projectId: revision.projectId,
                addedNodeIds: command.adds,
                replacedPairs: command.replaces,
                auditId,
              }),
              `bazis-order-details-added-${command.orderId}-${command.idempotencyKey}`,
            ],
          );

          response = {
            orderId: command.orderId,
            detailsAdded: command.adds.length,
            detailsReplaced: command.replaces.length,
            requestId,
          };
          await completeBazisIdempotency(tx, command.idempotencyKey, response);
        },
      });

      if (!response) {
        throw new ApiError(500, 'BAZIS_ADD_TO_ORDER_FAILED', 'Не удалось сохранить результат добавления панелей');
      }

      return response;
    } catch (error) {
      await this.failBazisIdempotency(command.currentUser, command.idempotencyKey);
      throw error;
    }
  }

  async buildOrderDraft(command: BuildOrderDraftCommand): Promise<BazisOrderDraftResponseDto> {
    const revision = await this.loadRevisionProject(command.revisionId);
    if (!revision) {
      throw new BazisRevisionNotFoundError(command.revisionId);
    }

    const panels = await this.loadSelectedPanels(command.revisionId, command.selectedNodeIds);
    if (panels.length === 0) {
      throw new BazisNoPanelsSelectedError();
    }

    const mappings = await this.loadMaterialMappingsForPanels(panels);
    const referenceLookup = await this.loadPanelReferenceLookup(panels);
    const unmappedNames = collectUnmappedMaterialNames(panels, mappings, referenceLookup);
    if (unmappedNames.length > 0) {
      throw new BazisUnmappedMaterialsError(unmappedNames);
    }

    if (command.targetOrderId != null) {
      // Единый read-путь с GET /orders/:id и командой add-to-order (paritет
      // sheet-флагов/delete_flag; отдельного raw-SQL входа в orders нет).
      const targetOrder = await this.loadOrderById(command.currentUser, command.targetOrderId);
      if (!targetOrder || targetOrder.header.clientId !== revision.projectClientId) {
        throw new ApiError(
          422,
          'VALIDATION_ERROR',
          'Целевой заказ должен принадлежать клиенту проекта Базис',
          {
            errors: [
              {
                field: 'targetOrderId',
                message: 'Целевой заказ должен принадлежать клиенту проекта Базис',
              },
            ],
          },
        );
      }
    }

    const details = buildDraftDetails(panels, mappings, revision, referenceLookup);
    const duplicates =
      command.targetOrderId == null
        ? []
        : await computeTargetOrderDuplicates(this.database, {
            bazisProjectId: revision.bazisProjectId,
            orderId: command.targetOrderId,
            nodeIds: details.map((detail) => detail.bazisNodeId),
          });

    return {
      revisionId: revision.revisionId,
      projectId: revision.projectId,
      clientId: revision.projectClientId,
      clientName: revision.clientName,
      bazisProjectName: revision.bazisProjectName,
      bazisOrderNo: revision.revisionBazisOrderNo,
      details,
      duplicates,
    };
  }

  async exportCutXls(command: ExportBazisCutXlsCommand) {
    const revision = await this.loadRevisionProject(command.revisionId);
    if (!revision) {
      throw new BazisRevisionNotFoundError(command.revisionId);
    }

    const selectedNodeIds = uniqueNumbers(command.selectedNodeIds);
    await this.assertPanelNodesBelongToRevision(command.revisionId, selectedNodeIds, 'selectedNodeIds');
    const panels = await this.loadSelectedPanels(command.revisionId, selectedNodeIds);
    if (panels.length === 0) {
      throw new BazisNoPanelsSelectedError();
    }

    const mappings = await this.loadMaterialMappingsForPanels(panels);
    const referenceLookup = await this.loadPanelReferenceLookup(panels);
    const unmappedNames = collectUnmappedMaterialNames(panels, mappings, referenceLookup);
    if (unmappedNames.length > 0) {
      throw new BazisUnmappedMaterialsError(unmappedNames);
    }

    const draftDetails = buildDraftDetails(panels, mappings, revision, referenceLookup);
    const rootProductCount = revision.rootProductCount;
    const exportReferences = await this.loadCutExportReferences(draftDetails);
    const panelsById = new Map(panels.map((panel) => [panel.bazisNodeId, panel] as const));
    const invalidNodeIds: number[] = [];
    const exportDetails = draftDetails.flatMap((detail, index) => {
      const panel = panelsById.get(detail.bazisNodeId);
      const sheet = detail.sheetMaterialTypeId == null
        ? undefined
        : exportReferences.get(`sheet:${detail.sheetMaterialTypeId}`);
      const milling = exportReferences.get(`milling:${detail.millingTypeId}`);
      const film = detail.filmId == null ? undefined : exportReferences.get(`film:${detail.filmId}`);
      const thicknessMm = nullableNumber(sheet?.thickness_mm);
      if (
        !panel
        || !sheet?.reference_name.trim()
        || thicknessMm == null
        || thicknessMm <= 0
        || !milling
        || (detail.filmId != null && !film)
      ) {
        invalidNodeIds.push(detail.bazisNodeId);
        return [];
      }

      const labels = resolveBazisDetailLabels({
        rootProductCount,
        productOrderNo: panel.productOrderNo,
        revisionBazisOrderNo: revision.revisionBazisOrderNo,
        detailBazisProject: detail.basisProject,
        detailBazisProduct: detail.basisProduct,
      });
      const fields = mapBazisCutSnapshotFields({
        materialName: sheet.reference_name,
        thicknessMm,
        detailNumber: index + 1,
        importedFromBazisProject: true,
        bazisProject: labels.sourceBazisProjectName,
        bazisOrder: labels.sourceBazisOrderNo,
        bazisNodeDesignation: panel.designation,
        basisDesignation: detail.basisDesignation,
        basisData: detail.basisData,
        detailName: detail.detailName,
        heightMm: detail.height,
        widthMm: detail.width,
        quantity: detail.quantity,
        note: null,
        milling: milling.reference_name,
        film: film?.reference_name ?? null,
        doweling: detail.doweling,
        verticalTexture: panel.textureOrientation?.trim() === 'Вертикальная',
      });
      if (!fields) {
        invalidNodeIds.push(detail.bazisNodeId);
        return [];
      }
      return [{
        ...fields,
        sourceBazisProjectName: labels.sourceBazisProjectName,
        sourceBazisOrderNo: labels.sourceBazisOrderNo,
        sourceBazisProductName: labels.sourceBazisProductName,
        sourceBathCutNumber: '',
        sourceOrderDetailId: null,
        sourceOrderId: null,
        sourceProjectId: revision.projectId,
        sourceBazisProjectId: revision.bazisProjectId,
        sourceBazisRevisionId: revision.revisionId,
        sourceBazisNodeId: detail.bazisNodeId,
        xlsOrder: labels.sourceBazisProjectName,
      }];
    });

    if (invalidNodeIds.length > 0) {
      throw new ApiError(
        422,
        'BAZIS_CUT_DETAIL_NOT_EXPORTABLE',
        'Некоторые панели нельзя экспортировать',
        { nodeIds: uniqueNumbers(invalidNodeIds) },
      );
    }

    const quantity = exportDetails.reduce((sum, detail) => sum + detail.quantity, 0);
    const requestId = command.requestId ?? `bazis-cut-export-${command.revisionId}`;
    const bytes = await this.database.transaction(async (tx) => {
      await setSessionUser(tx, command.currentUser.id);
      const template = this.exportTemplates ? await this.exportTemplates.resolveForExport({
        templateId: command.templateId,
        targetScreen: 'bazis_project_card',
        sourceType: 'bazis_project_panel',
        format: 'xls_biff8',
        client: tx,
      }) : null;
      const rendered = template
        ? buildBazisCutXlsFromTemplate(exportDetails, template)
        : buildBazisCutXls(exportDetails);
      await auditService.record(tx, {
        event: 'bazis.cut_xls_exported',
        entityType: 'bazis_revision',
        entityId: String(command.revisionId),
        actorUserId: command.currentUser.id,
        actorUsername: command.currentUser.username,
        actorRole: command.currentUser.role,
        requestId,
        source: SOURCE,
        relatedEntities: [
          { entityType: 'project', entityId: revision.projectId },
          { entityType: 'bazis_project', entityId: revision.bazisProjectId },
          { entityType: 'bazis_revision', entityId: command.revisionId },
        ],
        before: {},
        after: {
          revisionId: command.revisionId,
          positionCount: exportDetails.length,
          quantity,
        },
        metadata: {
          action: 'bazis_cut_xls_export',
          format: 'biff8',
          bytes: rendered.length,
          selectedNodeIds,
          requestId,
          ...(template ? { templateId: template.exportTemplateId, templateCode: template.code,
            templateVersion: template.version, templateHash: template.templateHash } : {}),
        },
      });
      return rendered;
    });

    return {
      bytes,
      bazisProjectId: revision.bazisProjectId,
      bazisProjectName: revision.bazisProjectName,
      revisionId: command.revisionId,
      positionCount: exportDetails.length,
      quantity,
    };
  }

  private async assertRevisionExists(revisionId: number): Promise<void> {
    const result = await this.database.query<{ ok: number }>(
      `SELECT 1 AS ok FROM bazis_project_revisions WHERE bazis_revision_id = $1`,
      [revisionId],
    );
    if (result.rows.length === 0) {
      throw new BazisRevisionNotFoundError(revisionId);
    }
  }

  private async loadRevisionProject(revisionId: number): Promise<{
    revisionId: number;
    bazisProjectId: number;
    projectId: number;
    bazisProjectName: string;
    revisionBazisOrderNo: string | null;
    projectClientId: number | null;
    clientName: string | null;
    designEngineerId: number | null;
    designEngineerName: string | null;
    rootProductCount: number;
  } | null> {
    const result = await this.database.query<RevisionProjectRow>(
      `
      SELECT r.bazis_revision_id,
             r.bazis_project_id,
             bp.project_id,
             bp.name AS bazis_project_name,
             r.bazis_order_no AS revision_bazis_order_no,
             p.client_id AS project_client_id,
             c.client_name,
             bp.design_engineer_id,
             employee.full_name AS design_engineer_name,
             (
               SELECT COUNT(*)::int
               FROM bazis_nodes root_product
               WHERE root_product.revision_id = r.bazis_revision_id
                 AND root_product.parent_node_id IS NULL
                 AND root_product.node_kind = 'product'
             ) AS root_product_count
      FROM bazis_project_revisions r
      JOIN bazis_projects bp ON bp.bazis_project_id = r.bazis_project_id
      LEFT JOIN projects p ON p.project_id = bp.project_id
      LEFT JOIN clients c ON c.client_id = p.client_id
      LEFT JOIN employees employee ON employee.employee_id = bp.design_engineer_id
      WHERE r.bazis_revision_id = $1
      `,
      [revisionId],
    );
    const row = result.rows[0];
    if (!row) {
      return null;
    }
    if (row.project_id == null) {
      throw new BazisReferenceNotFoundError('projectId');
    }
    return {
      revisionId: Number(row.bazis_revision_id),
      bazisProjectId: Number(row.bazis_project_id),
      projectId: Number(row.project_id),
      bazisProjectName: row.bazis_project_name,
      revisionBazisOrderNo: row.revision_bazis_order_no,
      projectClientId: nullableNumber(row.project_client_id),
      clientName: row.client_name,
      designEngineerId: nullableNumber(row.design_engineer_id),
      designEngineerName: row.design_engineer_name,
      rootProductCount: Number(row.root_product_count ?? 0),
    };
  }

  private async loadSelectedPanels(
    revisionId: number,
    selectedNodeIds: readonly number[],
  ): Promise<Array<{
    bazisNodeId: number;
    name: string | null;
    position: string | null;
    designation: string | null;
    cumulativeQuantity: number | null;
    lengthMm: number | null;
    widthMm: number | null;
    textureOrientation: string | null;
    mainMaterialName: string | null;
    productName: string | null;
    productOrderNo: string | null;
    rawJson: Record<string, unknown> | null;
  }>> {
    const result = await this.database.query<SelectedPanelRow>(
      `
      WITH RECURSIVE sel AS (
        SELECT n.*
        FROM bazis_nodes n
        WHERE n.revision_id = $1
          AND n.bazis_node_id = ANY($2::bigint[])
        UNION
        SELECT n.*
        FROM bazis_nodes n
        JOIN sel s ON n.parent_node_id = s.bazis_node_id
        WHERE n.revision_id = $1
      ),
      panels AS (
        SELECT DISTINCT
               s.bazis_node_id,
               s.parent_node_id,
               s.object_type,
               s.name,
               s.position,
               s.designation,
               s.cumulative_quantity,
               s.length_mm,
               s.width_mm,
               s.texture_orientation,
               s.main_material_name,
               s.raw_json
        FROM sel s
        WHERE s.object_type = 'Панель'
      ),
      panel_ancestry AS (
        SELECT p.bazis_node_id AS panel_id,
               p.bazis_node_id,
               p.parent_node_id,
               p.name,
               p.raw_json,
               0 AS depth,
               ARRAY[p.bazis_node_id] AS visited
        FROM panels p
        UNION ALL
        SELECT a.panel_id,
               parent.bazis_node_id,
               parent.parent_node_id,
               parent.name,
               parent.raw_json,
               a.depth + 1,
               a.visited || parent.bazis_node_id
        FROM panel_ancestry a
        JOIN bazis_nodes parent ON parent.bazis_node_id = a.parent_node_id
        WHERE parent.revision_id = $1
          AND NOT parent.bazis_node_id = ANY(a.visited)
          AND a.depth < 100
      ),
      root_products AS (
        SELECT DISTINCT ON (panel_id)
               panel_id,
               name AS product_name,
               NULLIF(trim(raw_json->>'Заказ'), '') AS product_order_no
        FROM panel_ancestry
        ORDER BY panel_id, depth DESC
      )
      SELECT p.bazis_node_id,
             p.object_type,
             p.name,
             p.position,
             p.designation,
             p.cumulative_quantity,
             p.length_mm,
             p.width_mm,
             p.texture_orientation,
             p.main_material_name,
             rp.product_name,
             rp.product_order_no,
             p.raw_json
      FROM panels p
      LEFT JOIN root_products rp ON rp.panel_id = p.bazis_node_id
      ORDER BY p.bazis_node_id
      `,
      [revisionId, [...new Set(selectedNodeIds)]],
    );

    return result.rows.map((row) => ({
      bazisNodeId: Number(row.bazis_node_id),
      name: row.name,
      position: row.position,
      designation: row.designation,
      cumulativeQuantity: nullableNumber(row.cumulative_quantity),
      lengthMm: nullableNumber(row.length_mm),
      widthMm: nullableNumber(row.width_mm),
      textureOrientation: row.texture_orientation,
      mainMaterialName: row.main_material_name,
      productName: row.product_name,
      productOrderNo: row.product_order_no,
      rawJson: row.raw_json ?? null,
    }));
  }

  private async assertPanelNodesBelongToRevision(
    revisionId: number,
    nodeIds: readonly number[],
    field: string,
  ): Promise<void> {
    if (nodeIds.length === 0) {
      return;
    }

    const uniqueNodeIds = [...new Set(nodeIds)];
    const result = await this.database.query<DraftNodeLookupRow>(
      `
      SELECT bazis_node_id, object_type
      FROM bazis_nodes
      WHERE revision_id = $1
        AND bazis_node_id = ANY($2::bigint[])
      ORDER BY bazis_node_id
      `,
      [revisionId, uniqueNodeIds],
    );
    const rows = result.rows.map((row) => ({
      bazisNodeId: Number(row.bazis_node_id),
      objectType: row.object_type,
    }));

    if (rows.length !== uniqueNodeIds.length || rows.some((row) => row.objectType !== 'Панель')) {
      throw validationErrorForField(field, 'Указанные узлы должны быть панелями из выбранной ревизии');
    }
  }

  private async loadOrderById(currentUser: CurrentUser, orderId: number): Promise<OrderDto | null> {
    const reader = new PgOrderReadRepository(this.database, this.sheetOrdersReads);
    return reader.getOrderById({ currentUser, orderId });
  }

  private async loadMaterialMappingsForPanels(
    panels: ReadonlyArray<{
      mainMaterialName: string | null;
      rawJson: Record<string, unknown> | null;
    }>,
  ): Promise<Map<string, MaterialLookupRow>> {
    const pairs = new Map<string, { sourceKind: string; name: string }>();
    // Фрезеровки ищутся по нормализованному имени (регистр, ё/е, пробелы) — как группирует
    // их импорт; при нескольких написаниях одного имени побеждает последнее сохранённое.
    const millingNames = new Set<string>();

    for (const panel of panels) {
      if (panel.mainMaterialName) {
        const lowered = panel.mainMaterialName.toLowerCase();
        pairs.set(`sheet:${normalizeBazisReferenceName(panel.mainMaterialName)}`, {
          sourceKind: 'sheet',
          name: lowered,
        });
      }
      // Новое имя плёнки («Название; Поставщик») и прежнее — сохранённый ранее выбор не теряется.
      for (const filmName of panelFilmNameCandidates(panel.rawJson)) {
        pairs.set(`film:${normalizeBazisReferenceName(filmName)}`, {
          sourceKind: 'film',
          name: filmName.toLowerCase(),
        });
      }
      const millingName = panelCustomMillingName(panel.rawJson);
      if (millingName) {
        millingNames.add(normalizeBazisReferenceName(millingName));
      }
    }

    if (pairs.size === 0 && millingNames.size === 0) {
      return new Map();
    }

    const rows = await this.database.query<MaterialLookupRow>(
      `
      SELECT source_kind,
             lower(bazis_name) AS name,
             target_kind,
             sheet_material_type_id,
             film_id,
             edge_type_id,
             milling_type_id
      FROM bazis_material_mappings
      WHERE (source_kind, lower(bazis_name)) IN
            (SELECT unnest($1::text[]), unnest($2::text[]))
         OR (source_kind = 'milling' AND ${BAZIS_NAME_NORMALIZED_SQL('bazis_name')} = ANY($3::text[]))
      ORDER BY updated_at, bazis_material_mapping_id
      `,
      [
        [...pairs.values()].map((pair) => pair.sourceKind),
        [...pairs.values()].map((pair) => pair.name),
        [...millingNames],
      ],
    );

    return new Map(
      rows.rows.map((row) => [
        `${row.source_kind}:${normalizeBazisReferenceName(row.name)}`,
        row,
      ]),
    );
  }

  private async loadPanelReferenceLookup(
    panels: ReadonlyArray<{ rawJson: Record<string, unknown> | null }>,
  ): Promise<BazisDraftReferenceLookup> {
    const millingNames = new Set<string>();
    const filmNames = new Set<string>();

    for (const panel of panels) {
      const millingName = panelCustomMillingName(panel.rawJson);
      if (millingName) {
        millingNames.add(normalizeBazisReferenceName(millingName));
      }
      for (const filmName of [panelLookupFilmName(panel.rawJson), panelLegacyLookupFilmName(panel.rawJson)]) {
        if (filmName) {
          filmNames.add(normalizeBazisReferenceName(filmName));
        }
      }
    }

    if (millingNames.size === 0 && filmNames.size === 0) {
      return new Map();
    }

    const rows = await this.database.query<PanelReferenceLookupRow>(
      `
      SELECT 'milling'::text AS reference_kind,
             milling_type_id AS reference_id,
             regexp_replace(
               replace(lower(btrim(milling_type_name)), 'ё', 'е'),
               '[[:space:]]+',
               ' ',
               'g'
             ) AS name
      FROM milling_types
      WHERE regexp_replace(
              replace(lower(btrim(milling_type_name)), 'ё', 'е'),
              '[[:space:]]+',
              ' ',
              'g'
            ) = ANY($1::text[])
      UNION ALL
      SELECT 'film'::text AS reference_kind,
             film_id AS reference_id,
             regexp_replace(
               replace(lower(btrim(film_name)), 'ё', 'е'),
               '[[:space:]]+',
               ' ',
               'g'
             ) AS name
      FROM films
      WHERE regexp_replace(
              replace(lower(btrim(film_name)), 'ё', 'е'),
              '[[:space:]]+',
              ' ',
              'g'
            ) = ANY($2::text[])
      ORDER BY reference_kind, reference_id
      `,
      [[...millingNames], [...filmNames]],
    );

    const lookup = new Map<string, number>();
    for (const row of rows.rows) {
      const key = bazisReferenceLookupKey(row.reference_kind, row.name);
      if (!lookup.has(key)) {
        lookup.set(key, Number(row.reference_id));
      }
    }
    return lookup;
  }

  private async loadCutExportReferences(
    details: ReadonlyArray<{
      sheetMaterialTypeId: number | null;
      millingTypeId: number;
      filmId: number | null;
    }>,
  ): Promise<Map<string, CutExportReferenceRow>> {
    const sheetIds = uniqueNumbers(
      details.flatMap((detail) => detail.sheetMaterialTypeId == null ? [] : [detail.sheetMaterialTypeId]),
    );
    const millingIds = uniqueNumbers(details.map((detail) => detail.millingTypeId));
    const filmIds = uniqueNumbers(
      details.flatMap((detail) => detail.filmId == null ? [] : [detail.filmId]),
    );
    const result = await this.database.query<CutExportReferenceRow>(
      `
      SELECT 'sheet'::text AS reference_kind,
             sheet_material_type_id AS reference_id,
             name::text AS reference_name,
             thickness_mm
      FROM sheet_material_types
      WHERE sheet_material_type_id = ANY($1::bigint[])
      UNION ALL
      SELECT 'milling'::text AS reference_kind,
             milling_type_id AS reference_id,
             milling_type_name::text AS reference_name,
             NULL::numeric AS thickness_mm
      FROM milling_types
      WHERE milling_type_id = ANY($2::bigint[])
      UNION ALL
      SELECT 'film'::text AS reference_kind,
             film_id AS reference_id,
             film_name::text AS reference_name,
             NULL::numeric AS thickness_mm
      FROM films
      WHERE film_id = ANY($3::bigint[])
      ORDER BY reference_kind, reference_id
      `,
      [sheetIds, millingIds, filmIds],
    );
    return new Map(
      result.rows.map((row) => [`${row.reference_kind}:${Number(row.reference_id)}`, row]),
    );
  }

  private async runCreateOrderHook(input: {
    tx: TransactionClient;
    requestId: string;
    command: CreateOrderFromRevisionCommand | CreateOrderFromDraftCommand;
    responseOrderName: string;
    relatedClientId: number;
    revision: {
      revisionId: number;
      bazisProjectId: number;
      projectId: number;
      bazisProjectName: string;
      revisionBazisOrderNo: string | null;
      designEngineerId: number;
      designEngineerName: string | null;
    };
    panels: ReadonlyArray<{ bazisNodeId: number }>;
    created: { orderId: number; detailIdsByClientKey: Map<string, number> };
    detailsCreated: number;
    clientKeyByNodeId?: ReadonlyMap<number, string>;
    metadataSource?: 'panels_draft';
    outboxIdempotencyKey?: string;
  }): Promise<CreateOrderFromRevisionResponseDto> {
    // Карточка Базис-проекта (миграция 279, план v8 §0a): иерархия блокировок группа → карточка → XML-проект →
    // ревизия. Группа уже заблокирована созданием заказа; карточка и XML-проект — до ревизии.
    const cardContext: CardWriteContext = {
      database: this.database,
      tx: input.tx,
      currentUser: input.command.currentUser,
      requestId: input.requestId,
      source: SOURCE,
    };
    const cardState = await lockXmlProjectWithCard(input.tx, input.revision.bazisProjectId);
    // The design engineer was read before the transaction; under the lock of the XML project it must still be the
    // same one: an import in between may have cleared or replaced it, and it is written to the card and to the audit.
    const lockedEngineer = await input.tx.query<{ design_engineer_id: string | number | null }>(
      'SELECT design_engineer_id FROM bazis_projects WHERE bazis_project_id = $1',
      [input.revision.bazisProjectId],
    );
    if (nullableNumber(lockedEngineer.rows[0]?.design_engineer_id ?? null) !== input.revision.designEngineerId) {
      throw new BazisProjectCardChangedError(input.revision.bazisProjectId);
    }
    const resolution = resolveCard(cardState);
    if (resolution.kind === 'none') {
      assertCardCreatable(input.command.currentUser);
    } else {
      await assertCardWritable(cardContext, resolution.card.cardId, input.created.orderId);
    }

    // Единый порядок локов с retention-prune (revision → nodes): сначала
    // KEY SHARE на строку ревизии, потом FK-локи на nodes через map-инсерты.
    // Ревизия исчезла (конкурентный prune) → 404, а не FK-ошибка/deadlock.
    const revisionLock = await input.tx.query<{ bazis_revision_id: number | string }>(
      `
      SELECT bazis_revision_id
      FROM bazis_project_revisions
      WHERE bazis_revision_id = $1
      FOR KEY SHARE
      `,
      [input.revision.revisionId],
    );
    if (revisionLock.rows.length === 0) {
      throw new BazisRevisionNotFoundError(input.revision.revisionId);
    }

    for (const panel of input.panels) {
      const clientKey = input.clientKeyByNodeId?.get(panel.bazisNodeId) ?? clientKeyForNode(panel.bazisNodeId);
      await input.tx.query(
        `
        INSERT INTO bazis_node_order_detail_map (node_id, order_detail_id, order_id, mapping_kind)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (node_id, order_id) DO NOTHING
        `,
        [
          panel.bazisNodeId,
          input.created.detailIdsByClientKey.get(clientKey) ?? null,
          input.created.orderId,
          'created',
        ],
      );
    }

    await input.tx.query(
      `
      INSERT INTO bazis_order_links (bazis_project_id, order_id, revision_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (bazis_project_id, order_id) DO NOTHING
      `,
      [input.revision.bazisProjectId, input.created.orderId, input.revision.revisionId],
    );

    // Заказ — в карточку XML-проекта; поля карточки не меняются. Нет карточки — создаётся (как прежняя присадка).
    let dowelingOrderId: number;
    let dowelingOrderName: string;
    if (resolution.kind === 'none') {
      const productionStatus = await input.tx.query<{ production_status_id: number | string | null }>(
        `
        SELECT production_status_id
        FROM production_statuses
        WHERE lower(btrim(production_status_code)) = 'drawn'
        ORDER BY production_status_id
        LIMIT 1
        `,
      );
      const productionStatusId = nullableNumber(productionStatus.rows[0]?.production_status_id);
      if (productionStatusId == null) {
        throw new ApiError(
          500,
          'BAZIS_DOWELING_DEFAULT_STATUS_MISSING',
          'Не найден производственный статус «drawn» для Базис-проекта',
        );
      }
      dowelingOrderName = input.revision.revisionBazisOrderNo?.trim() || input.revision.bazisProjectName.trim();
      const card = await createCardForXml(cardContext, {
        bazisProjectId: input.revision.bazisProjectId,
        projectId: input.revision.projectId,
        groupClientId: cardState.groupClientId,
        name: dowelingOrderName,
        designEngineerId: input.revision.designEngineerId,
        productionStatusId,
        partsCount: input.detailsCreated,
        origin: 'bazis_create_order',
        clientSource: 'order',
        createdKey: `bazis-doweling-created-${input.created.orderId}`,
      });
      dowelingOrderId = card.cardId;
      // Прежние читатели legacy-колонки (отчёты): новая карточка помнит заказ, из которого создана.
      await input.tx.query('UPDATE doweling_orders SET order_id = $2 WHERE doweling_order_id = $1', [
        dowelingOrderId,
        input.created.orderId,
      ]);
      await input.tx.query('INSERT INTO order_doweling_links (order_id, doweling_order_id) VALUES ($1, $2)', [
        input.created.orderId,
        dowelingOrderId,
      ]);
    } else {
      if (resolution.kind === 'adopt') {
        await attachXmlToCard(cardContext, {
          bazisProjectId: input.revision.bazisProjectId,
          projectId: input.revision.projectId,
          card: resolution.card,
          origin: 'adopt',
        });
      }
      // An order is not linked to a card without a design engineer: the card takes the one of the XML project first.
      await fillCardDesignEngineer(cardContext, {
        card: resolution.card,
        designEngineerId: input.revision.designEngineerId,
        origin: 'bazis_create_order',
        bazisProjectId: input.revision.bazisProjectId,
      });
      await linkOrderToCard(cardContext, {
        card: resolution.card,
        orderId: input.created.orderId,
        bazisProjectId: input.revision.bazisProjectId,
        revisionId: input.revision.revisionId,
      });
      dowelingOrderId = resolution.card.cardId;
      dowelingOrderName = resolution.card.name;
    }

    const mappedNodes = input.panels.filter((panel) =>
      input.created.detailIdsByClientKey.has(
        input.clientKeyByNodeId?.get(panel.bazisNodeId) ?? clientKeyForNode(panel.bazisNodeId),
      ),
    ).length;
    const response: CreateOrderFromRevisionResponseDto = {
      orderId: input.created.orderId,
      orderName: input.responseOrderName,
      detailsCreated: input.detailsCreated,
      mappedNodes,
      requestId: input.requestId,
    };
    const auditId = await auditService.record(input.tx, {
      event: 'bazis.order_created',
      entityType: 'order',
      entityId: String(input.created.orderId),
      actorUserId: input.command.currentUser.id,
      actorUsername: input.command.currentUser.username,
      actorRole: input.command.currentUser.role,
      requestId: input.requestId,
      source: SOURCE,
      relatedOrderId: input.created.orderId,
      relatedClientId: input.relatedClientId,
      before: {},
      after: { ...response },
      metadata: {
        panelsSelected: input.panels.length,
        detailsCreated: input.detailsCreated,
        revisionId: input.revision.revisionId,
        dowelingOrderId,
        dowelingOrderName,
        designEngineerId: input.revision.designEngineerId,
        ...(input.metadataSource ? { source: input.metadataSource } : {}),
      },
      relatedEntities: [
        { entityType: 'project', entityId: input.revision.projectId },
        { entityType: 'bazis_project', entityId: input.revision.bazisProjectId },
        { entityType: 'bazis_revision', entityId: input.revision.revisionId },
        { entityType: 'doweling_order', entityId: dowelingOrderId },
        { entityType: 'employee', entityId: input.revision.designEngineerId },
      ],
    });
    response.auditId = auditId;

    await input.tx.query(
      `
      INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload_json, idempotency_key)
      VALUES ($1, $2, $3, $4::jsonb, $5)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        'bazis.order_created',
        'order',
        String(input.created.orderId),
        JSON.stringify({
          eventType: 'bazis.order_created',
          orderId: input.created.orderId,
          bazisProjectId: input.revision.bazisProjectId,
          revisionId: input.revision.revisionId,
          actorUserId: input.command.currentUser.id,
          requestId: input.requestId,
        }),
        input.outboxIdempotencyKey ?? `bazis-order-created-${input.command.idempotencyKey}`,
      ],
    );

    await completeBazisIdempotency(input.tx, input.command.idempotencyKey, response);
    return response;
  }

  private async failCreateOrderIdempotency(
    command: Pick<CreateOrderFromRevisionCommand, 'currentUser' | 'idempotencyKey'>,
  ): Promise<void> {
    await this.failBazisIdempotency(command.currentUser, command.idempotencyKey);
  }

  private async failBazisIdempotency(currentUser: CurrentUser, idempotencyKey: string): Promise<void> {
    await this.database.transaction(async (tx) => {
      await setSessionUser(tx, currentUser.id);
      await markBazisIdempotencyFailed(tx, idempotencyKey);
    }).catch(() => undefined);
  }
}

async function setSessionUser(tx: TransactionClient, userId: string): Promise<void> {
  await tx.query('SELECT set_session_user($1)', [userId]);
}

function requestIdOrFallback(requestId: string | undefined, fallback: string): string {
  return requestId && requestId.length > 0 ? requestId : fallback;
}

/** Имя файла без `.xml`: «1690.xml» → «1690». */
function projectNameFromFileName(fileName: string): string {
  return fileName.replace(/\.xml$/i, '').trim() || fileName;
}

function firstRootProductOrderNo(nodes: ParsedBazisNode[]): string | null {
  for (const node of nodes) {
    if (node.parentIndex === null && node.productOrderNo) {
      return node.productOrderNo;
    }
  }
  return null;
}

function assertBazisProjectHasDesignEngineer(revision: {
  designEngineerId: number | null;
}): asserts revision is { designEngineerId: number } {
  if (revision.designEngineerId == null) {
    throw new ApiError(
      422,
      'VALIDATION_ERROR',
      'Укажите конструктора на странице XML-проекта перед созданием ERP-заказа',
      { field: 'designEngineerId' },
    );
  }
}

function numericUserId(currentUser: CurrentUser): number {
  const value = Number(currentUser.id);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ApiError(500, 'INVALID_CURRENT_USER', 'Current user id must be numeric');
  }
  return value;
}

function nullableNumber(value: number | string | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  return Number(value);
}

interface EstimateMaterialRow {
  bazis_node_id: number | string;
  node_name: string | null;
  object_type: string | null;
  source: string;
  node_code: string | null;
  material_id: string | null;
  code: string | null;
  name: string | null;
  unit: string | null;
  quantity: string | null;
  price: string | null;
  total: string | null;
}

interface EstimateOperationRow {
  bazis_node_id: number | string;
  node_name: string | null;
  name: string | null;
  code: string | null;
  unit: string | null;
  quantity: string | null;
  price: string | null;
  total: string | null;
}

function emptyToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Числа из XML-текста ('13800', '0.15', '1 234,5') → number | null */
function parseNumeric(value: string | null | undefined): number | null {
  if (value == null || value.trim() === '') {
    return null;
  }
  const parsed = Number(value.replace(/\s+/g, '').replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
}

// Фрезеровка находится, если есть сопоставление 'milling' (любое, включая «Пропустить»)
// или фрезеровка ERP с тем же названием (нормализация как normalizeBazisReferenceName).
async function findUnresolvedMillings(
  db: Pick<DatabaseClient, 'query'>,
  millings: ReadonlyArray<ParsedBazisMillingUsage>,
): Promise<ParsedBazisMillingUsage[]> {
  if (millings.length === 0) {
    return [];
  }
  const result = await db.query<{ name: string }>(
    `
    SELECT ${BAZIS_NAME_NORMALIZED_SQL('bazis_name')} AS name
    FROM bazis_material_mappings
    WHERE source_kind = 'milling' AND ${BAZIS_NAME_NORMALIZED_SQL('bazis_name')} = ANY($1::text[])
    UNION ALL
    SELECT ${BAZIS_NAME_NORMALIZED_SQL('milling_type_name')}
    FROM milling_types
    WHERE ${BAZIS_NAME_NORMALIZED_SQL('milling_type_name')} = ANY($1::text[])
    `,
    [millings.map((milling) => normalizeBazisReferenceName(milling.name))],
  );
  const found = new Set(result.rows.map((row) => row.name));
  return millings.filter((milling) => !found.has(normalizeBazisReferenceName(milling.name)));
}

function mapTreeNodeRow(row: TreeNodeRow): BazisTreeNodeDto {
  const rawUserProperties = row.user_properties == null && row.legacy_user_properties == null
    ? null
    : {
        ПользовательскиеСвойства: row.user_properties,
        Свойство: row.legacy_user_properties,
        // Пласти нужны, чтобы плёнка из свойств получила поставщика («Экспорт фасадов»).
        ОблицовкаПласти1: row.face_coating_1,
        ОблицовкаПласти2: row.face_coating_2,
      };
  return {
    bazisNodeId: Number(row.bazis_node_id),
    parentNodeId: nullableNumber(row.parent_node_id),
    seq: Number(row.seq),
    nodeKind: row.node_kind,
    objectType: row.object_type,
    name: row.name,
    detailCode: row.detail_code,
    position: row.position,
    designation: row.designation,
    productOrderNo: row.product_order_no,
    quantity: nullableNumber(row.quantity),
    cumulativeQuantity: nullableNumber(row.cumulative_quantity),
    lengthMm: nullableNumber(row.length_mm),
    widthMm: nullableNumber(row.width_mm),
    thicknessMm: nullableNumber(row.thickness_mm),
    mainMaterialName: row.main_material_name,
    edgeCount: Number(row.edge_count),
    hasDrilling: Boolean(row.has_drilling),
    millingName: panelCustomMillingName(rawUserProperties),
    filmName: panelCustomFilmName(rawUserProperties),
    paintName: panelCustomPaintName(rawUserProperties),
    notes: row.notes,
    childrenCount: Number(row.children_count),
    orders: (row.linked_orders ?? [])
      .map((entry) => ({
        orderId: Number(entry.orderId),
        orderName: entry.orderName ?? '',
        ...(entry.orderDeleted === true ? { orderDeleted: true } : {}),
      }))
      .sort((left, right) => left.orderId - right.orderId),
    orderIds: (row.linked_orders ?? [])
      .map((entry) => Number(entry.orderId))
      .sort((left, right) => left - right),
    bazisCutSets: (row.linked_bazis_cut_sets ?? [])
      .map((entry) => ({
        bazisCutSetId: Number(entry.bazisCutSetId),
        name: entry.name ?? '',
      }))
      .sort((left, right) => left.bazisCutSetId - right.bazisCutSetId),
  };
}

function mapProjectListRow(row: ProjectListRow): BazisProjectListItemDto {
  const linkedOrders = (row.linked_orders ?? []).map((entry) => ({
    orderId: Number(entry.orderId),
    orderName: entry.orderName ?? '',
    ...(entry.orderDeleted === true ? { orderDeleted: true } : {}),
  }));
  return {
    bazisProjectId: Number(row.bazis_project_id),
    projectId: Number(row.project_id),
    projectName: row.project_name,
    name: row.name,
    revisionsCount: Number(row.revisions_count),
    lastRevisionNo: nullableNumber(row.last_revision_no),
    lastImportedAt: row.last_imported_at,
    bazisOrderNo: row.bazis_order_no,
    designEngineerId: nullableNumber(row.design_engineer_id),
    designEngineerName: row.design_engineer_name,
    designEngineerXmlName: row.design_engineer_xml_name,
    designEngineerSource: row.design_engineer_source,
    linkedOrderIds: (row.linked_order_ids ?? []).map((value) => Number(value)),
    linkedOrders,
    card: row.doweling_order_id == null
      ? null
      : {
          dowelingOrderId: Number(row.doweling_order_id),
          name: row.card_name ?? '',
          orderIds: (row.card_order_ids ?? []).map((value) => Number(value)),
        },
  };
}

function mapMaterialMappingRow(row: MaterialMappingRow): MaterialMappingDto {
  return {
    bazisMaterialMappingId: Number(row.bazis_material_mapping_id),
    sourceKind: row.source_kind,
    bazisName: row.bazis_name,
    targetKind: row.target_kind,
    sheetMaterialTypeId: nullableNumber(row.sheet_material_type_id),
    filmId: nullableNumber(row.film_id),
    edgeTypeId: nullableNumber(row.edge_type_id),
    millingTypeId: nullableNumber(row.milling_type_id),
  };
}

function isForeignKeyViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23503';
}

function buildAddToOrderSaveDto(input: {
  order: OrderDto;
  revision: {
    bazisProjectName: string;
    revisionBazisOrderNo: string | null;
    rootProductCount: number;
  };
  command: AddToOrderCommand;
  panelsByNodeId: ReadonlyMap<
    number,
    {
      bazisNodeId: number;
      name: string | null;
      position: string | null;
      designation: string | null;
      cumulativeQuantity: number | null;
      lengthMm: number | null;
      widthMm: number | null;
      mainMaterialName: string | null;
      productName: string | null;
      productOrderNo: string | null;
      rawJson: Record<string, unknown> | null;
    }
  >;
  mappings: Map<string, MaterialLookupRow>;
  referenceLookup: BazisDraftReferenceLookup;
}): {
  dto: SaveOrderDto;
  replacedBefore: Array<{
    orderDetailId: number;
    detailName: string | null;
    height: number;
    width: number;
    quantity: number;
    sheetMaterialTypeId: number | null;
    filmId: number | null;
    basisProject: string | null;
    basisProduct: string | null;
    basisDesignation: string | null;
    basisData: string | null;
    doweling: boolean;
  }>;
} {
  const merged = orderDtoToSaveDto(input.order);
  const draftDetailsByNodeId = new Map(
    buildDraftDetails(
      uniqueNumbers([
        ...input.command.adds,
        ...input.command.replaces.map((pair) => pair.bazisNodeId),
      ]).map((nodeId) => requirePanel(input.panelsByNodeId, nodeId)),
      input.mappings,
      input.revision,
      input.referenceLookup,
    ).map((detail) => [detail.bazisNodeId, detail] as const),
  );

  const details = merged.details.map((detail) => ({ ...detail }));
  const detailsById = new Map(
    details
      .filter((detail): detail is SaveOrderDetailDto & { id: number } => typeof detail.id === 'number')
      .map((detail) => [detail.id, detail] as const),
  );
  const replacedBefore: Array<{
    orderDetailId: number;
    detailName: string | null;
    height: number;
    width: number;
    quantity: number;
    sheetMaterialTypeId: number | null;
    filmId: number | null;
    basisProject: string | null;
    basisProduct: string | null;
    basisDesignation: string | null;
    basisData: string | null;
    doweling: boolean;
  }> = [];

  for (const pair of input.command.replaces) {
    const target = detailsById.get(pair.orderDetailId);
    if (!target) {
      throw validationErrorForField('replaces', `Деталь заказа ${pair.orderDetailId} не найдена`);
    }
    const next = toSaveDetailFromDraftDetail(draftDetailsByNodeId.get(pair.bazisNodeId), pair.bazisNodeId);
    replacedBefore.push(snapshotReplacedDetail(target));
    target.detailName = next.detailName;
    // Variant B: replace переводит деталь на sheet-режим; висящий legacy
    // materialId валидатор заказа отвергает (material_id is not allowed) —
    // нормализуем явно, а не «наследуем как есть».
    target.materialId = null;
    target.height = next.height;
    target.width = next.width;
    target.quantity = next.quantity;
    target.sheetMaterialTypeId = next.sheetMaterialTypeId;
    target.filmId = next.filmId;
    target.basisProject = next.basisProject;
    target.basisProduct = next.basisProduct;
    target.basisDesignation = next.basisDesignation;
    target.basisData = next.basisData;
    target.doweling = next.doweling;
  }

  details.push(
    ...input.command.adds.map((bazisNodeId) =>
      toSaveDetailFromDraftDetail(draftDetailsByNodeId.get(bazisNodeId), bazisNodeId),
    ),
  );

  return {
    dto: {
      ...merged,
      details,
      deleted: {
        detailIds: [],
        paymentIds: [],
        workshopIds: [],
        requirementIds: [],
        dowelingLinkIds: [],
      },
    },
    replacedBefore,
  };
}

function buildOrderCreateDto(
  command: CreateOrderFromRevisionCommand,
  revision: {
    projectId: number;
    bazisProjectName: string;
    revisionBazisOrderNo: string | null;
    rootProductCount: number;
  },
  panels: ReadonlyArray<{
    bazisNodeId: number;
    name: string | null;
    position: string | null;
    designation: string | null;
    cumulativeQuantity: number | null;
    lengthMm: number | null;
    widthMm: number | null;
    mainMaterialName: string | null;
    productName: string | null;
    productOrderNo: string | null;
    rawJson: Record<string, unknown> | null;
  }>,
  mappings: Map<string, MaterialLookupRow>,
  referenceLookup: BazisDraftReferenceLookup,
): SaveOrderDto {
  const orderDate = new Date().toISOString().slice(0, 10);
  const details: SaveOrderDetailDto[] = buildDraftDetails(
    panels,
    mappings,
    revision,
    referenceLookup,
  ).map(
    ({ bazisNodeId: _bazisNodeId, ...detail }) => ({
      ...detail,
      materialId: null,
    }),
  );

  return {
    header: {
      projectId: revision.projectId,
      orderName: command.orderName,
      clientId: command.clientId,
      orderDate,
      orderStatusId: command.orderStatusId,
    },
    details,
    payments: [],
    workshops: [],
    requirements: [],
    dowelingLinks: [],
    deleted: {
      detailIds: [],
      paymentIds: [],
      workshopIds: [],
      requirementIds: [],
      dowelingLinkIds: [],
    },
  };
}

function sanitizeDraftOrder(
  order: SaveOrderDto,
  projectId: number,
  basisProductMapping: {
    rootProductCount: number;
    panelClientKeys: ReadonlySet<string>;
  },
): SaveOrderDto {
  return {
    ...order,
    header: {
      ...order.header,
      projectId,
    },
    details: order.details.map((detail) =>
      basisProductMapping.rootProductCount <= 1
        && typeof detail.clientKey === 'string'
        && basisProductMapping.panelClientKeys.has(detail.clientKey)
        ? { ...detail, basisProduct: null }
        : detail),
    idempotencyKey: undefined,
  };
}

function requirePanel<T>(panelsByNodeId: ReadonlyMap<number, T>, bazisNodeId: number): T {
  const panel = panelsByNodeId.get(bazisNodeId);
  if (!panel) {
    throw validationErrorForField('adds', 'Указанные узлы должны быть панелями из выбранной ревизии');
  }
  return panel;
}

function toSaveDetailFromDraftDetail(
  detail: ReturnType<typeof buildDraftDetails>[number] | undefined,
  bazisNodeId: number,
): SaveOrderDetailDto {
  if (!detail) {
    throw validationErrorForField('adds', `Не найдена панель ${bazisNodeId}`);
  }
  const { bazisNodeId: _bazisNodeId, ...rest } = detail;
  return {
    ...rest,
    materialId: null,
  };
}

function snapshotReplacedDetail(detail: SaveOrderDetailDto & { id?: number }): {
  orderDetailId: number;
  detailName: string | null;
  height: number;
  width: number;
  quantity: number;
  sheetMaterialTypeId: number | null;
  filmId: number | null;
  basisProject: string | null;
  basisProduct: string | null;
  basisDesignation: string | null;
  basisData: string | null;
  doweling: boolean;
} {
  return {
    orderDetailId: Number(detail.id),
    detailName: detail.detailName ?? null,
    height: detail.height,
    width: detail.width,
    quantity: detail.quantity,
    sheetMaterialTypeId: detail.sheetMaterialTypeId ?? null,
    filmId: detail.filmId ?? null,
    basisProject: detail.basisProject ?? null,
    basisProduct: detail.basisProduct ?? null,
    basisDesignation: detail.basisDesignation ?? null,
    basisData: detail.basisData ?? null,
    doweling: detail.doweling === true,
  };
}

function normalizeDraftOrderForHash(order: SaveOrderDto): SaveOrderDto {
  return {
    ...order,
    header: {
      ...order.header,
      projectId: undefined,
    },
    idempotencyKey: undefined,
  };
}

function assertUniqueDraftNodeMappings(
  nodes: ReadonlyArray<{ clientKey: string; bazisNodeId: number }>,
): void {
  const seenNodeIds = new Set<number>();
  const seenClientKeys = new Set<string>();

  for (const node of nodes) {
    if (seenNodeIds.has(node.bazisNodeId)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Повторяющиеся bazisNodeId в nodes недопустимы', {
        errors: [{ field: 'nodes', message: 'Повторяющиеся bazisNodeId в nodes недопустимы' }],
      });
    }
    if (seenClientKeys.has(node.clientKey)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Повторяющиеся clientKey в nodes недопустимы', {
        errors: [{ field: 'nodes', message: 'Повторяющиеся clientKey в nodes недопустимы' }],
      });
    }
    seenNodeIds.add(node.bazisNodeId);
    seenClientKeys.add(node.clientKey);
  }
}

function assertDraftNodeClientKeys(
  nodes: ReadonlyArray<{ clientKey: string }>,
  order: Pick<SaveOrderDto, 'details'>,
): void {
  const detailClientKeys = new Set(
    order.details
      .map((detail) => detail.clientKey)
      .filter((clientKey): clientKey is string => typeof clientKey === 'string' && clientKey.length > 0),
  );

  for (const node of nodes) {
    if (!detailClientKeys.has(node.clientKey)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Каждый clientKey из nodes должен присутствовать в order.details', {
        errors: [
          {
            field: 'nodes',
            message: 'Каждый clientKey из nodes должен присутствовать в order.details',
          },
        ],
      });
    }
  }
}

function assertValidAddToOrderShape(command: AddToOrderCommand): void {
  if (command.adds.length === 0 && command.replaces.length === 0) {
    throw validationErrorForField('adds', 'Нужно указать хотя бы одну панель в adds или replaces');
  }

  const seenNodeIds = new Set<number>();
  for (const bazisNodeId of command.adds) {
    if (seenNodeIds.has(bazisNodeId)) {
      throw validationErrorForField('adds', 'Повторяющиеся bazisNodeId в adds/replaces/skips недопустимы');
    }
    seenNodeIds.add(bazisNodeId);
  }
  for (const pair of command.replaces) {
    if (seenNodeIds.has(pair.bazisNodeId)) {
      throw validationErrorForField('replaces', 'Повторяющиеся bazisNodeId в adds/replaces/skips недопустимы');
    }
    seenNodeIds.add(pair.bazisNodeId);
  }
  for (const pair of command.skips) {
    if (seenNodeIds.has(pair.bazisNodeId)) {
      throw validationErrorForField('skips', 'Повторяющиеся bazisNodeId в adds/replaces/skips недопустимы');
    }
    seenNodeIds.add(pair.bazisNodeId);
  }

  const seenOrderDetailIds = new Set<number>();
  for (const pair of command.replaces) {
    if (seenOrderDetailIds.has(pair.orderDetailId)) {
      throw validationErrorForField('replaces', 'Повторяющиеся orderDetailId в replaces недопустимы');
    }
    seenOrderDetailIds.add(pair.orderDetailId);
  }
}

async function detectAddToOrderConflicts(input: {
  db: Pick<TransactionClient, 'query'>;
  bazisProjectId: number;
  orderId: number;
  adds: readonly number[];
  replaces: ReadonlyArray<{ bazisNodeId: number; orderDetailId: number }>;
  skips: ReadonlyArray<{ bazisNodeId: number; orderDetailId: number }>;
}): Promise<Record<string, unknown> | null> {
  const selectedNodeIds = uniqueNumbers([
    ...input.adds,
    ...input.replaces.map((pair) => pair.bazisNodeId),
    ...input.skips.map((pair) => pair.bazisNodeId),
  ]);
  const freshPairs = await computeTargetOrderDuplicates(input.db, {
    bazisProjectId: input.bazisProjectId,
    orderId: input.orderId,
    nodeIds: selectedNodeIds,
  });
  const protectedImportedResult = await input.db.query<{
    node_id: string | number;
    order_detail_id: string | number | null;
  }>(
    `
    SELECT node_id, order_detail_id
    FROM bazis_node_order_detail_map
    WHERE order_id = $1
      AND mapping_kind = 'imported'
      AND (
        node_id = ANY($2::bigint[])
        OR order_detail_id = ANY($3::bigint[])
      )
    ORDER BY node_id, order_detail_id NULLS LAST
    FOR KEY SHARE
    `,
    [input.orderId, selectedNodeIds, input.replaces.map((pair) => pair.orderDetailId)],
  );
  const protectedImportedMappings = protectedImportedResult.rows.map((row) => ({
    bazisNodeId: Number(row.node_id),
    orderDetailId: row.order_detail_id === null ? null : Number(row.order_detail_id),
  }));
  const actualPairKeys = new Set(freshPairs.map(pairKey));
  const expectedPairs = [...input.replaces, ...input.skips];
  const expectedPairKeys = new Set(expectedPairs.map(pairKey));
  const skipPairKeys = new Set(input.skips.map(pairKey));
  const addNodeIdsWithDuplicates = uniqueNumbers(
    freshPairs.filter((pair) => input.adds.includes(pair.bazisNodeId)).map((pair) => pair.bazisNodeId),
  );
  const missingPairs = expectedPairs.filter((pair) => !actualPairKeys.has(pairKey(pair)));
  const unexpectedPairs = freshPairs.filter(
    (pair) => !expectedPairKeys.has(pairKey(pair)) && !input.adds.includes(pair.bazisNodeId),
  );

  const nodeCounts = new Map<number, number>();
  const detailCounts = new Map<number, number>();
  for (const pair of freshPairs) {
    nodeCounts.set(pair.bazisNodeId, (nodeCounts.get(pair.bazisNodeId) ?? 0) + 1);
    detailCounts.set(pair.orderDetailId, (detailCounts.get(pair.orderDetailId) ?? 0) + 1);
  }
  const ambiguousPairs = freshPairs.filter((pair) => {
    const ambiguous = (nodeCounts.get(pair.bazisNodeId) ?? 0) > 1 || (detailCounts.get(pair.orderDetailId) ?? 0) > 1;
    return ambiguous && !skipPairKeys.has(pairKey(pair));
  });

  if (
    missingPairs.length === 0 &&
    unexpectedPairs.length === 0 &&
    addNodeIdsWithDuplicates.length === 0 &&
    ambiguousPairs.length === 0 &&
    protectedImportedMappings.length === 0
  ) {
    return null;
  }

  return {
    missingPairs,
    unexpectedPairs,
    addNodeIdsWithDuplicates,
    ambiguousPairs,
    protectedImportedMappings,
    freshPairs,
  };
}

async function upsertBazisNodeOrderDetailMap(
  tx: TransactionClient,
  input: { bazisNodeId: number; orderDetailId: number; orderId: number },
): Promise<void> {
  const result = await tx.query(
    `
    INSERT INTO bazis_node_order_detail_map (node_id, order_detail_id, order_id, mapping_kind)
    VALUES ($1, $2, $3, 'created')
    ON CONFLICT (node_id, order_id)
    DO UPDATE
    SET order_detail_id = EXCLUDED.order_detail_id,
        mapping_kind = 'created'
    WHERE bazis_node_order_detail_map.mapping_kind <> 'imported'
    RETURNING node_id
    `,
    [input.bazisNodeId, input.orderDetailId, input.orderId],
  );
  if (result.rows.length === 0) {
    throw new BazisAddToOrderConflictError({
      protectedImportedMappings: [
        { bazisNodeId: input.bazisNodeId, orderDetailId: input.orderDetailId },
      ],
    });
  }
}

function validationErrorForField(field: string, message: string): ApiError {
  return new ApiError(422, 'VALIDATION_ERROR', message, {
    errors: [{ field, message }],
  });
}

function uniqueNumbers(values: readonly number[]): number[] {
  return [...new Set(values)];
}

function pairKey(pair: { bazisNodeId: number; orderDetailId: number }): string {
  return `${pair.bazisNodeId}:${pair.orderDetailId}`;
}

async function reconcileBazisIdempotency<TResponse>(
  tx: TransactionClient,
  input: {
    currentUser: CurrentUser;
    idempotencyKey: string;
    commandName: string;
    requestHash: string;
    entityType: string;
  },
): Promise<{ completedResponse?: TResponse }> {
  const inserted = await tx.query<BazisCommandIdempotencyRow<TResponse>>(
    `
    INSERT INTO command_idempotency_keys (
      idempotency_key, command_name, actor_user_id, entity_type, entity_id, request_hash, status
    )
    VALUES ($1, $2, $3, $4, $5, $6, 'processing')
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING idempotency_key, request_hash, response_json, status, created_at
    `,
    [
      input.idempotencyKey,
      input.commandName,
      numericUserId(input.currentUser),
      input.entityType,
      'pending',
      input.requestHash,
    ],
  );

  if (inserted.rows[0]) {
    return {};
  }

  const existing = await tx.query<BazisCommandIdempotencyRow<TResponse>>(
    `
    SELECT idempotency_key, request_hash, response_json, status, created_at
    FROM command_idempotency_keys
    WHERE idempotency_key = $1
    FOR UPDATE
    `,
    [input.idempotencyKey],
  );
  const row = existing.rows[0];
  if (!row) {
    throw new BazisIdempotencyInProgressError();
  }
  if (row.request_hash !== input.requestHash) {
    throw new BazisIdempotencyKeyReusedError();
  }
  if (row.status === 'completed' && row.response_json) {
    return { completedResponse: parseStoredResponse<TResponse>(row.response_json) };
  }
  if (row.status === 'failed') {
    throw new BazisIdempotencyFailedError();
  }
  if (row.status === 'processing') {
    const ageMs = Date.now() - Date.parse(row.created_at);
    if (Number.isFinite(ageMs) && ageMs >= STALE_PROCESSING_MS) {
      await markBazisIdempotencyFailed(tx, input.idempotencyKey);
      throw new ApiError(
        409,
        'BAZIS_IDEMPOTENCY_FAILED',
        'Предыдущее выполнение зависло, повторите с новым ключом',
      );
    }
    throw new BazisIdempotencyInProgressError();
  }

  throw new BazisIdempotencyInProgressError();
}

function hashCreateOrderFromRevisionRequestShape(command: CreateOrderFromRevisionCommand): string {
  return hashRequest({
    revisionId: command.revisionId,
    clientId: command.clientId,
    orderName: command.orderName,
    orderStatusId: command.orderStatusId,
    selectedNodeIds: [...command.selectedNodeIds].sort((left, right) => left - right),
    actorUserId: numericUserId(command.currentUser),
    commandName: CREATE_ORDER_FROM_REVISION_COMMAND_NAME,
  });
}

function hashCreateOrderFromDraftRequestShape(input: {
  order: SaveOrderDto;
  nodes: ReadonlyArray<{ clientKey: string; bazisNodeId: number }>;
  actorUserId: number;
}): string {
  return hashRequest({
    order: input.order,
    nodes: [...input.nodes].sort(
      (left, right) => left.bazisNodeId - right.bazisNodeId || left.clientKey.localeCompare(right.clientKey),
    ),
    actorUserId: input.actorUserId,
    commandName: CREATE_ORDER_FROM_DRAFT_COMMAND_NAME,
  });
}

function hashAddToOrderRequestShape(command: AddToOrderCommand): string {
  return hashRequest({
    orderId: command.orderId,
    adds: [...command.adds].sort((left, right) => left - right),
    replaces: [...command.replaces].sort(
      (left, right) => left.bazisNodeId - right.bazisNodeId || left.orderDetailId - right.orderDetailId,
    ),
    skips: [...command.skips].sort(
      (left, right) => left.bazisNodeId - right.bazisNodeId || left.orderDetailId - right.orderDetailId,
    ),
    actorUserId: numericUserId(command.currentUser),
    commandName: ADD_TO_ORDER_COMMAND_NAME,
  });
}

async function completeBazisIdempotency<TResponse>(
  tx: TransactionClient,
  idempotencyKey: string,
  response: TResponse,
): Promise<void> {
  await tx.query(
    `
    UPDATE command_idempotency_keys
    SET status = 'completed',
        response_json = $2::jsonb,
        completed_at = now()
    WHERE idempotency_key = $1
    `,
    [idempotencyKey, JSON.stringify(response)],
  );
}

async function markBazisIdempotencyFailed(
  tx: TransactionClient,
  idempotencyKey: string,
): Promise<void> {
  // Только из 'processing': заказ мог закоммититься вместе с complete (status='completed'),
  // а упасть уже post-commit (deadline sync). Перетирание completed→failed заставило бы
  // клиента взять новый ключ и создать дубль заказа; replay по completed — контракт R3.
  await tx.query(
    `
    UPDATE command_idempotency_keys
    SET status = 'failed'
    WHERE idempotency_key = $1
      AND status = 'processing'
    `,
    [idempotencyKey],
  );
}

function hashRequest(value: Record<string, unknown>): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }

  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(object[key])}`)
    .join(',')}}`;
}

function parseStoredResponse<TResponse>(responseJson: TResponse | string): TResponse {
  return typeof responseJson === 'string' ? (JSON.parse(responseJson) as TResponse) : responseJson;
}
