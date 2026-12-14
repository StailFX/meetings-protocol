# Agent Platform v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade Replica into a 3-agent LangGraph platform with tier-aware parallel chunking, real-time SSE progress on protocol creation and meeting import, Follow-up Digest in `meetings-followup`, Agenda Copilot in `meetings-intake`, token usage telemetry, and an autonomous Golden Eval benchmark.

**Architecture:** One shared backend (`meetings-protocol/server/`) hosts all three LangGraph agents (`provider.py` + new `assistants.py`) behind a single process-wide concurrency gate (`GIGACHAT_MAX_CONCURRENCY`, auto `1` for `GIGACHAT_API_PERS` and `3` for `B2B/CORP`) and shared OAuth token cache. `POST /api/runs/stream` emits SSE events with `X-Accel-Buffering: no` over `fetch` (falling back to `POST /api/runs`), while `POST /api/followup/digest` and `POST /api/agendas/suggest` validate all DB references strictly and degrade gracefully to deterministic synthesis whenever `aiParse=false`, GigaChat fails, or assistant quota is exhausted. Three microfrontends (`meetings-protocol v1.6.0`, `meetings-followup v1.5.0`, `meetings-intake v1.5.0`) release independently while `les` and `meetings-board` stay on `1.4.1`.

**Tech Stack:** Python 3.12, FastAPI (`StreamingResponse`), LangGraph, Pydantic v2, `httpx`, SQLite + PostgreSQL, React 18, TypeScript, Emotion, Redux Toolkit, `@replica/ui 0.1.2`, Jest, Vite, BroJS.

**Spec:** [docs/superpowers/specs/2026-12-14-agent-platform-v2-design.md](../specs/2026-12-14-agent-platform-v2-design.md)

## Global Constraints

- Zero database schema changes or migrations (SQLite & PostgreSQL schemas untouched).
- Zero nginx config edits; SSE responses MUST set `Content-Type: text/event-stream`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, and 15s `: ping\n\n` heartbeats.
- All 3 frontend repos MUST pass `npm run guard:ui` (zero native form controls/buttons), `npm run typecheck`, `npm test`, and `npm run build:prod`, with zero horizontal overflow at `360px` and `1280px`.
- Zero vendor/model jargon (`GigaChat-Max`, `Europe/Moscow`, `PostgreSQL`, `IndexedDB`) in hero/assistant UI copy; never leak transcript text or credentials into errors or logs.
- Reuse existing `aiParse` feature flag across all apps (no new BroJS admin flags); disabling `aiParse` switches Digest & Agenda to deterministic `mode: "manual"` with zero GigaChat HTTP calls.
- All existing 135 server tests (including 55 PostgreSQL tests) and all existing frontend Jest suites MUST remain green.
- Python test runner on Mac: `/Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest ...`.

## Review Focus

1. **SSE error after headers sent:** When `POST /api/runs/stream` fails inside `store.start` (e.g., `422`, `425`, `429`, `503`), the stream MUST emit a structured `event: error` JSON frame with `status`/`code`/`detail` (never hang or leak tracebacks), and the client MUST clear/preserve `pendingKey`/`rejectedKey` identically to `POST /api/runs`. (Pinned in Tasks 2 & 4.)
2. **Stale/hallucinated refs in Digest & Agenda:** When GigaChat returns a `task`/`question` ID that does not exist, belongs to a `done`/`closed` item, or duplicates an `excludeRefs` item, `assistants.py` MUST reject/repair it or fall back deterministically — never emit invalid refs or duplicate sources. (Pinned in Task 3.)
3. **Agenda budget overflow & tight remaining budget:** When `budgetMinutes` is small (e.g., `10` min) or existing agenda items leave `< 5` min remaining, `suggest_agenda` MUST enforce `minutes >= 2` and `sum(minutes) <= budgetMinutes`, and `AgendaScreen` MUST show a clear inline hint without overflowing or auto-saving. (Pinned in Tasks 3 & 6.)
4. **Concurrent GigaChat 429 protection on `GIGACHAT_API_PERS`:** When two calls overlap (multi-chunk protocol or protocol + digest), `gigachat_slot()` MUST serialize them under `GIGACHAT_API_PERS` (`max_concurrency=1`) and retry transient `HTTP 429` once with bounded jitter; when `GIGACHAT_MAX_CONCURRENCY=3`, multi-chunk runs MUST execute concurrently and preserve original chunk ordering. (Pinned in Task 1.)
5. **Cross-app `aiParse=false` and scope reset in Follow-up:** Toggling `?ff_aiParse=0` (or unchecking `aiParse` in BroJS) MUST force `mode: "manual"` in both Follow-up Digest and Agenda Copilot (0 GigaChat calls), and changing `Область сводки` in `meetings-followup` MUST clear any previously generated digest from another scope. (Pinned in Tasks 5 & 6.)

