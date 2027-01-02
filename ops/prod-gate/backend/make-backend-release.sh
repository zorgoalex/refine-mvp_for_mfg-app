#!/usr/bin/env bash
# Собирает описание версии backend ERP для сервера продукта.
#   ops/prod-gate/backend/make-backend-release.sh <образ@sha256:…> <полный хэш коммита> <версия>
# Образ уже лежит в реестре (его собирает GitHub Actions). Имена внешних сетей и каталог
# данных должны совпадать с настройками ограничителя на сервере продукта:
#   ERP_PROD_BACK_NETWORK, ERP_PROD_EDGE_NETWORK, ERP_PROD_DATA_DIR, ERP_PROD_IMAGE_PREFIXES
# ERP_PROD_GITHUB_REPO=владелец/репозиторий — для проверки происхождения образа (gh attestation).
# Образ из ветки интеграции (пакет erp-rc/backend: backend выкладывается раньше вливания в main) —
# дополнительно ERP_PROD_SOURCE_BRANCH=integrate/<имя>: ветка, из которой он обязан быть собран.
# Результат: dist/<версия>.json и SHA-256 — её одобряет владелец сервера.
set -euo pipefail
[[ $# -eq 3 ]] || { echo "usage: make-backend-release.sh <образ@sha256:…> <commit> <версия>" >&2; exit 64; }
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
IMAGE="$1"; COMMIT="$2"; VERSION="$3"
BACK="${ERP_PROD_BACK_NETWORK:?задайте ERP_PROD_BACK_NETWORK: внутренняя сеть действующего стека}"
EDGE="${ERP_PROD_EDGE_NETWORK:?задайте ERP_PROD_EDGE_NETWORK: сеть Traefik действующего стека}"
DATA_DIR="${ERP_PROD_DATA_DIR:?задайте ERP_PROD_DATA_DIR: каталог данных на сервере продукта}"
[[ "$IMAGE" =~ ^[a-z0-9./-]+@sha256:[0-9a-f]{64}$ ]] || { echo "образ задаётся по хэшу: реестр/имя@sha256:…" >&2; exit 64; }
[[ "$VERSION" =~ ^[0-9A-Za-z][0-9A-Za-z._-]{0,62}$ ]] || { echo "недопустимое имя версии" >&2; exit 64; }
[[ "$COMMIT" =~ ^[0-9a-f]{40}$ ]] || { echo "commit — полный хэш коммита, из которого собран образ" >&2; exit 64; }
for v in "$BACK" "$EDGE"; do [[ "$v" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ ]] || { echo "недопустимое имя сети: $v" >&2; exit 64; }; done
[[ "$DATA_DIR" =~ ^(/[A-Za-z0-9._-]+)+$ ]] || { echo "недопустимый ERP_PROD_DATA_DIR" >&2; exit 64; }
# Происхождение образа. Имя пакета само по себе ничего не доказывает: запись в пакеты реестра
# GitHub выдаётся репозиторию целиком, а не ветке. Доказывает подтверждение сборки (attestation):
# образ собран файлом backend-image.yml этого репозитория из нужной ветки и из этого коммита.
# Ветка определяется по имени пакета: erp-prod — только main и не настраивается; erp-rc — ветка
# интеграции, которую называет тот, кто собирает версию, и которую подтверждает attestation.
GH_REPO="${ERP_PROD_GITHUB_REPO:?задайте ERP_PROD_GITHUB_REPO: владелец/репозиторий на GitHub}"
[[ "$GH_REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || { echo "недопустимый ERP_PROD_GITHUB_REPO" >&2; exit 64; }
SOURCE_BRANCH="${ERP_PROD_SOURCE_BRANCH:-}"
case "$IMAGE" in
  ghcr.io/*/erp-prod/backend@*)
    [[ -z "$SOURCE_BRANCH" || "$SOURCE_BRANCH" == "main" ]] \
      || { echo "пакет erp-prod/backend собирается только из main: ERP_PROD_SOURCE_BRANCH для него не задаётся" >&2; exit 64; }
    SOURCE_REF="refs/heads/main" ;;
  ghcr.io/*/erp-rc/backend@*)
    [[ "$SOURCE_BRANCH" =~ ^integrate/[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)*$ && "$SOURCE_BRANCH" != *..* ]] \
      || { echo "образ из пакета erp-rc/backend: задайте ERP_PROD_SOURCE_BRANCH=integrate/<имя> — ветку интеграции, из которой он собран" >&2; exit 64; }
    SOURCE_REF="refs/heads/$SOURCE_BRANCH" ;;
  *) echo "образ backend берётся только из пакетов erp-prod/backend (main) и erp-rc/backend (ветка интеграции)" >&2; exit 64 ;;
esac
GH="${ERP_PROD_GH:-gh}"
"$GH" attestation verify --help >/dev/null 2>&1 \
  || { echo "нужен GitHub CLI с командой «attestation verify» (ключи --source-ref, --source-digest): без проверки происхождения образа версия не собирается" >&2; exit 69; }
if ! "$GH" attestation verify "oci://$IMAGE" --repo "$GH_REPO" \
      --signer-workflow "$GH_REPO/.github/workflows/backend-image.yml" \
      --source-ref "$SOURCE_REF" --source-digest "$COMMIT" --deny-self-hosted-runners >/dev/null; then
  echo "происхождение образа не подтверждено: он не собран backend-image.yml из $SOURCE_REF для коммита $COMMIT" >&2
  exit 65
fi
echo "происхождение образа подтверждено: backend-image.yml, $SOURCE_REF, $COMMIT"
REPO="$(git -C "$HERE" rev-parse --show-toplevel)"
WORK="$REPO/dist/$VERSION.compose"      # заполненный шаблон остаётся рядом с описанием версии
mkdir -p "$WORK"
sed -e "s|@IMAGE@|$IMAGE|" -e "s|@COMMIT@|$COMMIT|" -e "s|@BACK_NETWORK@|$BACK|" -e "s|@EDGE_NETWORK@|$EDGE|" \
    -e "s|@DATA_DIR@|$DATA_DIR|g" "$HERE/compose.template.json" > "$WORK/compose.json"
if grep -q '@[A-Z_]*@' "$WORK/compose.json"; then echo "в шаблоне остались незаполненные поля" >&2; exit 70; fi
ERP_PROD_RELEASE_COMMIT="$COMMIT" ERP_PROD_EXTERNAL_NETWORKS="$BACK $EDGE" ERP_PROD_DATA_DIR="$DATA_DIR" \
  ERP_PROD_RELEASE_REPO="$REPO" "$HERE/../make-release.sh" "$WORK" "$VERSION"
