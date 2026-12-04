# Pulse — Paid Audio Call App

**Chosen Track:** RN Expo (TypeScript) + Node.js / TypeScript Backend

Pulse is a compact paid audio-call system where a caller tops up a wallet and pays ₹1 per started minute to talk to a listener. Media is mocked; the backend is the single source of truth for wallet balance, call state, and billing.

## Project Structure

```
.
├── backend/       # Node + TypeScript + Express + better-sqlite3 + Vitest
├── app/           # React Native + Expo (TypeScript)
├── README.md
└── NOTES.md
```

## Seeded Accounts

- **Caller:** `+910000000001` (initial wallet balance: `₹0`)
- **Listener:** `Asha` (ID: `listener-asha`, auto-accepts calls)

## Running the Backend

```bash
cd backend
npm install
npm run dev
```

The server listens on `http://0.0.0.0:3000` (default `PORT=3000`, SQLite file `pulse.db`).

## Running the Tests

```bash
cd backend
npm test
```

This runs the Vitest suite (`src/app.test.ts`), which verifies:
1. OTP login, initial ₹0 balance, and wallet top-up.
2. A 61-second call bills ₹2.
3. **Required:** A double heartbeat in the same minute results in only one charge.
4. **Required:** The call auto-ends at zero balance with no extra debit.
5. Double-tap `POST /calls` safety (returns the active call without double-charging).

## Running the Expo Client

```bash
cd app
npm install
npx expo start
```

- Scan the QR code with **Expo Go** on your phone, or press `a` (Android emulator) / `w` (web).
- If running on a physical phone, change the **Backend URL** field on the Login screen to your computer's LAN IP (e.g., `http://192.168.1.10:3000`).

## How to Top Up & Place a Call

1. On the Login screen, tap **Send OTP** for `+910000000001`. A dev-only banner displays the mock SMS OTP (also logged in the backend terminal); tap it to autofill and press **Verify & Login**.
2. On the Home screen, tap **`+ ₹5`** (or `+ ₹2` to quickly test auto-end at zero) to call `POST /wallet/topups`.
3. Tap **Call Asha** to start a call (`POST /calls`).
4. While connected, the app sends `POST /calls/:id/heartbeat` every 15 seconds and displays the server's elapsed time and remaining balance.
5. Tap **End Call** (`POST /calls/:id/end`) or wait until the balance reaches ₹0 for the server to auto-end the call.

## API Endpoints

| Method | Path | Body / Headers | Description |
| --- | --- | --- | --- |
| `POST` | `/auth/otp/request` | `{ "phone" }` | Generates a 6-digit OTP (5m TTL), logs mock SMS, returns `dev_otp` in non-prod. |
| `POST` | `/auth/otp/verify` | `{ "phone", "code" }` | Verifies OTP and returns `{ token, user }`. |
| `GET` | `/wallet` | `Authorization: Bearer <token>` | Returns `{ balance, currency, rate_per_minute }`. |
| `POST` | `/wallet/topups` | `{ "amount" }` | Credits the caller's wallet atomically. |
| `GET` | `/listeners` | `Authorization: Bearer <token>` | Lists available listeners (`Asha`). |
| `POST` | `/calls` | `{ "listener_id" }`, optional `Idempotency-Key` | Debits ₹1 for minute 1 on connect and starts the call. |
| `POST` | `/calls/:id/heartbeat` | `Authorization: Bearer <token>` | Bills any newly started minutes; auto-ends if balance is insufficient. |
| `POST` | `/calls/:id/end` | `Authorization: Bearer <token>` | Ends the call idempotently (`caller_hangup`). |

## Billing Choice

We **debit ₹1 for the first minute on connect** (`POST /calls`, setting `billed_minutes = 1`).
- At `0–59s` (`startedMinute = 1`), no additional debit occurs.
- At `60–119s` (`startedMinute = 2`), the first heartbeat debits ₹1 (`billed_minutes = 2`).
- If `balance` is `0` when a new minute starts, the server transitions the call to `ended` (`end_reason: "insufficient_balance"`) with **no extra debit**.