---

### Task 1: Tier-Aware Parallel Chunking, Shared Concurrency Gate, Progress Events & Token Telemetry

**Files:**
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/provider.py`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/test_provider.py`

**Interfaces:**
- Produces (in `server/provider.py`):
  - `gigachat_max_concurrency() -> int` (reads `GIGACHAT_MAX_CONCURRENCY` 1..10; else `3` if `GIGACHAT_SCOPE` in `("GIGACHAT_API_B2B", "GIGACHAT_API_CORP")` else `1`)
  - `gigachat_slot() -> ContextManager[None]` (shared process-wide semaphore sized by `gigachat_max_concurrency()`, reusable by `server/assistants.py`)
  - `_extract_usage(response: dict) -> dict[str, int] | None` (extracts `{"prompt": int, "completion": int, "total": int}` from `response.get("usage")`)
  - `call_gigachat(client, messages, *, model=None, temperature=0.1, max_tokens=4096) -> tuple[str, dict[str, int] | None]` (handles OAuth cache, 401 refresh, `gigachat_slot()`, single 429 jitter retry controlled by `_RETRY_429_DELAY`, finish_reason check)
  - `analyze(segments, meeting_date, time_zone, participants, existing_tasks=None, on_progress=None) -> dict` (emits `plan`, `chunk_start`, `chunk_repair`, `chunk_done`, `finalize` to `on_progress`; populates optional `agentMeta["tokens"]`)

- [ ] **Step 1: Write failing tests in `server/test_provider.py`**

Add tests to `ProviderTests`:
- `test_tier_aware_concurrency_defaults_and_override`: asserts `gigachat_max_concurrency()` is `1` when unset/`GIGACHAT_API_PERS`, `3` when `GIGACHAT_API_B2B` or `GIGACHAT_API_CORP`, and honors `GIGACHAT_MAX_CONCURRENCY=4`.
- `test_429_transient_retry_and_token_usage_aggregation`: mocks first completion returning `429`, second returning `200` with `"usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165}` (with `_RETRY_429_DELAY = 0`); asserts `analyze()` succeeds, `agentMeta["tokens"] == {"prompt": 120, "completion": 45, "total": 165}`, and two consecutive `429`s still raise `ProviderError(..., code="provider_quota")`.
- `test_parallel_chunks_order_dedupe_and_progress_events`: with `GIGACHAT_MAX_CONCURRENCY=3`, 75 segments (2 chunks) where chunk 1 intentionally sleeps 40ms longer than chunk 2; asserts wall-clock concurrency (`max_in_flight >= 2`), output actions preserve deterministic chunk order `["s1", "s60", "s75"]`, `agentMeta["tokens"]["total"]` sums both chunks, and `on_progress` receives `plan`, `chunk_start`, `chunk_done`, `finalize`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest server/test_provider.py`
Expected: FAIL / ERROR (`AttributeError: module 'server.provider' has no attribute 'gigachat_max_concurrency'`, unexpected keyword `on_progress`).

- [ ] **Step 3: Implement shared concurrency gate, `call_gigachat`, parallel chunking, `on_progress`, and token aggregation in `server/provider.py`**

- Extract `gigachat_max_concurrency()`, `gigachat_slot()`, `_extract_usage(response)`, and `call_gigachat(...)` (wrapping OAuth cache + single 401 refresh + single 429 backoff retry via `_RETRY_429_DELAY = (1.2, 2.0)` + `gigachat_slot()`).
- Keep `analyze(..., on_progress=None)` opening one thread-safe `httpx.Client` pool (`httpx.Limits(max_connections=12, max_keepalive_connections=6)`), emitting progress events cleanly via an `on_progress` `ContextVar` (keeping `GraphState` pure/serializable).
- In `_graph()`: route `plan_chunks` conditionally to `process_chunks_parallel` when `len(chunks) > 1 and concurrency > 1`, otherwise run the existing cyclic `extract_chunk → validate_chunk → (prepare_repair | next_chunk | finalize)` path (emitting `chunk_start`/`chunk_repair`/`chunk_done` on both paths).
- Aggregate `usage` tokens into `agentMeta["tokens"]` only when at least one response returned integer token counts.

- [ ] **Step 4: Run server unit tests to verify PASS**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest discover -s server -p 'test_*.py'`
Expected: ALL non-Postgres tests PASS (0 failures, 0 errors).

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-protocol
git add server/provider.py server/test_provider.py
git commit -m "feat(agent): add tier-aware parallel chunking, shared 429 gate, progress callbacks, and token telemetry"
```

---

### Task 2: `POST /api/runs/stream` SSE Endpoint & Compose Env Exposure

**Files:**
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/app.py`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/deploy/compose.yaml`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/test_provider.py`

