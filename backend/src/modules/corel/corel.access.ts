import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../../common/errors/api-error';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseService } from '../../database/database.service';
import { currentUserFromAuthorization } from '../../permissions/current-user-from-authorization';
import { PermissionsService } from '../../permissions/permissions.service';
import { missing, scopeParams, unavailable, verifyOrders } from './corel.queries';

export type Principal = { id: string; sessionId: string; username: string; role: string };
export const unauthorized = () => new ApiError(401, 'COREL_LOGIN', 'Повторите вход');
export const forbidden = () => new ApiError(403, 'COREL_DENIED', 'Нет доступа к экспорту заказов');

@Injectable()
export class CorelAccess {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(PermissionsService) private readonly permissions: PermissionsService,
    @Inject(ConfigService) private readonly config: ConfigService<BackendEnv, true>,
  ) {}

  check(actor: Principal, ids: string[] = [], single = false) {
    return this.db.readSnapshot(async tx => {
      const session = await tx.query(`SELECT 1 FROM auth_sessions a JOIN users u ON a.user_id = u.user_id
        WHERE a.session_id = $1 AND a.user_id = $2 AND a.status = 'active' AND a.revoked_at IS NULL
          AND u.is_active AND NOT u.is_service_account
          AND least(a.expires_at, a.created_at + $3::int * interval '1 second') > clock_timestamp()`,
        [actor.sessionId, actor.id, this.config.get('AUTH_SESSION_TTL_SECONDS', { infer: true })]);
      if (!session.rows.length) throw unauthorized();
      const grants = await this.permissions.loadUserAuthorization(actor.id, tx);
      if (!grants?.roleIsActive || grants.isServiceAccount || grants.userId !== actor.id || !grants.isActive) throw forbidden();
      const user = currentUserFromAuthorization(grants, actor);
      if (!user.permissions.includes('orders.view') || !user.permissions.includes('orders.export')) throw forbidden();
      if (ids.length) {
        const { rows } = await tx.query<{ order_id: string }>(verifyOrders, [...scopeParams(user), ids]);
        const allowed = new Set(rows.map(r => r.order_id));
        if (ids.some(id => !allowed.has(id))) throw single ? missing() : unavailable();
      }
      return user;
    });
  }
}
