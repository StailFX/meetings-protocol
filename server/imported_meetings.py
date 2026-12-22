"""Immutable meeting revisions shared by intake, protocol and evidence views."""

import json
import math
from datetime import date
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from contextlib import closing
from datetime import datetime, timezone
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator


# ECMAScript String.trim() defines Glossa word joining in normalizer version 1.
JS_SPACE = (
    "\t\n\v\f\r \xa0\u1680"
    + "".join(chr(n) for n in range(0x2000, 0x200B))
    + "\u2028\u2029\u202f\u205f\u3000\ufeff"
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


Short = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)
]
Index = Annotated[int, Field(ge=0, le=2**53 - 1)]


class Word(StrictModel):
    raw: str = Field(min_length=1)
    startMs: Index
    endMs: Index
    confidence: float | None = Field(ge=0, le=1)


class Segment(StrictModel):
    id: Short
    ordinal: Index
    rawText: str = Field(min_length=1)
    speakerId: Short | None
    speakerLabel: str | None = Field(default=None, max_length=100)
    startMs: Index | None
    endMs: Index | None
    firstWord: Index | None = None
    endWordExclusive: Index | None = None
    sourceStart: Index | None = None
    sourceEnd: Index | None = None


class Transcript(StrictModel):
    schemaVersion: Literal[1]
    normalizerVersion: Literal[1]
    sourceKind: Literal["text", "txt", "glossa-json", "asr-json"]
    # asr-json: words timed by the Replica ASR service from the start of the audio file.
    timingOrigin: Literal["unknown", "audio-start"] | None
    original: str = Field(min_length=1, max_length=2 * 1024 * 1024)
    words: list[Word] = Field(max_length=100_000)
    segments: list[Segment] = Field(min_length=1, max_length=20_000)

    @model_validator(mode="after")
    def check_ranges(self):
        if len(self.original.encode("utf-8")) > 2 * 1024 * 1024:
            raise ValueError("Исходник превышает 2 МиБ.")
        if any(
            s.ordinal != i or not s.rawText.strip(JS_SPACE)
            for i, s in enumerate(self.segments)
        ):
            raise ValueError("Нарушена последовательность реплик.")
        if self.sourceKind in ("glossa-json", "asr-json"):
            self.check_glossa()
        else:
            if self.words or self.timingOrigin is not None:
                raise ValueError("В текстовом источнике отсутствуют таймкоды.")
            original = self.original.encode("utf-16-le")
            last = 0
            for s in self.segments:
                if (
                    s.sourceStart is None
                    or s.sourceEnd is None
                    or not last <= s.sourceStart < s.sourceEnd <= len(original) // 2
                    or original[2 * s.sourceStart : 2 * s.sourceEnd]
                    != s.rawText.encode("utf-16-le")
                    or any(
                        x is not None
                        for x in (s.startMs, s.endMs, s.firstWord, s.endWordExclusive)
                    )
                ):
                    raise ValueError(
                        "Реплика не соответствует диапазону исходного текста."
                    )
                last = s.sourceEnd
        return self

    def check_glossa(self):
        original = json.loads(self.original.removeprefix("\ufeff"))
        raw_words = original.get("words") if isinstance(original, dict) else None
        if (
            not isinstance(raw_words, list)
            or not self.words
            or len(raw_words) != len(self.words)
            or self.timingOrigin
            != ("audio-start" if self.sourceKind == "asr-json" else "unknown")
        ):
            raise ValueError("Число слов не совпадает с исходником Glossa.")
        previous = 0
        for word, raw in zip(self.words, raw_words):
            if not isinstance(raw, dict):
                raise ValueError("Недопустимое слово Glossa.")
            start, end = raw.get("start"), raw.get("end")
            if (
                not all(
                    type(t) in (int, float) and 0 <= t <= (2**53 - 1) / 1000
                    for t in (start, end)
                )
                or start < previous
                or end < start
                or not word.raw.strip(JS_SPACE)
                or word.raw != raw.get("word")
                or word.confidence != raw.get("confidence")
                or (word.startMs, word.endMs) != (round_ms(start), round_ms(end))
            ):
                raise ValueError("Слово не соответствует исходнику Glossa.")
            previous = start
        cursor = 0
        for s in self.segments:
            end = s.endWordExclusive
            if (
                s.firstWord != cursor
                or end is None
                or not cursor < end <= len(self.words)
                or s.sourceStart is not None
                or s.sourceEnd is not None
            ):
                raise ValueError("Недопустимый диапазон слов.")
            words = self.words[cursor:end]
            if (s.startMs, s.endMs) != (
                words[0].startMs,
                max(w.endMs for w in words),
            ) or s.rawText != " ".join(w.raw.strip(JS_SPACE) for w in words):
                raise ValueError("Реплика не соответствует словам Glossa.")
            cursor = end
        if cursor != len(self.words):
            raise ValueError("Часть слов не принадлежит репликам.")