**Interfaces:**
- Consumes: `provider.analyze(..., on_progress=...)` from Task 1.
- Produces:
  - `POST /api/runs/stream` accepting `Start` (`writers` auth, same CORS/origin/idempotency/quota as `POST /api/runs`) returning `text/event-stream` with headers `Cache-Control: no-store`, `X-Accel-Buffering: no`, and SSE events:
    - `event: progress` → `{"stage": "plan"|"chunk_start"|"chunk_repair"|"chunk_done"|"finalize"|"manual", ...}`
    - `event: complete` → full `Run` JSON object
    - `event: error` → `{"status": int, "code": str, "detail": str, "fields"?: dict, "retryAfter"?: int}`
  - `deploy/compose.yaml` exposing `GIGACHAT_SCOPE`, `GIGACHAT_MODEL`, `GIGACHAT_MAX_CONCURRENCY`, `REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR`.

- [ ] **Step 1: Write failing SSE tests in `server/test_provider.py`**

Add tests:
- `test_runs_stream_emits_progress_and_complete_with_sse_headers`: POST `/api/runs/stream` with `mode="live"` (mocked GigaChat); asserts HTTP 200, `content-type` starts with `text/event-stream`, `x-accel-buffering == "no"`, `cache-control == "no-store"`, parsed SSE frames include `progress` (`plan`, `chunk_start`, `chunk_done`, `finalize`) and final `complete` matching `GET /api/runs/{runId}`, plus idempotent replay with same `requestId` returns `complete` without re-calling GigaChat.
- `test_runs_stream_emits_safe_error_frame_and_refunds_quota_on_provider_failure`: POST `/api/runs/stream` when `provider.analyze` raises `ProviderError(..., "provider_timeout")` with `REPLICA_MAX_LIVE_RUNS_PER_HOUR="1"`; asserts SSE `error` frame has `status == 504`, `code == "provider_timeout"`, contains no transcript/traceback, and quota slot is refunded so next live request succeeds.
- `test_runs_stream_supports_imported_meeting_id_and_source_revision`: saves a meeting via `POST /api/meetings`, calls `POST /api/runs/stream` with `meetingId` + `sourceRevisionId`, asserts `complete` run matches saved meeting revision.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest server/test_provider.py`
Expected: FAIL (`404 Not Found` on `/api/runs/stream`).

- [ ] **Step 3: Implement `POST /api/runs/stream` in `server/app.py` and update `deploy/compose.yaml`**

- Extract shared `build_run(..., on_progress=None)` passing `on_progress` into `analyze(...)`.
- Add `@app.post("/api/runs/stream") async def start_stream(command: Start, member: Member = writers):` validating `meetingId`/`sourceRevisionId` and loading `saved` before streaming, running `store.start` inside `asyncio.get_running_loop().run_in_executor(None, ...)`, forwarding events through an `asyncio.Queue` with 15s heartbeat `: ping\n\n`, and formatting `progress`/`complete`/`error` SSE frames cleanly (logging unexpected exceptions without leaking user data).
- Add `GIGACHAT_SCOPE`, `GIGACHAT_MODEL`, `GIGACHAT_MAX_CONCURRENCY`, and `REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR` pass-throughs to `deploy/compose.yaml`.

- [ ] **Step 4: Run server tests to verify PASS**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest discover -s server -p 'test_*.py'`
Expected: ALL non-Postgres tests PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-protocol
git add server/app.py deploy/compose.yaml server/test_provider.py
git commit -m "feat(api): add POST /api/runs/stream SSE progress endpoint and compose agent env vars"
```

---

### Task 3: Follow-up Digest & Agenda Copilot LangGraph Agents (`server/assistants.py` + API endpoints)

**Files:**
- Create: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/assistants.py`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/app.py`
- Create: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/test_assistants.py`

