#!/usr/bin/env bash
# Собирает описание версии для сервера продукта.
#   ops/prod-gate/make-release.sh <каталог с compose.json> <версия>
# Описание — один JSON-документ: version, commit, created, compose. Образы в compose.json
# должны быть названы по хэшу (реестр/имя@sha256:…) и уже лежать в реестре.
# Описание проверяется тем же кодом, что и на сервере продукта.
# Результат: dist/<версия>.json и его SHA-256 — именно её одобряет владелец сервера.
set -euo pipefail
[[ $# -eq 2 ]] || { echo "usage: make-release.sh <каталог> <версия>" >&2; exit 64; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="$(cd "$1" && pwd)"; VERSION="$2"
DATA_DIR="${ERP_PROD_DATA_DIR:-/mnt/data/erp-prod}"
PREFIXES="${ERP_PROD_IMAGE_PREFIXES:-ghcr.io/zorgoalex/ docker.io/library/}"
NETWORKS="${ERP_PROD_EXTERNAL_NETWORKS:-}"   # те же имена, что в EXTERNAL_NETWORKS на сервере продукта
COMMIT="${ERP_PROD_RELEASE_COMMIT:-}"         # полный хэш коммита, из которого собран образ; по умолчанию HEAD
[[ -f "$SRC/compose.json" ]] || { echo "нет $SRC/compose.json" >&2; exit 66; }
REPO="${ERP_PROD_RELEASE_REPO:-$(git -C "$SRC" rev-parse --show-toplevel)}"   # куда положить dist/
mkdir -p "$REPO/dist"
OUT="$REPO/dist/$VERSION.json"
[[ -n "$COMMIT" ]] || COMMIT="$(git -C "$REPO" rev-parse HEAD)"
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "ERP_PROD_RELEASE_COMMIT должен быть полным хэшем коммита" >&2; exit 64; }
python3 - "$HERE" "$SRC/compose.json" "$VERSION" "$COMMIT" "$DATA_DIR" "$PREFIXES" "$OUT" "$NETWORKS" <<'PY'
import datetime, json, sys
here, compose_path, version, commit, data_dir, prefixes, out, networks = sys.argv[1:]
sys.path.insert(0, here)
import erp_prod_gate as g
if not g.VERSION_RE.match(version):
    sys.exit("недопустимое имя версии")
compose = g.parse_json_strict(open(compose_path, "rb").read())
problems = g.validate_compose(compose, data_dir, "/etc/erp-prod/prod.env", prefixes.split(), networks.split())
if problems:
    sys.exit("описание служб не прошло проверку:\n  - " + "\n  - ".join(problems))
doc = {"version": version, "commit": commit,
       "created": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
       "compose": compose}
open(out, "w", encoding="utf-8").write(json.dumps(doc, ensure_ascii=False, indent=1) + "\n")
PY
echo "описание версии: $OUT"
echo "sha256: $(sha256sum "$OUT" | cut -d' ' -f1)"
