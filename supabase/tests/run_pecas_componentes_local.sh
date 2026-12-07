#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
DB="${1:-dk_components_test}"
if [[ "$DB" != "dk_components_test" ]]; then
  echo "ERRO: este fixture é destrutivo e só pode rodar em dk_components_test." >&2
  exit 2
fi

TMP="$(mktemp -d /tmp/dk-components-test.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
cp "$ROOT/supabase/migrations/20261205103000_pecas_componentes_no_servico.sql" "$TMP/migration.sql"
python3 - "$ROOT/supabase/tests/pecas_componentes_local.sql" "$TMP/fixture.sql" "$TMP/migration.sql" <<'PY'
from pathlib import Path
import sys
source, target, migration = map(Path, sys.argv[1:])
text = source.read_text()
needle = r"\i /home/ubuntu/dk-followup-20261204/supabase/migrations/20261205103000_pecas_componentes_no_servico.sql"
if text.count(needle) != 1:
    raise SystemExit("Não foi possível localizar exatamente uma inclusão da migration no fixture.")
target.write_text(text.replace(needle, r"\i " + str(migration)))
PY
chmod 755 "$TMP"
chmod 644 "$TMP/migration.sql" "$TMP/fixture.sql"

sudo -u postgres psql -P pager=off -v ON_ERROR_STOP=1 -d postgres <<'SQL'
DO $$ BEGIN CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE ROLE service_role NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
SQL
sudo -u postgres psql -P pager=off -v ON_ERROR_STOP=1 -d "$DB" -f "$TMP/fixture.sql"