**Interfaces:**
- Consumes: `provider._client`, `provider.call_gigachat`, `provider.ProviderError` from Task 1; `store.list_items`, `store.list_runs`, `imports.list_meetings` in `server/app.py`.
- Produces:
  - `server/assistants.py`:
    - `generate_digest(tasks, questions, meeting_titles, *, meeting_id, as_of_date, mode="live") -> dict`
    - `suggest_agenda(tasks, questions, meeting_titles, *, budget_minutes, meeting_date, title="", mode="live", exclude_refs=None) -> dict`
  - `POST /api/followup/digest` (`readers` auth; body `{meetingId?: str|null, asOfDate: "YYYY-MM-DD", mode: "live"|"manual"}`) → `{scopeTitle, asOfDate, headline, highlights, risks, nextSteps, shareText, mode: "live"|"manual"|"fallback", fallbackReason?, agentMeta}`
  - `POST /api/agendas/suggest` (`writers` auth; body `{budgetMinutes: int (5..480), date: "YYYY-MM-DD", title?: str, mode: "live"|"manual", excludeRefs?: SourceRef[]}`) → `{title, items: [{title, lead, minutes, ref, reason}], mode: "live"|"manual"|"fallback", fallbackReason?, agentMeta}`
  - Assistant hourly quota helper using `REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR` (default `30` when unset; `"0"` disables cap); exhaustion falls back deterministically (`mode: "fallback"`) instead of HTTP 429.

- [ ] **Step 1: Write failing tests in `server/test_assistants.py`**