def round_ms(seconds):
    value = seconds * 1000
    integral = math.floor(value)
    return integral + int(value - integral >= 0.5)


class MeetingImport(StrictModel):
    requestId: Short
    meetingId: Short | None = None
    expectedRevision: int | None = Field(default=None, ge=1)
    title: str = Field(min_length=1, max_length=200)
    meetingDate: str
    timeZone: Short
    participants: list[Short] = Field(max_length=100)
    agendaId: Short | None = None
    transcript: Transcript

    @model_validator(mode="after")
    def check_metadata(self):
        if date.fromisoformat(self.meetingDate).isoformat() != self.meetingDate:
            raise ValueError("Укажите дату в формате ГГГГ-ММ-ДД.")
        try:
            ZoneInfo(self.timeZone)
        except (ValueError, ZoneInfoNotFoundError):
            raise ValueError("Неизвестный часовой пояс.") from None
        if (self.meetingId is None) != (self.expectedRevision is None):
            raise ValueError("Укажите версию редактируемой встречи.")
        if not self.title.strip():
            raise ValueError("Проверьте название и участников встречи.")
        by_key: dict[str, str] = {}
        deduped: list[str] = []
        for participant in self.participants:
            key = participant.strip().casefold()
            if key not in by_key:
                by_key[key] = participant
                deduped.append(participant)
        self.participants = deduped
        for segment in self.transcript.segments:
            if segment.speakerId is not None:
                canonical = by_key.get(segment.speakerId.strip().casefold())
                if canonical is None:
                    raise ValueError("Проверьте название и участников встречи.")
                segment.speakerId = canonical
        return self


class MeetingMetadataPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=200)
    meetingDate: str | None = None
    timeZone: Short | None = None
    participants: list[Short] | None = Field(default=None, max_length=100)
    agendaId: Short | None = None
    archived: bool | None = None

    @model_validator(mode="after")
    def check_patch(self):
        if self.title is not None:
            self.title = self.title.strip()
            if not self.title:
                raise ValueError("Укажите название встречи.")
        if self.meetingDate is not None:
            if date.fromisoformat(self.meetingDate).isoformat() != self.meetingDate:
                raise ValueError("Укажите дату в формате ГГГГ-ММ-ДД.")
        if self.timeZone is not None:
            try:
                ZoneInfo(self.timeZone)
            except (ValueError, ZoneInfoNotFoundError):
                raise ValueError("Неизвестный часовой пояс.") from None
        if self.participants is not None:
            seen: set[str] = set()
            deduped: list[str] = []
            for participant in self.participants:
                key = participant.strip().casefold()
                if key and key not in seen:
                    seen.add(key)
                    deduped.append(participant.strip())
            self.participants = deduped
        return self


SCHEMA = """
CREATE TABLE IF NOT EXISTS imported_revisions(
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, meeting_id TEXT NOT NULL,
    revision INTEGER NOT NULL, summary TEXT NOT NULL, data TEXT NOT NULL,
    UNIQUE (owner,meeting_id,revision)
)
"""


def find_revision(store, db, owner, meeting_id, revision_id=None):
    query = "SELECT data FROM imported_revisions WHERE owner=? AND meeting_id=?"
    params = (owner, meeting_id)
    if revision_id is not None:
        query += " AND id=?"
        params += (revision_id,)
    row = store.execute(
        db, query + " ORDER BY revision DESC LIMIT 1", params
    ).fetchone()
    return json.loads(row[0]) if row else None


def _latest_runs_by_meeting(store, db, owner):
    rows = store.execute(db, "SELECT data FROM runs WHERE owner=?", (owner,)).fetchall()
    by_meeting: dict[str, list[dict]] = {}
    for (raw,) in rows:
        run = json.loads(raw)
        mid = run.get("meetingId")
        if not mid:
            continue
        actions = [a for a in run.get("actions", []) if not a.get("dismissed")]
        published_count = sum(1 for a in actions if a.get("taskId"))
        info = {
            "runId": run["runId"],
            "phase": run.get("phase", "review"),
            "actionCount": len(actions),
            "publishedCount": published_count,
            "sourceRevisionId": run.get("sourceRevisionId"),
            "_sortKey": (
                run.get("updatedAt") or "",
                run.get("createdAt") or "",
                run.get("meetingDate") or "",
                int(run.get("revision") or 0),
                run.get("runId") or "",
            ),
        }
        by_meeting.setdefault(mid, []).append(info)
    return by_meeting


