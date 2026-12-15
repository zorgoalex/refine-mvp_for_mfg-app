#!/usr/bin/env python3
"""Builds backend/db/migrations/303_db_reader.sql from its head/tail and column-policy.v1.json.

The column list of the migration must equal the reviewed registry exactly (a test checks it); edit the registry
and rerun this script instead of editing the VALUES by hand."""
import json
from pathlib import Path

here = Path(__file__).resolve().parent
policy = json.loads((here / 'column-policy.v1.json').read_text(encoding='utf-8'))


def lit(value):
    return 'NULL' if value is None else "'" + str(value).replace("'", "''") + "'"


rows = [f"  ({lit(c['table'])}, {lit(c['column'])}, {lit(c['decision'])}, {lit(c.get('reason'))}, '303')"
        for c in policy['columns']]
sql = (here / '303_db_reader.head.sql').read_text(encoding='utf-8') + ',\n'.join(rows) + '\n' \
    + (here / '303_db_reader.tail.sql').read_text(encoding='utf-8')
(here.parent / 'migrations' / '303_db_reader.sql').write_text(sql, encoding='utf-8')
print(f"303_db_reader.sql: {len(rows)} columns")
