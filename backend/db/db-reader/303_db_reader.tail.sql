ON CONFLICT (table_name, column_name) DO NOTHING;

-- Права роли агента: только SELECT allow-колонок постоянных базовых таблиц public (не view, не UNLOGGED), USAGE
-- схем public и db_reader, EXECUTE gate-функций и row_guard. Дифференциально: целевой набор колонок сравнивается с
-- фактическими колоночными правами роли; лишнее отзывается, недостающее выдаётся; табличные права (не колоночные)
-- и права на последовательности/представления всегда отзываются. Версия растёт только при изменении.
CREATE OR REPLACE FUNCTION db_reader.refresh_grants()
RETURNS BIGINT LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE
  r record;
  changed INTEGER := 0;
  leaks INTEGER := 0;
  fn TEXT;
  version BIGINT;
  role_oid OID;
BEGIN
  SELECT oid INTO role_oid FROM pg_roles WHERE rolname = 'erp_db_reader';
  IF role_oid IS NULL THEN
    RAISE NOTICE 'db_reader.refresh_grants: role erp_db_reader is missing — nothing granted (run bootstrap-roles.sh)';
    SELECT grant_version INTO version FROM db_reader.state WHERE singleton;
    RETURN version;
  END IF;

  -- табличные (не колоночные) права и любые права на объекты, кроме разрешённых колонок, — отозвать
  FOR r IN
    SELECT n.nspname, c.relname, c.relkind
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname IN ('public', 'db_reader')
       AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
       AND EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = role_oid)
  LOOP
    IF r.relkind = 'S' THEN
      EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM erp_db_reader', r.nspname, r.relname);
    ELSE
      EXECUTE format('REVOKE ALL ON %I.%I FROM erp_db_reader', r.nspname, r.relname);
    END IF;
    changed := changed + 1;
  END LOOP;

  -- колоночные права: фактические vs целевые. «Правильное» право колонки — ровно SELECT без GRANT OPTION; любое
  -- другое право (UPDATE/INSERT/REFERENCES, WITH GRANT OPTION) — отозвать всё и, если колонка разрешена, выдать SELECT.
  FOR r IN
    WITH target AS (
      SELECT c.oid AS relid, a.attnum
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        JOIN db_reader.column_policy p ON p.table_name = c.relname AND p.column_name = a.attname AND p.decision = 'allow'
       WHERE c.relkind IN ('r', 'p') AND c.relpersistence = 'p'
    ), actual AS (
      SELECT a.attrelid AS relid, a.attnum,
             bool_or(x.privilege_type = 'SELECT' AND NOT x.is_grantable) AS has_select,
             bool_or(x.privilege_type <> 'SELECT' OR x.is_grantable) AS has_extra
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname IN ('public', 'db_reader')
        CROSS JOIN LATERAL aclexplode(a.attacl) x
       WHERE a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL AND x.grantee = role_oid
       GROUP BY a.attrelid, a.attnum
    )
    SELECT 'REVOKE' AS op, ac.relid, ac.attnum FROM actual ac
     WHERE ac.has_extra OR NOT EXISTS (SELECT 1 FROM target t WHERE t.relid = ac.relid AND t.attnum = ac.attnum)
    UNION ALL
    SELECT 'GRANT', t.relid, t.attnum FROM target t
      LEFT JOIN actual ac ON ac.relid = t.relid AND ac.attnum = t.attnum
     WHERE ac.relid IS NULL OR ac.has_extra OR NOT ac.has_select
    ORDER BY 1 DESC
  LOOP
    IF r.op = 'REVOKE' THEN
      EXECUTE format('REVOKE ALL (%I) ON %s FROM erp_db_reader',
                     (SELECT attname FROM pg_attribute WHERE attrelid = r.relid AND attnum = r.attnum), r.relid::regclass);
    ELSE
      EXECUTE format('GRANT SELECT (%I) ON %s TO erp_db_reader',
                     (SELECT attname FROM pg_attribute WHERE attrelid = r.relid AND attnum = r.attnum), r.relid::regclass);
    END IF;
    changed := changed + 1;
  END LOOP;

  IF NOT has_schema_privilege(role_oid, 'public', 'USAGE') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA public TO erp_db_reader';
    changed := changed + 1;
  END IF;
  IF NOT has_schema_privilege(role_oid, 'db_reader', 'USAGE') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA db_reader TO erp_db_reader';
    changed := changed + 1;
  END IF;
  FOR fn IN SELECT unnest(ARRAY['db_reader.gate()', 'db_reader.replica_identity()', 'db_reader.row_guard(text)']) LOOP
    IF NOT has_function_privilege(role_oid, fn, 'EXECUTE') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO erp_db_reader', fn);
      changed := changed + 1;
    END IF;
  END LOOP;

  -- Эффективные права (учитывают PUBLIC и членство в ролях): роль не должна читать ни одной колонки вне целевого
  -- набора и не должна иметь никаких прав записи. Иначе — пауза оператора (fail-closed) и предупреждение.
  SELECT count(*) INTO leaks FROM (
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname IN ('public', 'db_reader')
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND has_column_privilege(role_oid, c.oid, a.attnum, 'SELECT')
       AND NOT (n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relpersistence = 'p'
                AND EXISTS (SELECT 1 FROM db_reader.column_policy p
                             WHERE p.table_name = c.relname AND p.column_name = a.attname AND p.decision = 'allow'))
    UNION ALL
    SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname IN ('public', 'db_reader')
     WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
       AND (has_table_privilege(role_oid, c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(role_oid, c.oid, 'INSERT, UPDATE, REFERENCES'))
  ) leak;
  IF leaks > 0 THEN
    UPDATE db_reader.state
       SET operator_paused = true,
           operator_paused_reason = format('refresh_grants: %s лишних эффективных прав (PUBLIC или членство в ролях)', leaks)
     WHERE singleton;
    RAISE WARNING 'db_reader.refresh_grants: erp_db_reader has % effective privilege(s) outside the registry — connector paused', leaks;
  END IF;

  IF changed > 0 THEN
    UPDATE db_reader.state SET grant_version = grant_version + 1, refreshed_at = now()
     WHERE singleton RETURNING grant_version INTO version;
  ELSE
    SELECT grant_version INTO version FROM db_reader.state WHERE singleton;
  END IF;
  RAISE NOTICE 'db_reader.refresh_grants: % change(s), grant version %', changed, version;
  RETURN version;
END
$fn$;

-- Только для шлюза (не в allowlist пользовательского SQL): пауза и версия прав, как их видит снимок реплики.
CREATE OR REPLACE FUNCTION db_reader.gate()
RETURNS TABLE (paused BOOLEAN, grant_version BIGINT)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT s.operator_paused OR s.migration_paused, s.grant_version FROM db_reader.state s WHERE s.singleton
$fn$;

-- Поколение реплики для ключа кэша: идентификатор кластера и линия времени.
CREATE OR REPLACE FUNCTION db_reader.replica_identity()
RETURNS TABLE (system_identifier BIGINT, timeline_id INTEGER)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $fn$
  SELECT (SELECT s.system_identifier FROM pg_control_system() s),
         (SELECT c.timeline_id FROM pg_control_checkpoint() c)
$fn$;

CREATE OR REPLACE FUNCTION db_reader.row_guard(p_row TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $fn$
BEGIN
  IF octet_length(p_row) > 262144 THEN
    RAISE EXCEPTION 'db_reader: result row larger than 256 KB' USING ERRCODE = '54000';
  END IF;
  RETURN p_row;
END
$fn$;

REVOKE ALL ON FUNCTION db_reader.refresh_grants() FROM PUBLIC;
REVOKE ALL ON FUNCTION db_reader.gate() FROM PUBLIC;
REVOKE ALL ON FUNCTION db_reader.replica_identity() FROM PUBLIC;
REVOKE ALL ON FUNCTION db_reader.row_guard(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION db_reader.ensure_query_log_partitions(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION db_reader.drop_old_query_log_partitions(integer) FROM PUBLIC;

-- Право db_reader.manage (выдача ключей агентов) появится вместе с его проводкой в backend (EXPLICIT_GRANT_ONLY,
-- исключение из сброса роли к умолчаниям) — отдельной миграцией шага ключей, не здесь.

SELECT db_reader.refresh_grants();

COMMIT;
