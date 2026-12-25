import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import { readCookie, REFRESH_COOKIE_NAME } from './refresh-cookie';
import { TokenService } from './token.service';

/** Single backend process. A refresh rotates a token within a session
 * and must never signal a new login. */
@Injectable()
export class BrowserLogins {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
  ) {}

  onReplacement?: (previousId: string, nextId: string, requestId?: string) => void;

  replaced(previousId: string | undefined, nextId: string | undefined, requestId?: string) {
    if (previousId && nextId) this.onReplacement?.(previousId, nextId, requestId);
  }

  // Read only. No cookie rotation, reuse detection or side effects on the ERP session.
  async matches(header: string | undefined, actor: { id: string; sessionId: string }) {
    let token: string | null;
    try { token = readCookie(header, REFRESH_COOKIE_NAME); }
    catch { return false; }
    const pepper = this.config.get('REFRESH_TOKEN_PEPPER', { infer: true });
    if (!token || !pepper) return false;
    const result = await this.db.query(
      `SELECT 1 FROM refresh_tokens
       WHERE token_hash = $1 AND session_id = $2 AND user_id = $3
         AND revoked_at IS NULL AND expires_at > clock_timestamp() LIMIT 1`,
      [this.tokens.hashRefreshToken(token, pepper), actor.sessionId, actor.id],
    );
    return result.rows.length === 1;
  }
}
