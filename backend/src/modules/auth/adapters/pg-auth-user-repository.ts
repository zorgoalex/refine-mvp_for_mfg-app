import type { QueryResultRow } from 'pg';
import { DatabaseService } from '../../../database/database.service';
import type { AuthUserRecord, AuthUserRepositoryPort, LoginPolicy } from '../auth.types';

interface AuthUserRow extends QueryResultRow {
  user_id: string | number;
  username: string;
  role_id: string | number;
  password_hash: string;
  is_active: boolean;
  login_policy?: string;
  employee_id: string | number | null;
  full_name: string | null;
}

export interface PgAuthUserRepositoryOptions {
  /**
   * users.login_policy exists only after migration 052. The column is selected
   * only when the WorkOS flag is enabled (same operational window as the
   * migration), so the backend stays deployable against a pre-052 database.
   */
  includeLoginPolicy?: boolean;
}

export class PgAuthUserRepository implements AuthUserRepositoryPort {
  constructor(
    private readonly database: DatabaseService,
    private readonly options: PgAuthUserRepositoryOptions = {},
  ) {}

  async findByUsername(username: string): Promise<AuthUserRecord | null> {
    const loginPolicySelect = this.options.includeLoginPolicy ? ', u.login_policy' : '';
    const result = await this.database.query<AuthUserRow>(
      `
      SELECT u.user_id, u.username, u.role_id, u.password_hash, u.is_active${loginPolicySelect},
             u.employee_id, ${AUTH_USER_FULL_NAME_SQL} AS full_name
      FROM users u
      LEFT JOIN employees e ON e.employee_id = u.employee_id
      WHERE (u.username = $1 OR u.email = $1)
        AND u.is_service_account = false
      LIMIT 1
      `,
      [username],
    );
    const row = result.rows[0];

    if (!row) {
      return null;
    }

    return {
      id: String(row.user_id),
      username: row.username,
      roleId: Number(row.role_id),
      passwordHash: row.password_hash,
      isActive: row.is_active,
      loginPolicy: toLoginPolicy(row.login_policy),
      ...authUserIdentityFromRow(row),
    };
  }
}

/** users.full_name, else the linked employee's (blank counts as empty); `u` = users, `e` = employees. */
export const AUTH_USER_FULL_NAME_SQL = "COALESCE(NULLIF(btrim(u.full_name), ''), NULLIF(btrim(e.full_name), ''))";

export function authUserIdentityFromRow(row: { employee_id?: string | number | null; full_name?: string | null }): {
  employeeId: number | null;
  fullName: string | null;
} {
  const employeeId = row.employee_id === null || row.employee_id === undefined ? null : Number(row.employee_id);
  return {
    employeeId: employeeId !== null && Number.isSafeInteger(employeeId) ? employeeId : null,
    fullName: row.full_name ?? null,
  };
}

function toLoginPolicy(value: string | undefined): LoginPolicy {
  return value === 'local' || value === 'external' ? value : 'both';
}
