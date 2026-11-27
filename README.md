# corp_dir_plus

Русскоязычный корпоративный справочник. Записи, права, избранное, аватары и шаблоны хранятся в PostgreSQL. Интерфейс отправляет запросы в Go API, а фотографии обрабатывает внутренний FastAPI с dlib.

## Локальный запуск в Windows

Из корня проекта при запущенном Docker Desktop:

```powershell
.\scripts\setup.ps1
docker compose up -d --build --wait
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U directory -d directory -f /opt/demo.sql
```

Откройте [localhost:8088](http://localhost:8088). Вход: `ADMIN_EMAIL` и `ADMIN_PASSWORD` из локального `.env`. Пароль генерируется при подготовке. Администратор создаётся при первом запуске. Для смены порта используйте `setup.ps1 -Port <порт>` до создания `.env`, либо обновите `APP_PORT` и `APP_ORIGIN` вместе. В примере переменных только шаблоны. Используйте URL-safe пароли БД.

Демонстрационные записи вымышлены, у них нет биометрии и фотографий. Для первого администратора локального стенда поиск и управление шаблонами включены по умолчанию. Укажите `ADMIN_ENABLE_BIOMETRICS=false` перед первым запуском, если эти права надо выдавать вручную. Для существующих учётных записей права меняются в разделе «Учётные записи».

Поиск по фото: откройте карточку сотрудника → «Биометрия», зафиксируйте основание и загрузите разрешённый снимок с одним лицом в «Создать шаблон». Затем в каталоге нажмите «Поиск по фото» и загрузите снимок. Учитываются только действующие шаблоны с совместимой версией модели.

Для первого запуска dlib компилируется в контейнере из исходников. Docker требуется память для C++-компиляции и время на скачивание моделей. Сборка использует два параллельных задания; для запуска CV выделен 1 ГБ.

## Работа со стендом

```powershell
docker compose ps -a
docker compose run --rm migrate
docker compose run --rm db-permissions
docker compose logs backend biometric-service
docker compose stop
```

Compose применяет миграции автоматически. Повторное сидирование пропускает существующие ключи. Для удаления именно демонстрационных записей используйте `docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U directory -d directory -f /opt/remove-demo.sql`. При зависимостях, созданных после сидирования, удаление завершится ошибкой и транзакция откатится.

Резервная копия без перенаправления бинарного потока через PowerShell:

```powershell
docker compose exec -T db pg_dump -U directory -d directory -Fc -f /tmp/directory.dump
docker compose cp db:/tmp/directory.dump ./directory.dump
```

Храните копию в закрытом зашифрованном хранилище. Для проверки восстановления используйте отдельную БД и `pg_restore --exit-on-error`; собственником восстановленной схемы должен быть миграционный пользователь. Затем повторно примените права runtime-ролей. Правила хранения шаблонов распространяются и на резервные копии.

## Репозиторий

| Путь | Назначение |
|---|---|
| [backend-go](backend-go) | Go/Gin, pgx, сессии, RBAC, SQL хранилище и клиент CV |
| [biometric-service](biometric-service) | FastAPI, Pillow, face_recognition/dlib, скоринг pgvector |
| [services/meetings](services/meetings) | Архив встреч, очередь обработки, SQLite и экспорт |
| [services/transcription](services/transcription) | Распознавание речи и таймкоды через faster-whisper |
| [frontend](frontend) | React, TypeScript, Vite, TanStack Query, адаптивный интерфейс |
| [backend-go/migrations](backend-go/migrations) | Начальная SQL-миграция up/down |
| [deploy](deploy) | Права БД, фиктивные записи и проверка косинусного ранжирования |
| [docker-compose.yml](docker-compose.yml) | Сервисы, сети, проверки готовности и том БД |

См. [архитектуру](ARCHITECTURE.md), [контракт API](API_CONTRACTS.md), [OpenAPI](openapi.yml), [безопасность](SECURITY.md) и [проверки](TESTING.md).

## Встречи

Раздел [«Встречи»](http://localhost:8088/meetings) доступен администраторам. Он показывает общий архив существующего Meeting Summarizer, принимает записи до 200 МБ, отображает расшифровку с таймкодами и протокол, выгружает Markdown/JSON и позволяет удалять результат вместе с исходным аудио. Активную обработку нужно дождаться перед удалением.

Код архива и распознавания речи находится в `services/meetings` и `services/transcription`. Оба сервиса, Ollama, PostgreSQL и сервис поиска по фото запускаются общим Compose из корня. Архив SQLite, аудиофайлы и веса моделей сохраняются в Docker-томах. При первом запуске понадобится интернет для загрузки весов Whisper и модели `MEETINGS_MODEL`. После их загрузки записи и протоколы обрабатываются локально. Для Gemma 12B нужен достаточный запас оперативной памяти.

Проверка: `npm.cmd --prefix frontend test -- tests/meetings.spec.ts`. С переменной `MEETING_TEST_WAV` тест ждёт готового протокола и проверяет его экспорт. Используйте короткое тестовое аудио. Без переменной тест загружает тишину и проверяет статусы и удаление.