def _pick_latest_run(candidates, source_revision_id):
    if not candidates:
        return None

    def _sort_key(item):
        if "_sortKey" in item:
            return item["_sortKey"]
        return (
            item.get("updatedAt") or "",
            item.get("createdAt") or "",
            item.get("meetingDate") or "",
            int(item.get("revision") or 0),
            item.get("runId") or "",
        )

    ordered = sorted(candidates, key=_sort_key)
    chosen = None
    for item in reversed(ordered):
        if item.get("sourceRevisionId") == source_revision_id:
            chosen = item
            break
    if chosen is None:
        chosen = ordered[-1]
    return {k: v for k, v in chosen.items() if k != "_sortKey"}


def get_meeting(store, owner, meeting_id, revision_id=None):
    from .store import FlowError

    with closing(store.connect()) as db:
        saved = find_revision(store, db, owner, meeting_id, revision_id)
        if not saved:
            raise FlowError(404, "Встреча или редакция не найдена.")
        runs_map = _latest_runs_by_meeting(store, db, owner)
        latest_run = _pick_latest_run(runs_map.get(meeting_id), saved.get("sourceRevisionId"))
        if latest_run is not None:
            saved = dict(saved, latestRun=latest_run)
    return saved


def list_meetings(store, owner):
    with closing(store.connect()) as db:
        result = store.execute(
            db,
            """
            SELECT r.summary FROM imported_revisions r WHERE r.owner=? AND NOT EXISTS (
                SELECT 1 FROM imported_revisions n WHERE n.owner=r.owner AND n.meeting_id=r.meeting_id
                AND n.revision>r.revision)
            """,
            (owner,),
        )
        summaries = [json.loads(row[0]) for row in result]
        runs_map = _latest_runs_by_meeting(store, db, owner)
    enriched = []
    for item in summaries:
        latest_run = _pick_latest_run(runs_map.get(item["id"]), item.get("sourceRevisionId"))
        if latest_run is not None:
            item = dict(item, latestRun=latest_run)
        enriched.append(item)
    return sorted(
        enriched, key=lambda row: (row["updatedAt"], row["id"]), reverse=True
    )


def update_meeting_metadata(store, owner, meeting_id, patch: MeetingMetadataPatch):
    from .store import FlowError, encode

    changes = patch.model_dump(exclude_unset=True)
    with store.transaction(owner) as db:
        row = store.execute(
            db,
            "SELECT id, summary, data FROM imported_revisions WHERE owner=? AND meeting_id=? "
            "ORDER BY revision DESC LIMIT 1",
            (owner, meeting_id),
        ).fetchone()
        if not row:
            raise FlowError(404, "Встреча не найдена.")
        rev_id, raw_summary, raw_data = row
        summary = json.loads(raw_summary)
        data = json.loads(raw_data)
        now = datetime.now(timezone.utc).isoformat()
        for field in ("title", "meetingDate", "timeZone", "participants", "agendaId", "archived"):
            if field not in changes:
                continue
            value = changes[field]
            if field == "archived" and not value:
                summary.pop("archived", None)
                data.pop("archived", None)
            elif field == "agendaId" and value is None:
                summary.pop("agendaId", None)
                data.pop("agendaId", None)
            else:
                summary[field] = value
                data[field] = value
        summary["updatedAt"] = now
        data["updatedAt"] = now
        store.execute(
            db,
            "UPDATE imported_revisions SET summary=?, data=? WHERE id=? AND owner=?",
            (encode(summary), encode(data), rev_id, owner),
        )
        # Keep linked draft runs in sync with edited title/date/timeZone/participants.
        run_rows = store.execute(db, "SELECT id, data FROM runs WHERE owner=?", (owner,)).fetchall()
        for run_id, raw_run in run_rows:
            run = json.loads(raw_run)
            if run.get("meetingId") != meeting_id:
                continue
            touched = False
            if "title" in changes:
                run["meetingTitle"] = changes["title"]
                touched = True
            if "meetingDate" in changes:
                run["meetingDate"] = changes["meetingDate"]
                touched = True
            if "timeZone" in changes:
                run["timeZone"] = changes["timeZone"]
                touched = True
            if "participants" in changes:
                run["participants"] = changes["participants"]
                touched = True
            if touched:
                store.execute(
                    db, "UPDATE runs SET data=? WHERE id=? AND owner=?", (encode(run), run_id, owner)
                )
        runs_map = _latest_runs_by_meeting(store, db, owner)
        latest_run = _pick_latest_run(runs_map.get(meeting_id), data.get("sourceRevisionId"))
        if latest_run is not None:
            data = dict(data, latestRun=latest_run)
        return data


