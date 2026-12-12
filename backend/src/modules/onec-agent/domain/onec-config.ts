import { z } from 'zod';
import { canonicalizeValue, foldKey, type CanonicalResult } from '../canonical-json/canonical-json';
import { managedCodesIn } from './onec-managed-entities';

/** Agent operating modes (spec §6). */
export const ONEC_AGENT_MODES = ['Normal', 'PauseEtl', 'PauseCommands', 'Drain', 'Maintenance', 'Disabled'] as const;
export type OnecAgentMode = (typeof ONEC_AGENT_MODES)[number];

/** Business command types the agent may execute; admin commands are separate. */
export const ONEC_BUSINESS_COMMAND_TYPES = [
  'integration_probe',
  'create_customer_order',
  'update_customer_order',
  'post_customer_order',
  'cancel_customer_order',
  'create_material_movement',
  'create_material_receipt',
  'create_material_writeoff',
  'create_payment_document',
  // ERP → 1C business commands, phase 1 (contract rc3, to-erp/0235): accepted by the queue (migration 314), not enqueued
  // by any ERP path yet — each is switched on separately after its stage proof.
  'counterparty.ensure',
  'nomenclature.create',
  'customer_order.create',
  'customer_order.set_state',
  'customer_payment.create',
] as const;

/** Configuration size limit (spec §9: configuration ≤ 1 MiB). */
export const ONEC_CONFIG_MAX_BYTES = 1024 * 1024;

const identifier = z.string().trim().min(1).max(200);
const odataName = z.string().min(1).max(200).regex(/^[^\s/?#]+$/u, 'must be a single OData name');
/**
 * Entity set, or strictly one of the register function forms the agent reads (same check as agent ≥ 1.1.3):
 * `<set>/Balance(Dimensions='<a>,<b>,…')` (balances, agent to-erp/0029),
 * `<set>/Balance(Period=datetime'YYYY-MM-DDTHH:MM:SS',Dimensions='<a>,…')` (balances as of a moment, local time of
 * the 1C base, `Period` strictly before `Dimensions`; agent ≥ 1.3.11, to-erp/0172) or
 * `<set>/BalanceAndTurnovers(StartPeriod=datetime'YYYY-MM-DDTHH:MM:SS'[,EndPeriod=datetime'…'],Dimensions='<a>,…')`
 * (balances and turnovers over the window, agent to-erp/0091/0093).
 */
const ODATA_NAME = "[^\\s/?#()',]+";
const ODATA_DIMENSIONS = `Dimensions='${ODATA_NAME}(,${ODATA_NAME})*'`;
const ODATA_DATETIME = "datetime'\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}'";
export const ODATA_PATH_PATTERN = new RegExp(
  `^${ODATA_NAME}(\\/Balance\\((Period=${ODATA_DATETIME},)?${ODATA_DIMENSIONS}\\)` +
    `|\\/BalanceAndTurnovers\\(StartPeriod=${ODATA_DATETIME}(,EndPeriod=${ODATA_DATETIME})?,${ODATA_DIMENSIONS}\\))?$`,
  'u',
);
const odataPath = z.string().min(1).max(400).regex(ODATA_PATH_PATTERN, "must be an entity set, <set>/Balance([Period=datetime'…',]Dimensions='…') or <set>/BalanceAndTurnovers(StartPeriod=datetime'…',Dimensions='…')");

export const onecEtlEntitySchema = z
  .object({
    entityCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, 'lowercase code: a-z, 0-9, _'),
    oDataPath: odataPath,
    keyField: odataName.optional(),
    keyFields: z.array(odataName).min(1).max(8).optional(),
    updatedAtField: odataName.nullable().optional(),
    updatedAtEdmType: z.enum(['Edm.DateTimeOffset', 'Edm.DateTime']).nullable().optional(),
    deletedField: odataName.nullable().optional(),
    select: z.array(odataName).min(1).max(200),
    syncMode: z.string().regex(/^[a-z][a-z_]{0,31}$/),
    pageSize: z.number().int().min(1).max(10000),
    overlapMinutes: z.number().int().min(0).max(10080),
    schemaVersion: z.number().int().min(1).max(1000).optional(),
    oDataVersion: z.union([z.literal(3), z.literal(4)]).optional(),
    enabled: z.boolean().optional(),
    /** Agent deletes the batch file right after the ACK (sensitive data, agent to-erp/0032). */
    deleteBatchAfterAck: z.boolean().optional(),
    /**
     * Windowed hourly incremental (agent ≥ 1.3.0, to-erp/0101/0102): a scheduled incremental reads only rows with
     * `windowField ≥ start of day (UTC) − incrementalWindowDays` and completes with `readScope: delta` (upsert only); full runs
     * ignore the window. Both or neither; only for sets without `updatedAtField`. Not part of the entity domain (no new
     * baseline). Needs the nightly full sync (BACKEND_ONEC_NIGHTLY_FULL_SYNC_HOUR_UTC) to detect rows removed in 1C.
     */
    windowField: odataName.optional(),
    incrementalWindowDays: z.number().int().min(1).max(3650).optional(),
    /**
     * Static OData $filter over the set (agent to-erp/0040): combined with date bounds by `and`, also used by
     * $count and the key pass. Part of the entity domain: changing it means a new baseline on the agent.
     */
    filter: z
      .string()
      .min(1)
      .max(512)
      .regex(/^[^\u0000-\u001f\u007f]+$/u, 'no control characters')
      .refine((value) => value.trim().length > 0, 'must not be blank')
      .optional(),
  })
  .strict()
  .superRefine((entity, ctx) => {
    if (!entity.keyField && !entity.keyFields) {
      ctx.addIssue({ code: 'custom', message: 'keyField or keyFields is required', path: ['keyField'] });
    }
    if ((entity.windowField === undefined) !== (entity.incrementalWindowDays === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'windowField and incrementalWindowDays go together', path: ['windowField'] });
    }
    if (entity.windowField !== undefined && entity.updatedAtField) {
      ctx.addIssue({ code: 'custom', message: 'windowField is only for sets without updatedAtField', path: ['windowField'] });
    }
    const selected = new Set(entity.select);
    if (selected.size !== entity.select.length) {
      ctx.addIssue({ code: 'custom', message: 'select contains duplicates', path: ['select'] });
    }
    for (const key of entity.keyFields ?? (entity.keyField ? [entity.keyField] : [])) {
      if (!selected.has(key)) ctx.addIssue({ code: 'custom', message: `key field ${key} must be selected`, path: ['select'] });
    }
  });

