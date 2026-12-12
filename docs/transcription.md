# Аудио встречи

В каталоге deploy подготовьте папки audio и asr-work с правом записи для UID 10001.
В models положите веса v4_rnnt.ckpt и файлы v4_rnnt_raw_tokenizer.model,
v4_rnnt_e2e_tokenizer.model. Сборка и запуск из каталога deploy

```sh
docker compose --profile audio up -d --build asr
```

Для API задайте REPLICA_ASR_URL=http://asr:8000 и перезапустите api после
установки server/requirements.txt. Без адреса загрузка возвращает 503.
Внешний прокси должен пропускать multipart до 101 MiB на /api/transcriptions.
Воркер слушает только во внутренней сети speech. Проверка готовности через
GET http://asr:8000/health из api, ожидается modelLoaded=true.

В командном режиме владелец и руководитель загружают файл до 100 MiB
и 3 часов через POST /api/transcriptions (поле file). GET по /api/transcriptions/{id}
возвращает состояние и результат. DELETE отменяет задание. POST по
/api/transcriptions/{id}/import принимает title, meetingDate, timeZone,
participants и необязательные speakerMap и textMap с ключами по id реплик.
Правка текста сохраняет границы реплики, детализация по словам остаётся
у неизменённых реплик. После импорта аудиофайл удаляется.
