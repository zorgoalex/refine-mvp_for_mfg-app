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
      await admin.query('UPDATE order_details SET width=221 WHERE detail_id=1');
      expect((await service.get(user, first.id)).stale).toBe(true);
      await expect(service.save(user, 'source', 'test', { ...update, revision: 2 })).rejects.toMatchObject({
        statusCode: 409,
      });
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