export const onecAgentConfigurationSchema = z
  .object({
    mode: z.enum(ONEC_AGENT_MODES),
    commandTypes: z.array(identifier).max(64),
    etlIntervalMinutes: z.number().int().min(1).max(10080),
    etlEntities: z.array(onecEtlEntitySchema).max(64),
  })
  .strict()
  .superRefine((config, ctx) => {
    if (new Set(config.commandTypes).size !== config.commandTypes.length) {
      ctx.addIssue({ code: 'custom', message: 'commandTypes must be unique', path: ['commandTypes'] });
    }
    for (const [index, type] of config.commandTypes.entries()) {
      if (!(ONEC_BUSINESS_COMMAND_TYPES as readonly string[]).includes(type)) {
        ctx.addIssue({ code: 'custom', message: `unknown command type ${type}`, path: ['commandTypes', index] });
      }
    }
    const codes = config.etlEntities.map((entity) => entity.entityCode);
    if (new Set(codes).size !== codes.length) {
      ctx.addIssue({ code: 'custom', message: 'entityCode must be unique', path: ['etlEntities'] });
    }
  });

export type OnecAgentConfiguration = z.infer<typeof onecAgentConfigurationSchema>;

export const DEFAULT_ONEC_AGENT_CONFIGURATION: OnecAgentConfiguration = {
  mode: 'Normal',
  commandTypes: [],
  etlIntervalMinutes: 60,
  etlEntities: [],
};

export interface OnecConfigIssue {
  path: string;
  message: string;
}

export type OnecConfigValidation =
  | { ok: true; configuration: OnecAgentConfiguration; canonical: CanonicalResult }
  | { ok: false; issues: OnecConfigIssue[] };

/**
 * Validates an operator-supplied configuration with the agent's own rules and
 * returns its canonical bytes/hash (configHash = same algorithm as payloadHash).
 */
export function validateOnecConfiguration(input: unknown): OnecConfigValidation {
  const caseIssues = findCaseInsensitiveDuplicates(input);
  if (caseIssues.length > 0) return { ok: false, issues: caseIssues };
  const parsed = onecAgentConfigurationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    };
  }
  // Managed entities come from the ERP state at publication; an operator's document must not carry them.
  const managed = managedCodesIn(parsed.data);
  if (managed.length > 0) {
    return {
      ok: false,
      issues: managed.map((code) => ({
        path: `etlEntities.${parsed.data.etlEntities.findIndex((entity) => entity.entityCode === code)}.entityCode`,
        message: `${code} is a service entity managed by ERP and cannot be edited`,
      })),
    };
  }
  const canonical = canonicalizeValue(parsed.data);
  if (canonical.bytes > ONEC_CONFIG_MAX_BYTES) {
    return { ok: false, issues: [{ path: '', message: `configuration exceeds ${ONEC_CONFIG_MAX_BYTES} bytes` }] };
  }
  return { ok: true, configuration: parsed.data, canonical };
}

/** The agent rejects configurations whose property names differ only by case (spec §2.4). */
function findCaseInsensitiveDuplicates(value: unknown, path: string[] = []): OnecConfigIssue[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => findCaseInsensitiveDuplicates(item, [...path, String(index)]));
  if (value === null || typeof value !== 'object') return [];
  const issues: OnecConfigIssue[] = [];
  const seen = new Map<string, string>();
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const folded = foldKey(key);
    const previous = seen.get(folded);
    if (previous !== undefined) issues.push({ path: [...path, key].join('.'), message: `property differs from ${previous} only by case` });
    seen.set(folded, key);
    issues.push(...findCaseInsensitiveDuplicates(item, [...path, key]));
  }
  return issues;
}

/** Modes in which session/start reports maintenanceMode=true. */
export function isMaintenanceMode(mode: OnecAgentMode): boolean {
  return mode === 'Maintenance' || mode === 'Disabled';
}
