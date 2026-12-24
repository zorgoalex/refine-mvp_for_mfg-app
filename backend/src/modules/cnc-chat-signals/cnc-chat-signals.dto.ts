import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import {
  MAX_SAWN_REACTIONS, normalizeSawnReactions, type ApplyState, type BlockedReason, type MessageRole,
} from './cnc-chat-signals.domain';

const digits = z.string().regex(/^[0-9]{1,20}$/);
const iso = z.string().datetime({ offset: true });
const messageId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Descriptive only: filtered to the claim's set by the backend, never a reason to reject the report. */
const reportedReactions = z.array(z.string().max(64)).max(MAX_SAWN_REACTIONS).optional();

const reactorSchema = z.object({
  peerType: z.enum(['user', 'channel', 'chat']),
  peerId: digits,
  displayName: z.string().max(200).nullable(),
  username: z.string().max(64).nullable(),
  reactedAt: iso.nullable(),
  reactions: reportedReactions,
}).strict();

const reportMessageSchema = z.object({
  messageId,
  present: z.boolean(),
  thumbsCount: z.number().int().min(0).max(1_000_000),
  /** Reactions of the set standing on the message; absent = unknown. */
  reactions: reportedReactions,
  canSeeList: z.boolean().nullable(),
  authors: z.object({
    state: z.enum(['complete', 'partial', 'unavailable']),
    reactors: z.array(reactorSchema).max(500),
  }).strict().nullable(),
  readError: z.string().regex(/^[A-Z0-9_]{1,64}$/).nullable(),
}).strict();

const reportSchema = z.object({
  claimId: z.string().uuid(),
  claimToken: z.string().min(16).max(128),
  observedAt: iso,
  messages: z.array(reportMessageSchema).min(1).max(100),
}).strict().superRefine((value, ctx) => {
  const ids = new Set<number>();
  for (const message of value.messages) {
    if (ids.has(message.messageId)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate messageId' });
    ids.add(message.messageId);
  }
});

export type SawnSignalReportDto = z.infer<typeof reportSchema>;

export interface SawnSignalClaimResponse {
  capability: string;
  claim: null | {
    claimId: string;
    claimToken: string;
    expiresAt: string;
    messages: Array<{ messageId: number; lastThumbsCount: number; authorsDue: boolean }>;
    /** Canonical reactions that mean «Распилено» (any of them); absent from an older backend → 👍. */
    reactions: string[];
    reactionsRevision: number;
    /** The report accepts `reactions` of the message and of each author; an older backend does not send this. */
    reactionDetails: true;
  };
}

const claimRequestSchema = z.object({ reactionSetAware: z.boolean().optional() }).passthrough();
export type SawnSignalClaimRequestDto = { reactionSetAware: boolean };

const listQuerySchema = z.object({
  from: iso.optional(),
  to: iso.optional(),
  /** Internal cutting number; kept for an older frontend. */
  cuttingSequenceNo: z.coerce.number().int().positive().optional(),
  /** Number shown in the chat («Раскрой №…»); not unique: a job can be sent as several cuttings. */
  cutJobDisplayNumber: z.string().trim().min(1).max(64).optional(),
  applyState: z.enum(['pending', 'held_disabled', 'held_baseline', 'held_history', 'held_return_barrier', 'held_engine',
    'retry_wait', 'failed_final', 'applied', 'already_completed', 'closed']).optional(),
  openOnly: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
}).strict();

export type SawnSignalListQuery = z.infer<typeof listQuerySchema>;

export interface SawnSignalSettingsDto {
  applyToPacket: boolean;
  activatedAt: string | null;
  /** Reactions that mean «Распилено» (any of them), canonical form. */
  reactions: string[];
  reactionsRevision: number;
}

export interface SawnSignalListItem {
  signalId: number;
  chatId: string;
  messageId: number;
  messageRole: MessageRole;
  packetId: string | null;
  cuttingSequenceNo: number | null;
  cutJobDisplayNumber: string | null;
  /** What tells apart two files of one cutting: the program name and when the message was sent to the chat. */
  programName: string | null;
  sentAt: string | null;
  reactor: { peerType: 'user' | 'channel' | 'chat'; peerId: string; displayName: string | null; username: string | null } | null;
  reactedAt: string | null;
  firstObservedAt: string;
  clearedObservedAt: string | null;
  messageMissingObservedAt: string | null;
  origin: 'live' | 'baseline';
  /** Reactions the person left (👍, 💯…); null = unknown. */
  reactions: string[] | null;
  packetSignal: { packetSignalId: number; applyState: ApplyState; freshness: 'fresh' | 'late'; appliedAt: string | null;
    closedObservedAt: string | null } | null;
}

export interface SawnSignalListResponse {
  items: SawnSignalListItem[];
  total: number;
  page: number;
  pageSize: number;
  settings: SawnSignalSettingsDto;
}

const idempotencyKey = z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/);

