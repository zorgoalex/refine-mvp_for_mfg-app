import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parse } from 'dotenv';
import { Client } from 'pg';
import { ConfigService } from '@nestjs/config';
import { expect, it } from 'vitest';
import { DatabaseService } from '../../database/database.service';
import { validateEnv, type BackendEnv } from '../../config/env.validation';
import { RequestContextService } from '../../common/request-context/request-context.service';
import { PerformanceQueryTelemetryService } from '../../performance/performance-query-telemetry.service';
import type { CurrentUser } from '../../permissions/current-user';
import { saveSheets } from '../../shared/cad-sheets';
import { CadBindingService } from './cad-binding.service';
import { resolveDrawings } from '../../shared/cad-bindings';
import { CadClient } from './cad-client';
import { CadSheetService } from './cad-sheet.service';

it.runIf(process.env.CAD_SHEET_INTEGRATION === 'true')(
  'commits 1000 positions once, rechecks all order permissions and rolls back on audit failure',
  async () => {
    const schema = 'test_cad_sheets_' + randomUUID().replaceAll('-', '');
    const url = new URL(
      process.env.CAD_SHEET_TEST_DATABASE_URL ??
        parse(readFileSync(join(__dirname, '../../../../../../.env'))).HASURA_GRAPHQL_DATABASE_URL ??
        ''
    );
    if (url.hostname === 'postgresdb') url.hostname = '100.75.136.124';
    if (!['127.0.0.1', '100.75.136.124'].includes(url.hostname) || url.pathname !== '/erpdb') throw Error('Not stage');
    const admin = new Client({ connectionString: url.toString() });
    await admin.connect();
    let db: DatabaseService | undefined;
    try {
      await admin.query(`CREATE SCHEMA ${schema}; SET search_path=${schema},public`);
      for (const name of [
        'orders',
        'order_details',
        'sheet_material_types',
        'films',
        'milling_types',
        'edge_types',
        'cut_settings',
        'cut_param_profiles',
        'cad_recipe_mappings',
        'cad_workspaces',
        'cad_variants',
        'cad_commands',
        'cad_events',
        'cad_event_sources',
        'audit_log',
        'audit_log_related_entity',
      ]) {
        await admin.query(
          `CREATE TABLE ${name} (LIKE public.${name} INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)`
        );
      }
      await admin.query(readFileSync(join(__dirname, '../../../db/migrations/320_cad_sheet_bindings.sql'), 'utf8'));
      await admin.query(readFileSync(join(__dirname, '../../../db/migrations/318_cad_sheet_plans.sql'), 'utf8'));
      await admin.query(`INSERT INTO sheet_material_types(sheet_material_type_id,name,material_type_id,unit_id,thickness_mm,width_mm,height_mm)
    VALUES(1,'Тест МДФ',3,1,16,2070,2800);
    INSERT INTO cut_param_profiles(cut_param_profile_id,name,params,is_active)
     VALUES(1,'Тест','{"time_limit_ms":0,"extra":42,"restarts":1001,"vacuum":{"direction":"optimal","extra":true},"trim_mm":{"extra":0},"group_shift":{"extra":true,"enabled":false}}',true);
    INSERT INTO orders(order_id,order_name,client_id,order_status_id,payment_status_id,created_by,sheet_material_type_id,project_id)
     SELECT i,'Тест CAD '||i,1,1,1,1,1,1 FROM generate_series(1,2) i;
    INSERT INTO order_details(detail_id,order_id,detail_number,height,width,quantity,area,milling_type_id,edge_type_id,created_by,sheet_material_type_id)
     SELECT i,1+(i-1)/500,i,400,200,1,0.08,1,1,1,1 FROM generate_series(1,1000) i`);
      url.searchParams.set('options', `-c search_path=${schema},public`);
      const config = new ConfigService<BackendEnv, true>(
        validateEnv({
          NODE_ENV: 'test',
          DATABASE_URL: url.toString(),
          DATABASE_POOL_MAX: '3',
          DATABASE_QUERY_TIMEOUT_MS: '30000',
          JWT_SECRET: 'test-jwt-secret-'.repeat(4),
          JWT_REFRESH_SECRET: 'test-refresh-secret-'.repeat(4),
        })
      );
      db = new DatabaseService(config, new PerformanceQueryTelemetryService(config, new RequestContextService()));
      const service = new CadSheetService(db, new CadClient('', ''), true);
      const user: CurrentUser = {
        id: '1',
        username: 'Тест CAD',
        role: 'superadmin',
        roleId: 1,
        permissions: ['cad.view', 'cad.edit', 'orders.view', 'cut.view'],
      };
      const orderIds = [1, 2],
        { source, sourceHash } = await service.prepare(user, orderIds);
      const options = source.profiles[0].params;
      expect(options).toMatchObject({ time_limit_ms: 0, restarts: 1001 });
      for (const section of [options, options.vacuum, options.trim_mm, options.group_shift])
        expect(section).not.toHaveProperty('extra');
      expect(options.vacuum?.direction).toBe('optimal');
      const cfg = {
        w: 2070,
        h: 2800,
        g: 3,
        b: 10,
        top: 10,
        right: 10,
        bottom: 10,
        profile: 0,
        turn: true,
        swapped: false,
        options,
      };
      const docs = source.orders.map((o) => ({
        v: 1,
        vs: [
          {
            title: 'Тест',
            serial: 1,
            groupSerial: 0,
            groups: [],
            cfg,
            parts: o.details.map(() => ({ k: 7, m: 0, surface: { f: 0, t: 16, texture: 1, color: '#aaaabb' } })),
            pages: [
              {
                ...cfg,
                uid: 1,
                label: 'Тест',
                kind: 'sheet',
                hidden: false,
                layout: [],
                items: [{ i: 0, r: false, x: 0, y: 0 }],
              },
            ],
          },
        ],
      }));
      const body = saveSheets.parse({
        name: 'Тест раскрой',
        revision: 0,
        orderIds,
        sourceHash,
        state: { format: 1, o: 0, last: 0, checked: [], showAll: false, pen: 0.35, presets: [options], docs },
      });
      const save = () => service.save(user, 'create', 'request', body);
      const started = Date.now();
      const [first, replay] = await Promise.all([save(), save()]);
      console.info('1000 positions + concurrent replay (ms)', Date.now() - started);
      expect(first).toEqual(replay);
      expect((await service.get(user, first.id)).state).toEqual(body.state);
      expect((await service.list(user, 1)).plans).toEqual([first]);
      await expect(service.get({ ...user, id: '2' }, first.id)).rejects.toMatchObject({ statusCode: 404 });
      expect((await admin.query('SELECT access_order_ids FROM cad_commands')).rows).toEqual([
        { access_order_ids: ['1', '2'] },
      ]);
      for (const [table, n] of Object.entries({
        audit_log: 1,
        audit_log_related_entity: 1002,
        cad_events: 1,
        cad_event_sources: 1000,
        cad_sheet_plans: 1,
      })) {
        expect((await admin.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n).toBe(n);
      }
      await expect(admin.query('UPDATE cad_sheet_plans SET owner_id=2,revision=2')).rejects.toThrow(
        'CAD_SHEET_IMMUTABLE_SOURCE'
      );
      const update = { ...body, ...first };
      await admin.query('ALTER TABLE audit_log ADD CONSTRAINT test_fail CHECK(false) NOT VALID');
      await expect(service.save(user, 'update', 'test', update)).rejects.toThrow();
      expect((await service.get(user, first.id)).plan?.revision).toBe(1);
      await admin.query('ALTER TABLE audit_log DROP CONSTRAINT test_fail');
      expect((await service.save(user, 'update', 'test', update)).revision).toBe(2);
      await expect(service.save(user, 'stale', 'test', update)).rejects.toMatchObject({ statusCode: 409 });
      await admin.query(`UPDATE cut_param_profiles SET params='{"kerf_mm":-1}'`);
      expect((await service.get(user, first.id)).stale).toBe(true);
      await expect(service.prepare(user, orderIds)).rejects.toMatchObject({ statusCode: 422 });
      await admin.query(
        `UPDATE cut_param_profiles SET params='{"time_limit_ms":0,"extra":42,"restarts":1001,"vacuum":{"direction":"optimal","extra":true},"trim_mm":{"extra":0},"group_shift":{"extra":true,"enabled":false}}'`
      );
      expect((await service.get(user, first.id)).stale).toBe(false);
      const tech: CurrentUser = { ...user, permissions: [...user.permissions, 'cad.technology', 'references.manage'] };
      await admin.query(`CREATE TABLE users(user_id bigint,is_active boolean,employee_id bigint);
        CREATE TABLE order_workshops(order_id bigint,delete_flag boolean,responsible_employee_id bigint);
        INSERT INTO users VALUES (1,true,19);`);
      const restricted = { ...tech, policyScopeSets: { orders: { view: ['assigned'] } } } as unknown as CurrentUser;
      expect((await service.prepare(restricted, [1])).bindingAccess?.individual).toBe(false);
      await admin.query('INSERT INTO order_workshops VALUES(1,false,19)');
      expect((await service.prepare(restricted, [1])).bindingAccess).toEqual({ individual: true, shared: false });
      let evaluated = 'wrong';
      const choice = { kind: 'catalog', code: 'test', version: '1', snapshot: 'abc' } as const;
      const bindings = new CadBindingService(db, {
        catalog: async () => ({ recipes: [{ ...choice, snapshot_hash: 'abc', display_name: 'Рамка' }] }),
        evaluate: async () => [{ errors: [], snapshot_hash: evaluated }],
      } as unknown as CadClient);
      const target = async () => ({
        orderId: 1,
        detailId: 1,
        ordinal: 0,
        level: 'base' as const,
        sourceHash: (await service.prepare(tech, [1])).bindingHash!,
      });
      const initial = await target();
      await expect(bindings.assign(tech, 'mismatch', 'req', { ...initial, choice })).rejects.toMatchObject({
        statusCode: 409,
      });
      evaluated = 'abc';
      // Neither edge has a label in this fixture. A change of edge ID must
      // invalidate the confirmation even though a legacy sheet hash is unchanged.
      const legacyHash = (await service.prepare(tech, [1])).sourceHash;
      await admin.query('UPDATE order_details SET edge_type_id=2 WHERE detail_id=1');
      expect((await service.prepare(tech, [1])).sourceHash).toBe(legacyHash);
      await expect(bindings.assign(tech, 'edge', 'test', { ...initial, level: 'material', choice })).rejects.toMatchObject({
        statusCode: 409,
      });
      expect((await admin.query('SELECT count(*)::int AS n FROM cad_sheet_bindings')).rows[0].n).toBe(0);
      await admin.query('UPDATE order_details SET edge_type_id=1 WHERE detail_id=1');
      await expect(bindings.impact(user, initial)).rejects.toMatchObject({ statusCode: 403 });
      expect(await bindings.impact(tech, initial)).toEqual({ total: 1000 });
      const assign = (key: string, level: 'base' | 'size') =>
        bindings.assign(tech, key, 'req-' + key, { ...initial, level, choice });
      const competing = await Promise.allSettled([assign('a', 'base'), assign('b', 'size')]);
      expect(competing.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(competing.find((x) => x.status === 'rejected')).toMatchObject({ reason: { statusCode: 409 } });
      await expect(service.prepare(tech, [1], false)).rejects.toMatchObject({ statusCode: 409 });
      await expect(service.save(user, 'now', 'test', body)).rejects.toMatchObject({ statusCode: 409 });
      const legacy = await service.save(user, 'legacy', 'test', body, false);
      expect((await service.get(user, legacy.id)).stale).toBe(true);
      expect((await service.save(user, 'legacy-update', 'test', { ...body, ...legacy }, false)).revision).toBe(2);
      expect(await service.preview(user, { orderIds, sourceHash, detailIds: [1] }, false)).toEqual({});
      const bound = await service.save(user, 'bound', 'test', {
        ...body,
        sourceHash: (await service.prepare(tech, orderIds)).sourceHash,
      });
      await expect(service.get(user, bound.id, false)).rejects.toMatchObject({ statusCode: 409 });
      await expect(
        service.save(
          user,
          'legacy-bound',
          'test',
          { ...body, ...bound, sourceHash: (await service.prepare(tech, orderIds)).sourceHash },
          false
        )
      ).rejects.toMatchObject({ statusCode: 409 });
      for (const level of ['base', 'material', 'size', 'position', 'instance'] as const) {
        const cmd = { ...(await target()), choice, level, ordinal: level === 'instance' ? 1 : 0 };
        expect(await bindings.assign(tech, level, level, cmd)).toEqual({ count: 1 });
        expect(await bindings.assign(tech, level, level, cmd)).toEqual({ count: 1 });
        await expect(bindings.assign(user, level, level, cmd)).rejects.toMatchObject({ statusCode: 403 });
      }
      const effective = async () => resolveDrawings((await service.prepare(tech, [1])).source).drawings[0];
      expect(await effective()).toMatchObject({ key: -1, layer: { level: 'instance' } });
      const reset = { ...(await target()), level: 'instance' as const, ordinal: 1, choice: { kind: 'reset' as const } };
      await admin.query('ALTER TABLE audit_log ADD CONSTRAINT test_fail CHECK(false) NOT VALID');
      await expect(bindings.assign(tech, 'reset', 'test', reset)).rejects.toThrow();
      await admin.query('ALTER TABLE audit_log DROP CONSTRAINT test_fail');
      expect(await effective()).toMatchObject({ key: -1 });
      await bindings.assign(tech, 'reset', 'test', reset);
      expect(await effective()).toMatchObject({ key: 1, layer: { level: 'position' } });
      await admin.query('UPDATE order_details SET width=221 WHERE detail_id=1');
      expect(await effective()).toMatchObject({ layer: { level: 'material' } });
      await expect(service.save(user, 'legacy-changed', 'test', body, false)).rejects.toMatchObject({ statusCode: 409 });
      expect((await service.get(user, first.id)).stale).toBe(true);
      await expect(service.save(user, 'source', 'test', { ...update, revision: 2 })).rejects.toMatchObject({
        statusCode: 409,
      });
      await admin.query('UPDATE order_details SET quantity=3 WHERE detail_id=1');
      const variantId = randomUUID(),
        workspace = randomUUID(),
        snapshot = randomUUID(),
        groupId = randomUUID();

      const groups = [1, 2].map((n) => ({
        id: n === 1 ? randomUUID() : groupId,
        orderId: 1,
        detailId: 1,
        sourceSnapshotId: snapshot,
        quantity: n,
        xMm: 100 * n,
        yMm: 0,
        rotationDeg: 0,
        recipe: { code: 'test', version: '1', parameters: { depth: n } },
      }));
      const full = (await service.prepare(tech, [1])).source.orders[0];
      const data = {
        groups,
        sources: [
          {
            id: snapshot,
            orderId: 1,
            orderName: full.name,
            parts: full.details.map((row) => ({
              detailId: row.id,
              orderId: 1,
              detailNumber: row.pos,
              quantity: row.n,
              material: row.material,
              thicknessMm: row.t,
              millingName: row.milling,
              millingTypeId: row.millingId,
              edgeName: row.edge,
              widthMm: row.w,
              heightMm: row.h,
              recipe: row.recipe,
            })),
          },
        ],
      };
      await admin.query('INSERT INTO cad_workspaces(id,order_id) VALUES($1,1)', [workspace]);
      await admin.query("INSERT INTO cad_variants(id,workspace_id,kind,revision,data) VALUES($1,$2,'working',2,$3)", [
        variantId,
        workspace,
        data,
      ]);
      const transfer = {
        ...(await target()),
        level: 'instance' as const,
        ordinal: 2,
        choice: { kind: 'variant' as const, variantId, revision: 2, groupId },
      };
      await expect(bindings.assign(tech, 'wrong', 'test', { ...transfer, ordinal: 1 })).rejects.toMatchObject({
        statusCode: 422,
      });
      await expect(
        bindings.assign(tech, 'old', 'test', { ...transfer, choice: { ...transfer.choice, revision: 1 } })
      ).rejects.toMatchObject({ statusCode: 409 });
      await admin.query('UPDATE order_details SET width=333 WHERE detail_id=2');
      await expect(
        bindings.assign(tech, 'stale-other', 'other', { ...transfer, sourceHash: (await target()).sourceHash })
      ).rejects.toMatchObject({ statusCode: 409 });
      await admin.query('UPDATE order_details SET width=200 WHERE detail_id=2');
      // Mimic the order writer revoking the last workshop while the command
      // waits for the order lock. The command must check a newer scope snapshot.
      const auditCount = async () =>
        (
          await admin.query(
            'SELECT (SELECT count(*) FROM cad_sheet_bindings) b,(SELECT count(*) FROM audit_log) a,(SELECT count(*) FROM cad_events) e'
          )
        ).rows[0];
      const before = await auditCount();
      await admin.query(
        'BEGIN;SELECT order_id FROM orders WHERE order_id=1 FOR UPDATE;UPDATE order_workshops SET delete_flag=true'
      );
      const racing = bindings.assign(restricted, 'revoked', 'race', transfer).catch((e) => e);
      let waiting = false;
      try {
        for (let i = 0; i < 120 && !waiting; i++) {
          waiting = !!(await admin.query('SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))'))
            .rowCount;
          if (!waiting) await new Promise((r) => setTimeout(r, 15));
        }
      } finally {
        await admin.query('COMMIT');
      }
      expect(await racing).toMatchObject({ statusCode: 404 });
      expect(waiting).toBe(true);
      expect(await auditCount()).toEqual(before);
      await admin.query('UPDATE order_workshops SET delete_flag=false');
      for (let i = 0; i < 2; i++)
        expect(await bindings.assign(restricted, 'transfer', 'group-request', transfer)).toEqual({ count: 2 });
      await admin.query('UPDATE order_workshops SET delete_flag=true');
      await expect(bindings.assign(restricted, 'transfer', 'group-request', transfer)).rejects.toMatchObject({
        statusCode: 404,
      });
      const audit = await admin.query(`SELECT a.user_id::text actor,a.request_id,a.after_json,a.diff_json,
        e.metadata,s.order_id::text ord,s.detail_id::text detail,
        (SELECT array_agg(l.entity_type ORDER BY l.entity_type) FROM audit_log_related_entity l WHERE l.audit_id=a.audit_id AND l.entity_id::text='1') links
        FROM audit_log a JOIN cad_events e ON a.audit_id=e.audit_id JOIN cad_event_sources s ON s.event_id=e.id
        WHERE a.event='cad.sheet_binding.updated' AND a.request_id='group-request' AND a.related_order_id=1 AND e.actor_id=1`);
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({
        actor: '1',
        request_id: 'group-request',
        ord: '1',
        detail: '1',
        after_json: { version: '1' },
        diff_json: { level: 'instance', ordinals: [2, 3] },
        metadata: { requestId: 'group-request', origin: 'variant', ordinals: [2, 3] },
        links: ['order', 'order_detail'],
      });
      expect(
        (await admin.query("SELECT result FROM cad_commands WHERE idempotency_key='transfer' AND actor_id=1")).rows
      ).toEqual([{ result: { count: 2 } }]);
      const copies = resolveDrawings((await service.prepare(tech, [1])).source).drawings.slice(0, 3);
      expect(copies.map((c) => c.row.recipe?.parameters)).toEqual([{}, { depth: 2 }, { depth: 2 }]);
      await admin.query('UPDATE orders SET delete_flag=true WHERE order_id=2');
      await expect(save()).rejects.toMatchObject({ statusCode: 404 });
      await expect(service.get(user, first.id)).rejects.toMatchObject({ statusCode: 404 });
      expect((await service.list(user, 1)).plans).toEqual([]);
    } finally {
      await db?.onModuleDestroy();
      await admin.query(`ROLLBACK; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    }
  },
  90000
);
