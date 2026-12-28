# «Чат»: Mattermost внутри ERP

Пункт меню «Чат» открывает Mattermost Team Edition во фрейме страницы ERP. Сотрудник входит под учётной записью ERP,
второго пароля нет. Всё выключено по умолчанию.

## Как устроен вход

1. Страница `/messenger` вызывает `POST /api/v1/messenger/session` с цветами текущей темы ERP.
2. Backend проверяет сессию ERP в базе, готовит учётную запись Mattermost, входит за сотрудника и возвращает адрес
   `https://<домен чата>/erp-enter?code=…`. Код одноразовый, живёт 30 секунд и хранится в памяти процесса.
3. Фрейм открывает этот адрес. Traefik передаёт путь `/erp-enter` домена чата backend-у, тот ставит cookies Mattermost
   и переводит на `/`.
4. Когда сеанс чата истёк, Mattermost открывает `/login` или `/?redirect_to=…`. Traefik и эти адреса отдаёт
   backend-у: страница сообщает ERP, что нужно войти заново, и ERP повторяет шаги 1–3.

Адрес и пароль учётной записи Mattermost выводятся из id пользователя и `BACKEND_MESSENGER_USER_SECRET`, в базе ERP
ничего не хранится. Раз в 5 минут backend сверяет списки: новые сотрудники появляются в чате, отключённые теряют доступ.
Выход из ERP завершает сеансы чата. Коды входа не переживают второй экземпляр backend: экземпляр должен быть один.

## Настройки

| Где | Переменная | Значение |
| --- | --- | --- |
| backend | `BACKEND_ENABLE_MESSENGER` | `true` включает API чата, иначе 404. Требует `BACKEND_ENABLE_AUTH=true` |
| backend | `BACKEND_MESSENGER_PUBLIC_URL` | адрес чата для браузера, например `https://chat.example.com` |
| backend | `BACKEND_MESSENGER_ADMIN_TOKEN` | токен служебного администратора, его выдаёт `bootstrap.sh` |
| backend | `BACKEND_MESSENGER_USER_SECRET` | 32–512 символов, не равен `JWT_ACCESS_SECRET` и `REFRESH_TOKEN_PEPPER`. Не менять: сотрудники получат новые учётные записи |
| Vercel | `RUNTIME_CONFIG_MESSENGER` | `true` показывает пункт меню и экран |
| контейнеры | `MESSENGER_*` | см. `ops/templates/env.vps.example` |

Домен чата должен быть в `frame-src` политики CSP в `vercel.json`, а адрес ERP — в `MESSENGER_FRAME_ANCESTORS`.

## Установка

1. Направить DNS-запись домена чата на сервер.
2. Заполнить `MESSENGER_FQDN`, `MESSENGER_DB_PASSWORD` и хранилище вложений в `.env`.
3. Запустить контейнеры с тем же проектом Compose, что и у ERP. Для stage из корня проекта:

   ```bash
   CNC_TELEGRAM_WORKER_IMAGE_REVISION="$(git -C repo_erp rev-parse HEAD)" \
   docker compose --project-directory . -p erp_test --env-file .env \
     -f repo_erp/ops/templates/docker-compose.vps.yml -f repo_erp/ops/templates/docker-compose.test.yml \
     -f repo_erp/ops/templates/docker-compose.messenger.yml up -d --no-deps messenger_db messenger
   ```

   `--no-deps` не даёт Compose пересоздать контейнеры ERP. Обычные обновления ERP чат не трогают, но
   `--remove-orphans` его удалит (данные останутся в томах).
4. Подготовить чат и получить токен: `ops/messenger/bootstrap.sh --container <имя> --new-token`.
5. Записать `BACKEND_MESSENGER_*` в `.env`, пересоздать backend, затем включить `RUNTIME_CONFIG_MESSENGER` на Vercel.

`bootstrap.sh` можно запускать повторно. Он нужен после изменения `ops/messenger/erp-look`, обновления Mattermost и
смены хранилища вложений: оформление лежит в том же хранилище.

## Вложения

`MESSENGER_FILE_DRIVER=amazons3` хранит файлы в S3-совместимом облаке. `MESSENGER_S3_ENDPOINT` указывается без
`https://`. Bucket должен быть закрытым, а ключ — иметь права только на него. Уже загруженные файлы при смене хранилища
сами не переносятся.

| Хранилище | `MESSENGER_S3_ENDPOINT` | `MESSENGER_S3_REGION` |
| --- | --- | --- |
| Cloudflare R2 | `<account id>.r2.cloudflarestorage.com`, для bucket с юрисдикцией EU `<account id>.eu.r2.cloudflarestorage.com` | `auto` |
| OVHcloud | `s3.<регион>.io.cloud.ovh.net` | регион строчными буквами |

Проверка соединения в Mattermost не доказывает, что загрузка работает: старые версии не могли загружать файлы в R2 из-за
заголовка `x-amz-checksum-algorithm`. Mattermost 12.2.1 его не отправляет. После подключения хранилища и после каждого
обновления Mattermost загрузите и скачайте маленький файл, фото и файл больше 16 МБ.

Если хранилище недоступно, переписка работает, а вложения не открываются.

## Нагрузка и копии

На 30 пользователей заданы лимиты 1 ГБ на Mattermost и 384 МБ на его базу. Резервная копия переписки снимается отдельно,
`ops/backup-prod-packet.sh` её не включает:

```bash
docker exec <контейнер messenger_db> pg_dump -U messenger -Fc messenger > messenger.dump
```

## Выключение

`RUNTIME_CONFIG_MESSENGER=false` убирает чат из ERP, `BACKEND_ENABLE_MESSENGER=false` закрывает вход. Переписка остаётся.

## Ограничения

- Уведомлений при закрытом чате и push на телефон нет, звонки отключены.
- Войти в чат можно только из ERP: официальные приложения Mattermost не подойдут.