def delete_meeting(store, owner, meeting_id):
    from .store import FlowError

    with store.transaction(owner) as db:
        exists = store.execute(
            db,
            "SELECT 1 FROM imported_revisions WHERE owner=? AND meeting_id=? LIMIT 1",
            (owner, meeting_id),
        ).fetchone()
        if not exists:
            raise FlowError(404, "Встреча не найдена.")
        run_rows = store.execute(db, "SELECT id, data FROM runs WHERE owner=?", (owner,)).fetchall()
        linked_run_ids = {
            run_id for run_id, raw in run_rows if json.loads(raw).get("meetingId") == meeting_id
        }
        task_rows = store.execute(
            db, "SELECT run_id, data FROM tasks WHERE owner=?", (owner,)
        ).fetchall()
        for task_run_id, raw_task in task_rows:
            task = json.loads(raw_task)
            if task.get("meetingId") == meeting_id or (task_run_id and task_run_id in linked_run_ids):
                raise FlowError(
                    409,
                    "У встречи есть опубликованные поручения — её можно перенести в архив, но нельзя удалить.",
                    code="meeting_has_tasks",
                )
        questions = store.execute(db, "SELECT data FROM questions WHERE owner=?", (owner,))
        if any(json.loads(row[0]).get("meetingId") == meeting_id for row in questions):
            raise FlowError(
                409,
                "У встречи есть связанные вопросы. Вместо удаления перенесите её в архив.",
                code="meeting_has_questions",
            )
        store.execute(
            db,
            "DELETE FROM imported_revisions WHERE owner=? AND meeting_id=?",
            (owner, meeting_id),
        )
        for run_id in linked_run_ids:
            store.execute(db, "DELETE FROM runs WHERE owner=? AND id=?", (owner, run_id))
    return {"deleted": True, "meetingId": meeting_id}


def save_meeting(store, owner, cmd):
    from .store import FlowError, encode, uid

    body = cmd.model_dump(exclude_unset=True)
    with store.transaction(owner) as db:
        fingerprint, previous = store.receipt(db, owner, body, "import-meeting")
        if previous is not None:
            return find_revision(
                store, db, owner, previous["meetingId"], previous["sourceRevisionId"]
            )
        mid = cmd.meetingId or uid()
        latest = find_revision(store, db, owner, mid) if cmd.meetingId else None
        if cmd.meetingId and not latest:
            raise FlowError(404, "Встреча не найдена.")
        if latest and cmd.expectedRevision != latest["revision"]:
            raise FlowError(409, "Встреча изменилась. Откройте актуальную редакцию.")
        now = datetime.now(timezone.utc).isoformat()
        rid = uid()
        metadata = {
            k: body[k] for k in ("title", "meetingDate", "timeZone", "participants")
        }
        summary = dict(
            metadata,
            id=mid,
            sourceRevisionId=rid,
            createdAt=latest["createdAt"] if latest else now,
            updatedAt=now,
            revision=latest["revision"] + 1 if latest else 1,
        )
        agenda_id = body.get("agendaId") if "agendaId" in body else (latest.get("agendaId") if latest else None)
        if agenda_id:
            summary["agendaId"] = agenda_id
        if latest and latest.get("archived"):
            summary["archived"] = True
        transcript = body["transcript"]
        for i, seg in enumerate(transcript["segments"], 1):
            seg["id"] = f"{rid}:s{i}"
        saved = dict(summary, transcript=transcript)
        summary["segmentCount"] = len(transcript["segments"])
        store.execute(
            db,
            "INSERT INTO imported_revisions VALUES (?,?,?,?,?,?)",
            (rid, owner, mid, saved["revision"], encode(summary), encode(saved)),
        )
        store.execute(
            db,
            "INSERT INTO receipts VALUES(?,?,?,?,NULL,NULL)",
            (
                owner,
                store.request_key(cmd.requestId),
                fingerprint,
                encode(dict(meetingId=mid, sourceRevisionId=rid)),
            ),
        )
        return saved


def source_segments(saved):
    return [
        {
            "id": s["id"],
            "text": s["rawText"],
            "speaker": s.get("speakerId"),
            "startMs": s.get("startMs"),
            "endMs": s.get("endMs"),
        }
        for s in saved["transcript"]["segments"]
    ]