Include tests covering:
- `test_digest_live_verifies_refs_and_repairs_hallucinated_id`: first LLM output returns a fake task ID → graph repairs on turn 2 → succeeds with valid refs, `shareText`, `mode == "live"`, `agentMeta.repairs == 1`, `agentMeta.tokens`.
- `test_digest_manual_and_fallback_on_provider_error_never_fail`: `mode="manual"` makes 0 HTTP calls (`mode == "manual"`); `mode="live"` when GigaChat returns 503/timeout falls back gracefully to deterministic digest (`mode == "fallback"`, non-empty `fallbackReason`, valid real refs, clean `shareText`).
- `test_agenda_suggest_respects_budget_excludes_refs_and_normalizes_minutes`: verifies `sum(minutes) <= budgetMinutes`, every `minutes >= 2`, zero duplicate refs, excluded refs omitted, `done` tasks and `closed` questions rejected, tight budget (`10` min) still fits cleanly.
- `test_api_endpoints_permissions_and_assistant_quota_fallback`: in `REPLICA_AUTH="1"` team mode:
  - `viewer` CAN call `POST /api/followup/digest` (HTTP 200) and CANNOT call `POST /api/agendas/suggest` (HTTP 403).
  - `owner` CAN call both.
  - With `REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR="1"`, 1st live call returns `mode == "live"`, 2nd live call returns HTTP 200 with `mode == "fallback"` (does NOT return 429 and does NOT touch `REPLICA_MAX_LIVE_RUNS_PER_HOUR`).

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest server/test_assistants.py`
Expected: FAIL (`ModuleNotFoundError: No module named 'server.assistants'`).

- [ ] **Step 3: Implement `server/assistants.py` and wire endpoints into `server/app.py`**

- Implement `DIGEST_GRAPH` and `AGENDA_GRAPH` as cyclic LangGraph `StateGraph`s (`prepare → call_llm → verify → (repair | deterministic)`) with strict Pydantic schemas (`DigestOutput`, `AgendaSuggestionOutput`), Russian-only prompts with anti-injection rules, ref validation against real DB records, deterministic budget normalization (`minutes >= 2`, `sum <= budget_minutes`), and deterministic priority fallbacks (`rejected` > `overdue` > `open questions` > `pending` > `upcoming`).
- Wire `POST /api/followup/digest` (`readers`) and `POST /api/agendas/suggest` (`writers`) in `server/app.py` with `REPLICA_MAX_ASSISTANT_RUNS_PER_HOUR` default `30` (explicit `"0"` unlimited), quota refund on provider failure, and graceful fallback when quota is exceeded.

- [ ] **Step 4: Run all server tests to verify PASS**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest discover -s server -p 'test_*.py'`
Expected: ALL non-Postgres tests PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-protocol
git add server/assistants.py server/app.py server/test_assistants.py
git commit -m "feat(assistants): add Follow-up Digest and Agenda Copilot LangGraph agents and API endpoints"
```

---

### Task 4: SSE Live Progress UI in `meetings-protocol` (`v1.6.0`)

**Files:**
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/src/protocolApi.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/src/LiveProtocol.tsx`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-protocol/src/styled.tsx`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-protocol/tests/live.test.js`

**Interfaces:**
- Consumes: `POST /api/runs/stream` SSE protocol from Task 2.
- Produces:
  - `RunProgressEvent` type & `mutateStream(path, body, onProgress)` in `src/protocolApi.ts` (saves `pendingKey` with `path: '/runs'`, streams `/runs/stream`, falls back to `mutate('/runs', body)` on 404/405 or missing `response.body`, maps SSE `error` frames into `ApiError` preserving `rejectedKey` rules).
  - Live Russian stage status + `@replica/ui` `ProgressBar` in `LiveProtocol.tsx`.

- [ ] **Step 1: Write failing Jest tests in `tests/live.test.js`**

Add tests:
- `streams live progress events from /api/runs/stream and renders progress steps before opening the run`: mocks `fetch` returning a `ReadableStream` with SSE frames `plan` (chunks: 2), `chunk_start` (1/2), `chunk_repair` (1/2), `chunk_done` (1/2), `finalize`, `complete` (`base` run); asserts intermediate Russian status labels and `progressbar` appear without vendor jargon and final run opens cleanly.
- `falls back to POST /api/runs when /api/runs/stream returns 404 and preserves input on SSE error frame`: tests both 404 fallback and an SSE `event: error` frame (`status: 503, code: "provider_timeout"`), asserting transcript input is preserved in `rejectedKey` and user-safe error banner renders.

