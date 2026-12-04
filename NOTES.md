# Engineering Notes — Pulse

## Key Design Decisions

1. **Server as the Single Source of Truth:**
   The client never computes charges or deducts balance locally. It sends a heartbeat every 15 seconds (`POST /calls/:id/heartbeat`) and renders the `balance`, `billed_minutes`, `elapsed_seconds`, and `status` returned by the server. Between heartbeats, the client only increments a local display timer for smooth UI feedback, re-syncing to the server's `elapsed_seconds` on each response.

2. **Debit First Minute on Connect:**
   When `POST /calls` succeeds, ₹1 is immediately debited and `billed_minutes` is initialized to `1`. This guarantees a caller cannot start a call with `₹0`, avoids a separate "hold/capture" reconciliation state, and makes the billing formula uniform:
   `startedMinute = Math.floor(elapsedSeconds / 60) + 1`, `minutesToBill = startedMinute - billed_minutes`.

3. **Transactional Concurrency & Idempotency:**
   - All balance mutations and call state transitions run inside `better-sqlite3` transactions (`db.transaction(...)`). Because SQLite serializes write transactions, two concurrent heartbeats in the same minute cannot both pass the `billed_minutes` check and double-charge.
   - `POST /calls` is protected against double-taps on both sides: the client uses a `useRef` lock (`startingCallRef`) plus an `Idempotency-Key` header, and the backend returns any existing active call for the caller instead of creating a duplicate.

4. **Deterministic Testing via Injectable Clock:**
   `createApp({ db, now })` accepts an optional `now: () => number` clock function so Vitest tests can advance time deterministically (e.g., `+61_000ms` or `+15_000ms`) without flaky `setTimeout` waits.

## One Thing the AI Got Wrong (Fixed by Hand)

In `backend/src/app.ts`, the initial `verifyTx()` transaction returned an untagged union (`{ error: string; status: number } | { token: string; user: UserRow }`). Checking `if ('error' in result)` did not narrow `result.status` to `number` under strict TypeScript (`tsc` failed with `TS2345: Argument of type 'number | undefined' is not assignable to parameter of type 'number'`). I fixed this by explicitly narrowing `result.status` in the guard (`if ('error' in result && result.status)`), after which `tsc` compiled cleanly.
