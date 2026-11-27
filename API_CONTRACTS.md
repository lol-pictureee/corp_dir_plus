# Контракты API

Браузер отправляет запросы на тот же origin. Для POST/PATCH/DELETE обязателен заголовок Origin, равный `APP_ORIGIN`. После входа браузер автоматически передаёт cookie. JSON-ошибки имеют единый вид:

```json
{"success":false,"error":{"code":"CONSENT_REQUIRED","message":"Требуется действующее основание обработки","details":{},"request_id":"<UUID>"}}
```

Создание записи возвращает 201 с `id`, обновление возвращает 200 с `id`, удаления и отзыв возвращают 204. 400 означает ошибку значений, 401 отсутствие сессии, 403 недостаточные права или основание, 404 недоступную запись, 409 конфликт, 413 лимит размера, 415 неподдерживаемое изображение, 422 ошибку обнаружения лица, 429 лимит запросов, 502/503/504 недоступность или тайм-аут.

## LEGACY

| Метод и маршрут Go | Назначение |
|---|---|
| POST /api/employees/search-by-photo | Сравнение присланной фотографии с доступными действующими шаблонами |
| POST /api/employees/{id}/create-embedding | Создание 128D-шаблона |
| POST /api/employees/{id}/create-embedding-manual | Атомарная ручная замена шаблона |

Все три маршрута принимают multipart с `photo`. Поиск принимает необязательные `threshold` от 0 до 1 (по умолчанию 0,8), `max_results` от 1 до 20 (по умолчанию 5) и `method=cosine`. Ответ поиска содержит `success`, `results`, `total_found`, `search_time_ms` (декодирование + модель + SQL в FastAPI) и `request_id`. Кандидат содержит `employee_id`, `full_name`, `department`, `position`, `email`, `avatar_url`, `metric`, `similarity` и `match_percentage`. При отсутствии кандидатов возвращается 200 с пустым массивом. Отсутствие или множественность лиц возвращается как 422 с `FACE_NOT_FOUND` или `MULTIPLE_FACES_DETECTED`.

| Внутренний метод и маршрут | Тело |
|---|---|
| GET /health | Проверка соединения с PostgreSQL |
| POST /api/v1/employees/search-by-photo | Байты изображения; threshold, max_results и department_id в query |
| POST /api/v1/employees/create-embedding | Байты изображения; employee_id в query |
| GET /api/v1/employees/{employee_id} | Метаданные шаблона |
| POST /internal/avatar | Байты изображения; ответ очищенный JPEG |

Внутренний API проверяет общий Bearer-секрет на маршрутах обработки. Он сохраняет пути, а тело между сервисами использует bounded binary stream.

## NEW

| Метод | Маршрут |
|---|---|
| POST | /api/auth/login, /api/auth/logout |
| GET | /api/auth/me |
| GET, POST | /api/employees |
| GET, PATCH, DELETE | /api/employees/{id} |
| GET, POST, DELETE | /api/employees/{id}/avatar |
| GET | /api/employees/{id}/audit |
| GET, POST | /api/departments, /api/positions |
| GET, PATCH, DELETE | /api/departments/{id}, /api/positions/{id} |
| GET | /api/me/favorites |
| POST, DELETE | /api/me/favorites/{id} |
| GET | /api/employees/{id}/biometrics/status, /api/employees/{id}/biometrics/consent |
| POST | /api/employees/{id}/biometrics/consent, /api/employees/{id}/biometrics/revoke-consent |
| DELETE | /api/employees/{id}/biometrics/template |
| GET | /api/system/health, /api/system/ready |
| GET, POST | /api/users |
| PATCH | /api/users/{id} |

Список и избранное используют `page` (от 1), `page_size` (1–100), `search`, `department_id`, `position_id`, `is_active` (true/false/all), `sort` (name/-name/hire_date/-hire_date/department). Результат состоит из `items`, `total`, `page` и `page_size`. ФИО строится из фамилии, имени и необязательного отчества. PATCH профиля и оргструктуры принимает только изменяемые поля. Обновление аккаунта отправляет целевой email, роль, признаки активности и прав, необязательные employee_id и password; пустой пароль оставляет текущий хеш.

Создание основания принимает `scope` (avatar/face_search), `legal_basis` (ссылка или номер принятого основания) и будущий `expires_at` в RFC 3339 до одного года. Отзыв принимает только `scope`. Идентификаторы — UUID; даты рождения и найма — YYYY-MM-DD. Тело аватара имеет то же поле `photo`. Изображения и шаблоны никогда не передаются в списке записей. См. [RBAC](SECURITY.md).

## Встречи

Вход и роль администратора обязательны для всех маршрутов интегрированного архива. Идентификаторы встреч — положительные целые числа. Прежний Go-сервис сохраняет SQLite и файлы.

| Метод | Маршрут | Результат |
|---|---|---|
| GET | /api/meetings | До 50 встреч со статусом обработки, следующая выборка через `offset` |
| POST | /api/meetings/upload | Multipart `file`, до 200 МБ, ответ 200 с ID и статусом |
| GET | /api/meetings/{id} | Карточка, сегменты с таймкодами и протокол, если готов |
| POST | /api/meetings/{id}/reprocess | Повторная обработка имеющейся записи |
| GET | /api/meetings/{id}/export | Вложение Markdown или JSON, задаётся `format` |
| DELETE | /api/meetings/{id} | 204 после удаления, 202 при ожидающей очистке аудио, 409 во время обработки |