- [ ] **Step 2: Run Jest to verify new tests fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && npm test`
Expected: FAIL on the 2 new streaming tests.

- [ ] **Step 3: Implement SSE streaming reader and live `ProgressBar` in `protocolApi.ts`, `styled.tsx`, and `LiveProtocol.tsx`**

- Use `@replica/ui` `ProgressBar` (passes `replica-ui-guard`).
- Ensure zero raw `GigaChat` jargon in progress status labels (while keeping existing `timeout preserves input...` test expectation on initial start hint untouched!).

- [ ] **Step 4: Run full frontend checks**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && npm run typecheck && npm test && npm run build:prod`
Expected: `replica-ui-guard` OK, 0 TS errors, ALL Jest tests PASS, `vite build` succeeds.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-protocol
git add src/protocolApi.ts src/LiveProtocol.tsx src/styled.tsx tests/live.test.js
git commit -m "feat(ui): stream live protocol extraction progress via SSE with ProgressBar and /runs fallback"
```

---

### Task 5: Follow-up Digest UI & `aiParse` Toggle in `meetings-followup` (`v1.5.0`)

**Files:**
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/brojsRuntime.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/entry.tsx`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/standData.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/followup.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/Screen.tsx`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-summary/src/Screen.styles.ts`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-summary/tests/` (existing test suite)

**Interfaces:**
- Consumes: `POST /api/followup/digest` from Task 3; `context.flags.aiParse` forwarded by `meetings-intake/src/Shell.tsx`.
- Produces:
  - `FollowupDigest` type, `buildLocalDigest(followup, scopeTitle, asOfDate)` in `src/followup.ts` (for demo/sandbox offline fallback), and `requestFollowupDigest(...)` in `src/standData.ts`.
  - `aiParseEnabled` flag resolution in `brojsRuntime.ts` + `entry.tsx` (supports `context.flags.aiParse`, BroJS `getFeatures('meetings-followup')`, and `?ff_aiParse=0|1`).
  - «Дайджест для отправки» card in `Screen.tsx` using `@replica/ui` `Button`, clickable verified links, clipboard copy button, and auto-reset on scope change.

- [ ] **Step 1: Inspect existing `dev14-summary/tests/` and add failing Jest tests**

Add tests covering:
- Generating a live digest in stand/embedded mode (`POST /api/followup/digest` with `mode: 'live'`), rendering headline, risks, next steps, clickable task link, and copying `shareText` to clipboard.
- When `aiParseEnabled=false` (or `?ff_aiParse=0`), sends `mode: 'manual'` and displays clean Russian notice without vendor jargon.
- Changing `Область сводки` resets the displayed digest from the previous scope.
- In demo/sandbox mode (no live API), builds deterministic digest locally with 0 `fetch` calls.

- [ ] **Step 2: Run Jest to verify new tests fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-summary && npm test`
Expected: FAIL on the new digest tests.

- [ ] **Step 3: Implement Follow-up Digest & `aiParse` wiring across `dev14-summary/src/`**

- All buttons/controls strictly use `@replica/ui` (`Button`, `ButtonBase`) so `replica-ui-guard` passes cleanly.
- Mobile-responsive styles (`360px` zero overflow, `overflow-wrap: anywhere`).

- [ ] **Step 4: Run full frontend checks**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-summary && npm run typecheck && npm test && npm run build:prod`
Expected: `replica-ui-guard` OK, 0 TS errors, ALL Jest tests PASS, `vite build` succeeds.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-summary
git add src/ tests/
git commit -m "feat(followup): add Follow-up Digest card with AI/manual toggle, verified links, and chat copy"
```

---

### Task 6: Agenda Copilot UI & Meeting Import SSE Progress in `meetings-intake` (`v1.5.0`)

**Files:**
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/apiClient.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/sandboxServices.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/Shell.tsx`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/AgendaScreen.tsx`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/meetingApi.ts`
- Modify: `/Users/stailfx/Desktop/web/releases/dev14-home/src/MeetingImportScreen.tsx`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-home/tests/` (agenda + meeting import tests)

**Interfaces:**
- Consumes: `POST /api/agendas/suggest` (Task 3) and `POST /api/runs/stream` (Task 2).
- Produces:
  - `services.suggestAgenda(command)` in `apiClient.ts` (calling `POST /api/agendas/suggest`) and deterministic local `suggestAgenda` in `sandboxServices.ts`.
  - `host.aiParseEnabled` passed from `Shell.tsx` to `AgendaScreen.tsx`.
  - «Собрать черновик повестки» `@replica/ui` `Button` in `AgendaScreen.tsx` (fills title if empty, appends non-duplicate topics fitting remaining budget, shows transient per-item `reason`, shows clear hint if remaining budget `< 5`, never auto-saves).
  - Optional `onProgress` parameter on `meetingApi.ts::protocolHref(...)` using `POST /api/runs/stream` with fallback to `POST /api/runs`, wired to `@replica/ui` `ProgressBar` + live Russian stage status in `MeetingImportScreen.tsx`.

- [ ] **Step 1: Inspect existing agenda & meeting import tests in `dev14-home/tests/` and write failing Jest tests**

