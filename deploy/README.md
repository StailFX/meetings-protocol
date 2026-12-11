# Стенд «Реплики»

Compose запускает отдельные FastAPI и PostgreSQL. API и собранный интерфейс слушают `127.0.0.1:18787` на сервере. PostgreSQL доступен внутри сети проекта `replica`. На `69.8.143.35` внешний доступ идёт через отдельный виртуальный хост Nginx с HTTPS, HTTP Basic и ограничением частоты запросов. [Редактор](https://replica.readmepls.ru/) · [Доска](https://replica.readmepls.ru/board/).

В каталоге развёртывания находятся `compose.yaml` и `release/`. В `release/` положите пакет `server/`, `deploy/stage.py` под именем `stage.py` и сертификат доверия GigaChat под именем `ca.crt`. Соберите `index.html` протокола и доски через Vite с отдельным конфигом `export default { base: './' }`. Установите `VITE_BOARD_URL=/board/` при сборке редактора и `VITE_PROTOCOL_URL=/` при сборке доски. Разместите сборки в `release/site/` и `release/site/board/` соответственно.

Создайте на сервере `.env` с правами `0600` и `REPLICA_PG_PASSWORD` в виде случайной шестнадцатеричной строки. При публикации за внешним HTTPS reverse proxy (Nginx) дополнительно укажите `REPLICA_ALLOWED_HOSTS=<ваш-домен>` и `REPLICA_SECURE_COOKIES=1`. Установите зависимости в отдельный volume и запустите сервисы.

```sh
docker compose --profile setup run --rm deps
docker compose up -d --wait db api
curl --fail http://127.0.0.1:18787/api/health
```

Для живого режима укажите `GIGACHAT_CREDENTIALS` в `.env` на сервере. Текущий пилот хранит встречи в пределах сессии браузера. Для общего доступа участников к одной встрече потребуется авторизация приложения и модель командного членства.

`docker compose stop` останавливает сервисы только проекта `replica` и сохраняет данные. PostgreSQL хранит их в volume `replica_db`.
