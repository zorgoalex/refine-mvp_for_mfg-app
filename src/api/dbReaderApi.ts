import { apiRoutes } from './apiRoutes';
import { httpClient } from './httpClient';

export interface DbReaderAgent {
  agentId: string;
  name: string;
  note: string | null;
  createdAt: string;
  createdBy: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: 'manual' | 'restore' | 'system' | null;
  /** Its key opens the API now (not revoked, current key generation). */
  active: boolean;
}

export interface DbReaderIssueResult {
  agent: DbReaderAgent;
  /** Only on the first, real issue; a repeat of the same command answers null. */
  key: string | null;
}

export const newDbReaderActionKey = (): string => `db-reader-${crypto.randomUUID()}`;

export const dbReaderApi = {
  agents: () => httpClient.get<{ agents: DbReaderAgent[]; apiEnabled: boolean }>(apiRoutes.dbReader.agents),
  issue: (input: { name: string; note: string | null }, idempotencyKey: string) =>
    httpClient.post<DbReaderIssueResult>(apiRoutes.dbReader.agents, input, { headers: { 'Idempotency-Key': idempotencyKey } }),
  revoke: (agentId: string) => httpClient.post<DbReaderAgent>(apiRoutes.dbReader.agentRevoke(agentId), {}),
};