Add tests covering:
- `AgendaScreen`: clicking «Собрать черновик повестки» calls `services.suggestAgenda` with `mode: 'live'` (or `'manual'` when `aiParseEnabled=false`), populates topics with `ref`/`minutes`/`reason`, does NOT call `saveAgenda` automatically, handles remaining budget `< 5` cleanly without overflowing.
- `meetingApi.protocolHref` + `MeetingImportScreen`: consumes SSE `progress` + `complete` frames from `/api/runs/stream`, updates visible progress status, and transparently falls back to `/api/runs` on 404.

- [ ] **Step 2: Run Jest to verify new tests fail**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-home && npm test`
Expected: FAIL on the new Agenda Copilot and streaming import tests.

- [ ] **Step 3: Implement Agenda Copilot & Meeting Import SSE across `dev14-home/src/`**

- All buttons/progress bars strictly use `@replica/ui` (`Button`, `ProgressBar`) so `replica-ui-guard` passes with 0 violations.
- Mobile-safe wrapping at `360px`.

- [ ] **Step 4: Run full frontend checks**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-home && npm run typecheck && npm test && npm run build:prod`
Expected: `replica-ui-guard` OK, 0 TS errors, ALL Jest tests PASS, `vite build` succeeds.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-home
git add src/ tests/
git commit -m "feat(intake): add Agenda Copilot draft builder and SSE live progress for meeting imports"
```

---

### Task 7: Autonomous Golden Eval Dataset & Runner (`dev14-protocol`)

**Files:**
- Create: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/eval_dataset.json`
- Create: `/Users/stailfx/Desktop/web/releases/dev14-protocol/tools/eval_agent.py`
- Test: `/Users/stailfx/Desktop/web/releases/dev14-protocol/server/test_eval.py`

**Interfaces:**
- Consumes: `provider.analyze` from Task 1.
- Produces:
  - `server/eval_dataset.json`: 10 curated Russian evaluation scenarios (declensions, 1st-person commitments, calendar phrases, ambiguous deadlines, cancellations/conditionals, prompt-injection, open/done board duplicates, multi-action segment, speaker-only trap, 65-segment multi-chunk transcript).
  - `tools/eval_agent.py`: CLI runner (`python -B tools/eval_agent.py [--json] [--cases N]`) scoring Action Recall, Negative Precision (no hallucinated actions on canceled/conditional cases), Assignee Accuracy, DueDate Accuracy, Duplicate Detection Accuracy, Injection Resilience, Repair Rate, Avg Latency, and Total Tokens.

- [ ] **Step 1: Write failing unit test `server/test_eval.py`**

Asserts `server/eval_dataset.json` loads 10 valid cases with required fields and `tools/eval_agent.py::score_case` / `summarize_results` compute exact metrics on synthetic expected vs actual outputs (including negative cases and token sums).

- [ ] **Step 2: Run test to verify it fails**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest server/test_eval.py`
Expected: FAIL (`FileNotFoundError` / `ModuleNotFoundError`).

- [ ] **Step 3: Create `server/eval_dataset.json` and `tools/eval_agent.py`**

- Clean, zero extra dependencies (stdlib + `server.provider`).
- Safe logging: prints metrics & case IDs only, never dumps credentials.

- [ ] **Step 4: Run test to verify PASS**

Run: `cd /Users/stailfx/Desktop/web/releases/dev14-protocol && /Users/stailfx/Desktop/web/releases/v130-auth/.venv/bin/python -B -m unittest server/test_eval.py`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
cd /Users/stailfx/Desktop/web/releases/dev14-protocol
git add server/eval_dataset.json tools/eval_agent.py server/test_eval.py
git commit -m "feat(eval): add 10-case Russian Golden Eval dataset and GigaChat accuracy runner"
```

---

### Task 8: Full Verification (PostgreSQL + All Frontends), Release Tags, VPS Deploy, BroJS Rollout & Live Eval

**Files:**
- Modify: `package.json`, `package-lock.json`, `CHANGELOG.md` in:
  - `/Users/stailfx/Desktop/web/releases/dev14-protocol/` (`1.5.0 → 1.6.0`)
  - `/Users/stailfx/Desktop/web/releases/dev14-summary/` (`1.4.1 → 1.5.0`)
  - `/Users/stailfx/Desktop/web/releases/dev14-home/` (`1.4.1 → 1.5.0`)
