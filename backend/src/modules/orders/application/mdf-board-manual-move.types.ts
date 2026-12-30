import type { CurrentUser } from '../../../permissions/current-user';
import type {
  MdfBoardManualCardKind,
  MdfBoardManualMoveDeleteResponseDto,
  MdfBoardManualMovesResponseDto,
  MdfBoardManualMoveUpsertResponseDto,
  MdfBoardManualSourceKind,
  MdfBoardManualTargetColumn,
} from '../dto/mdf-board-manual-move.dto';

export interface ListMdfBoardManualMovesCommand {
  currentUser: CurrentUser;
  requestId?: string;
}

export interface UpsertMdfBoardManualMoveCommand {
  sourceToken?: string;
  idempotencyKey?: string;
  currentUser: CurrentUser;
  cardKind: MdfBoardManualSourceKind;
  cardId: string;
  targetColumn: MdfBoardManualTargetColumn;
  requestId?: string;
}

export interface DeleteMdfBoardManualMoveCommand {
  sourceToken?: string;
  idempotencyKey?: string;
  currentUser: CurrentUser;
  cardKind: MdfBoardManualCardKind;
  cardId: string;
  requestId?: string;
}

export interface MdfBoardManualMoveRepositoryPort {
  list(command: ListMdfBoardManualMovesCommand): Promise<MdfBoardManualMovesResponseDto>;
  upsert(command: UpsertMdfBoardManualMoveCommand): Promise<MdfBoardManualMoveUpsertResponseDto>;
  delete(command: DeleteMdfBoardManualMoveCommand): Promise<MdfBoardManualMoveDeleteResponseDto>;
}