const settingsSchema = z.object({
  applyToPacket: z.boolean().optional(),
  reactions: z.array(z.string().min(1).max(64)).min(1).max(MAX_SAWN_REACTIONS).optional(),
  expectedReactionsRevision: z.number().int().min(0).max(1_000_000_000).optional(),
  idempotencyKey,
}).strict().superRefine((value, ctx) => {
  if (value.applyToPacket === undefined && value.reactions === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'applyToPacket or reactions is required' });
  }
  if ((value.reactions === undefined) !== (value.expectedReactionsRevision === undefined)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'reactions and expectedReactionsRevision go together' });
  }
  if (value.reactions) {
    try { normalizeSawnReactions(value.reactions); } catch (error) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['reactions'], message: (error as Error).message });
    }
  }
});
const previewSchema = z.object({ packetSignalIds: z.array(z.number().int().positive()).min(1).max(200).optional() }).strict();
const confirmSchema = z.object({
  items: z.array(z.object({ packetSignalId: z.number().int().positive(), effectDigest: z.string().regex(/^[0-9a-f]{64}$/) })
    .strict()).min(1).max(200),
  idempotencyKey,
}).strict().superRefine((value, ctx) => {
  const ids = new Set<number>();
  for (const item of value.items) {
    if (ids.has(item.packetSignalId)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate packetSignalId' });
    ids.add(item.packetSignalId);
  }
});

export type SawnSignalSettingsUpdateDto = z.infer<typeof settingsSchema>;
export type SawnSignalPreviewRequestDto = z.infer<typeof previewSchema>;
export type SawnSignalApplyConfirmDto = z.infer<typeof confirmSchema>;

export interface SawnSignalEffect {
  details: Array<{ detailId: number; orderId: number; orderName: string; detailNumber: number | null;
    statusBefore: string | null; statusAfter: string | null }>;
  orders: Array<{ orderId: number; orderName: string; orderStatusBefore: string | null; orderStatusAfter: string | null;
    productionStatusBefore: string | null; productionStatusAfter: string | null }>;
  events: string[];
}

export interface SawnSignalPreviewItem {
  packetSignalId: number;
  packetId: string;
  cuttingSequenceNo: number | null;
  cutJobDisplayNumber: string | null;
  applyState: ApplyState;
  eligible: boolean;
  blockedReason: BlockedReason | null;
  effect: SawnSignalEffect;
  effectDigest: string;
}

export interface SawnSignalConfirmResult {
  packetSignalId: number;
  result: 'applied' | 'stale_conflict' | 'blocked' | 'retry_later';
  reason?: BlockedReason;
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Некорректный запрос', {
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    });
  }
  return parsed.data;
}

export const parseSawnSignalReport = (value: unknown) => parse(reportSchema, value);
export const parseSawnSignalListQuery = (value: unknown) => parse(listQuerySchema, value);
export const parseSawnSignalSettingsUpdate = (value: unknown) => parse(settingsSchema, value);
/** The claim body is optional (the older worker sends `{}`); unknown keys are tolerated for forward compatibility. */
export const parseSawnSignalClaimRequest = (value: unknown): SawnSignalClaimRequestDto => {
  const parsed = claimRequestSchema.safeParse(value ?? {});
  return { reactionSetAware: parsed.success && parsed.data.reactionSetAware === true };
};
export const parseSawnSignalPreview = (value: unknown) => parse(previewSchema, value);
export const parseSawnSignalConfirm = (value: unknown) => parse(confirmSchema, value);