- Modify: `/Users/stailfx/Desktop/web/.tasks/20261214-brojs-result.md` (append Section 9 with Agent Platform v2 rollout & live Golden Eval table).

- [ ] **Step 1: Run FULL Python server test suite against isolated PostgreSQL (0 skipped!)**

Start temp `/opt/homebrew/bin/initdb` + `pg_ctl` Unix-socket Postgres, run `REPLICA_TEST_POSTGRES_DSN=... python -B -m unittest discover -s server -p 'test_*.py'`.
Expected: ALL tests PASS with `0 skipped`.

- [ ] **Step 2: Bump versions, update `CHANGELOG.md`, re-verify all 3 frontends, tag & push**

- `dev14-protocol`: `v1.6.0` (commit `chore(release): prepare v1.6.0`, push `origin develop v1.6.0`).
- `dev14-summary`: `v1.5.0` (commit `chore(release): prepare v1.5.0`, push `origin develop v1.5.0`).
- `dev14-home`: `v1.5.0` (commit `chore(release): prepare v1.5.0`, push `origin develop v1.5.0`).
- Verify `typecheck`, `guard:ui`, `test`, `build:prod`, and record local SHA-256 of all 3 `dist/index.js`.

- [ ] **Step 3: Backup & deploy backend to VPS `replica.readmepls.ru`**

- Backup `/opt/replica/release/server` to `/opt/replica/backups/server-20261214-pre-v160.tar.gz` and `/opt/replica/compose.yaml` to `/opt/replica/backups/compose-20261214-pre-v160.yaml`.
- Sync clean `server/` and `tools/eval_agent.py` into `/opt/replica/release/` (`COPYFILE_DISABLE=1`, no `._*` or `__pycache__`).
- Restart ONLY `api` (`docker compose -f /opt/replica/compose.yaml up -d api` or `restart api`), verify `curl -sf -H "Origin: https://ift-1.brojs.ru" https://replica.readmepls.ru/api/health`, and run `unittest server/test_provider.py server/test_assistants.py server/test_eval.py` inside `replica-api-1`.

- [ ] **Step 4: Verify CDN SHA-256 byte-for-byte match & activate in `admin.brojs.ru`**

- Verify Jenkins published exact byte-for-byte `dist/index.js` at:
  - `https://static.brojs.ru/meetings-protocol/1.6.0/index.js`
  - `https://static.brojs.ru/meetings-followup/1.5.0/index.js`
  - `https://static.brojs.ru/meetings-intake/1.5.0/index.js`
- Update `admin.brojs.ru` (with user permission for Firefox):
  - Activate `1.6.0` on `meetings-protocol`, `1.5.0` on `meetings-followup`, `1.5.0` on `meetings-intake` (with `module.protocol=1.6.0`, `module.followup=1.5.0`, `module.board=1.4.1`).
  - Update `les` (`1.4.1`) config URLs: `module.intake=1.5.0`, `module.protocol=1.6.0`, `module.followup=1.5.0` (`module.board` stays `1.4.1`).
  - Click «Сбросить кэш».

- [ ] **Step 5: Run live E2E Chrome verification & autonomous Golden Eval on VPS**

- Run headless Playwright Chrome on `https://ift-1.brojs.ru/les`:
  - Verify all 5 bundles load at exact target versions (`les 1.4.1`, `board 1.4.1`, `intake 1.5.0`, `followup 1.5.0`, `protocol 1.6.0`).
  - Verify Follow-up Digest (`mode="live"` AND `?ff_aiParse=0` `mode="manual"`), Agenda Copilot (`?ff_aiParse=0` and live without saving junk to DB!), `nativeSelects: 0`, zero overflow at `360px` & `1280px`, `errors: []`.
- Run `docker exec -w /app replica-api-1 python -B tools/eval_agent.py` against live `GigaChat-Max` (zero DB writes!) and record the exact metrics table in `/Users/stailfx/Desktop/web/.tasks/20261214-brojs-result.md`.
