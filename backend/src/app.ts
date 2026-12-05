import crypto from 'node:crypto';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import type Database from 'better-sqlite3';
import { CallRow, UserRow } from './db.js';

export interface AppOptions {
  db: Database.Database;
  now?: () => number;
  isProd?: boolean;
}

interface AuthenticatedRequest extends Request {
  user?: UserRow;
}

const RATE_PER_MINUTE_INR = 1;
const OTP_TTL_MS = 5 * 60 * 1000;

export function createApp({ db, now = () => Date.now(), isProd = process.env.NODE_ENV === 'production' }: AppOptions) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const requireAuth = (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const authHeader = req.header('authorization') || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (!token) {
      res.status(401).json({ error: 'Missing bearer token' });
      return;
    }

    const user = db
      .prepare(
        `SELECT u.id, u.phone, u.role, u.name, u.balance
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token = ?`
      )
      .get(token) as UserRow | undefined;

    if (!user) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    req.user = user;
    next();
  };

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  // POST /auth/otp/request { "phone" }
  app.post('/auth/otp/request', (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    if (!phone) {
      res.status(400).json({ error: 'phone is required' });
      return;
    }

    const user = db.prepare('SELECT id, phone, role, name, balance FROM users WHERE phone = ?').get(phone) as
      | UserRow
      | undefined;

    if (!user || user.role !== 'caller') {
      res.status(404).json({ error: 'Caller account not found for this phone number' });
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const expiresAt = now() + OTP_TTL_MS;

    db.prepare('INSERT INTO otp_codes (phone, code, expires_at, used) VALUES (?, ?, ?, 0)').run(
      phone,
      code,
      expiresAt
    );

    console.log(`[MOCK SMS] OTP for ${phone}: ${code} (expires in 5m)`);

    res.json({
      message: 'OTP sent',
      expires_in_seconds: OTP_TTL_MS / 1000,
      ...(isProd ? {} : { dev_otp: code }),
    });
  });

  // POST /auth/otp/verify { "phone", "code" }
  app.post('/auth/otp/verify', (req, res) => {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

    if (!phone || !code) {
      res.status(400).json({ error: 'phone and code are required' });
      return;
    }

    const verifyTx = db.transaction(() => {
      const otpRow = db
        .prepare(
          `SELECT id, code, expires_at, used
           FROM otp_codes
           WHERE phone = ? AND used = 0
           ORDER BY id DESC
           LIMIT 1`
        )
        .get(phone) as { id: number; code: string; expires_at: number; used: number } | undefined;

      if (!otpRow) {
        return { error: 'No active OTP found. Request a new code.', status: 400 as const };
      }

      if (now() > otpRow.expires_at) {
        return { error: 'OTP expired. Request a new code.', status: 400 as const };
      }

      if (otpRow.code !== code) {
        return { error: 'Invalid OTP code', status: 401 as const };
      }

      const user = db.prepare('SELECT id, phone, role, name, balance FROM users WHERE phone = ?').get(phone) as
        | UserRow
        | undefined;

      if (!user) {
        return { error: 'User not found', status: 404 as const };
      }

      db.prepare('UPDATE otp_codes SET used = 1 WHERE id = ?').run(otpRow.id);

      const token = crypto.randomUUID();
      db.prepare('INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)').run(token, user.id, now());

      return { token, user };
    });

    const result = verifyTx();
    if ('error' in result && result.status) {
      console.log(`[AUTH] OTP verify failed for ${phone}: ${result.error}`);
      res.status(result.status).json({ error: result.error });
      return;
    }

    console.log(
      `[AUTH] OTP verified for ${result.user.phone} -> logged in | balance=₹${result.user.balance}`
    );

    res.json({
      token: result.token,
      user: {
        id: result.user.id,
        phone: result.user.phone,
        name: result.user.name,
        balance: result.user.balance,
      },
    });
  });

  // GET /listeners (authenticated)
  app.get('/listeners', requireAuth, (_req, res) => {
    const listeners = db
      .prepare("SELECT id, name FROM users WHERE role = 'listener' ORDER BY name ASC")
      .all() as Array<{ id: string; name: string }>;
    res.json({ listeners });
  });

  // GET /wallet (authenticated)
  app.get('/wallet', requireAuth, (req: AuthenticatedRequest, res) => {
    console.log(`[WALLET] GET /wallet for ${req.user!.phone} -> balance=₹${req.user!.balance}`);
    res.json({
      balance: req.user!.balance,
      currency: 'INR',
      rate_per_minute: RATE_PER_MINUTE_INR,
    });
  });

  // POST /wallet/topups { "amount" }
  app.post('/wallet/topups', requireAuth, (req: AuthenticatedRequest, res) => {
    const amount = Number(req.body?.amount);
    if (!Number.isInteger(amount) || amount <= 0 || amount > 10000) {
      res.status(400).json({ error: 'amount must be a positive integer between 1 and 10000' });
      return;
    }

    const prevBalance = req.user!.balance;
    const topupTx = db.transaction(() => {
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, req.user!.id);
      const updated = db.prepare('SELECT balance FROM users WHERE id = ?').get(req.user!.id) as { balance: number };
      return updated.balance;
    });

    const balance = topupTx();
    console.log(
      `[WALLET] Top-up +₹${amount} for ${req.user!.phone} -> balance: ₹${prevBalance} -> ₹${balance}`
    );
    res.json({
      credited: amount,
      balance,
      currency: 'INR',
    });
  });

  // POST /calls { "listener_id" }
  // Debits the first minute (₹1) on connect. Safe against double-tap via active-call check & Idempotency-Key.
  app.post('/calls', requireAuth, (req: AuthenticatedRequest, res) => {
    const listenerId = typeof req.body?.listener_id === 'string' ? req.body.listener_id.trim() : '';
    if (!listenerId) {
      res.status(400).json({ error: 'listener_id is required' });
      return;
    }

    const idempotencyKeyHeader = req.header('idempotency-key');
    const idempotencyKey =
      typeof idempotencyKeyHeader === 'string' && idempotencyKeyHeader.trim().length > 0
        ? idempotencyKeyHeader.trim()
        : null;

    const startCallTx = db.transaction(() => {
      const callerId = req.user!.id;

      // 1. Idempotency check if client retried with same key
      if (idempotencyKey) {
        const existingByKey = db
          .prepare('SELECT * FROM calls WHERE caller_id = ? AND idempotency_key = ?')
          .get(callerId, idempotencyKey) as CallRow | undefined;

        if (existingByKey) {
          const caller = db.prepare('SELECT balance FROM users WHERE id = ?').get(callerId) as { balance: number };
          const listener = db.prepare('SELECT name FROM users WHERE id = ?').get(existingByKey.listener_id) as {
            name: string;
          };
          const refTime = existingByKey.ended_at ?? now();
          return {
            statusCode: 200 as const,
            payload: {
              call_id: existingByKey.id,
              listener_id: existingByKey.listener_id,
              listener_name: listener.name,
              status: existingByKey.status,
              end_reason: existingByKey.end_reason,
              elapsed_seconds: Math.max(0, Math.floor((refTime - existingByKey.started_at) / 1000)),
              billed_minutes: existingByKey.billed_minutes,
              total_charged: existingByKey.total_charged,
              balance: caller.balance,
            },
          };
        }
      }

      // 2. Double-tap guard: if caller already has an active call, return it instead of starting a duplicate
      const activeCall = db
        .prepare("SELECT * FROM calls WHERE caller_id = ? AND status = 'active' LIMIT 1")
        .get(callerId) as CallRow | undefined;

      if (activeCall) {
        const caller = db.prepare('SELECT balance FROM users WHERE id = ?').get(callerId) as { balance: number };
        const listener = db.prepare('SELECT name FROM users WHERE id = ?').get(activeCall.listener_id) as {
          name: string;
        };
        return {
          statusCode: 200 as const,
          payload: {
            call_id: activeCall.id,
            listener_id: activeCall.listener_id,
            listener_name: listener.name,
            status: activeCall.status,
            end_reason: activeCall.end_reason,
            elapsed_seconds: Math.max(0, Math.floor((now() - activeCall.started_at) / 1000)),
            billed_minutes: activeCall.billed_minutes,
            total_charged: activeCall.total_charged,
            balance: caller.balance,
          },
        };
      }

      // 3. Validate listener
      const listener = db
        .prepare("SELECT id, name FROM users WHERE id = ? AND role = 'listener'")
        .get(listenerId) as { id: string; name: string } | undefined;

      if (!listener) {
        return { statusCode: 404 as const, error: 'Listener not found' };
      }

      // 4. Check balance & debit first minute (₹1) on connect
      const caller = db.prepare('SELECT balance FROM users WHERE id = ?').get(callerId) as { balance: number };
      if (caller.balance < RATE_PER_MINUTE_INR) {
        return { statusCode: 402 as const, error: 'Insufficient balance. Please top up at least ₹1.' };
      }

      const callId = crypto.randomUUID();
      const startedAt = now();

      db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(RATE_PER_MINUTE_INR, callerId);
      db.prepare(
        `INSERT INTO calls (id, caller_id, listener_id, status, idempotency_key, started_at, billed_minutes, total_charged)
         VALUES (?, ?, ?, 'active', ?, ?, 1, ?)`
      ).run(callId, callerId, listener.id, idempotencyKey, startedAt, RATE_PER_MINUTE_INR);

      const updatedBalance = caller.balance - RATE_PER_MINUTE_INR;

      return {
        statusCode: 201 as const,
        payload: {
          call_id: callId,
          listener_id: listener.id,
          listener_name: listener.name,
          status: 'active' as const,
          end_reason: null,
          elapsed_seconds: 0,
          billed_minutes: 1,
          total_charged: RATE_PER_MINUTE_INR,
          balance: updatedBalance,
        },
      };
    });

    const result = startCallTx();
    if ('error' in result) {
      console.log(`[CALL] Start call rejected for ${req.user!.phone}: ${result.error}`);
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    console.log(
      `[CALL] ${result.statusCode === 201 ? 'Started' : 'Returned existing'} call ${result.payload.call_id} (${req.user!.phone} -> ${result.payload.listener_name}) | billed_min=${result.payload.billed_minutes} | balance=₹${result.payload.balance}`
    );
    res.status(result.statusCode).json(result.payload);
  });

  // POST /calls/:id/heartbeat
  app.post('/calls/:id/heartbeat', requireAuth, (req: AuthenticatedRequest, res) => {
    const callId = req.params.id;
    const callerId = req.user!.id;

    const heartbeatTx = db.transaction(() => {
      const call = db.prepare('SELECT * FROM calls WHERE id = ? AND caller_id = ?').get(callId, callerId) as
        | CallRow
        | undefined;

      if (!call) {
        return { statusCode: 404 as const, error: 'Call not found' };
      }

      const caller = db.prepare('SELECT balance FROM users WHERE id = ?').get(callerId) as { balance: number };

      if (call.status === 'ended') {
        const refTime = call.ended_at ?? now();
        return {
          statusCode: 200 as const,
          payload: {
            call_id: call.id,
            status: 'ended' as const,
            end_reason: call.end_reason,
            elapsed_seconds: Math.max(0, Math.floor((refTime - call.started_at) / 1000)),
            billed_minutes: call.billed_minutes,
            total_charged: call.total_charged,
            balance: caller.balance,
          },
        };
      }

      const currentTime = now();
      const elapsedSeconds = Math.max(0, Math.floor((currentTime - call.started_at) / 1000));
      // 0..59s => minute 1, 60..119s => minute 2, etc.
      const startedMinute = Math.floor(elapsedSeconds / 60) + 1;
      const minutesToBill = Math.max(0, startedMinute - call.billed_minutes);

      let newBalance = caller.balance;
      let newBilledMinutes = call.billed_minutes;
      let newTotalCharged = call.total_charged;
      let status: 'active' | 'ended' = 'active';
      let endReason: string | null = null;

      if (minutesToBill > 0) {
        const affordableMinutes = Math.floor(newBalance / RATE_PER_MINUTE_INR);
        const minutesChargedNow = Math.min(minutesToBill, affordableMinutes);

        if (minutesChargedNow > 0) {
          const chargeAmount = minutesChargedNow * RATE_PER_MINUTE_INR;
          db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(chargeAmount, callerId);
          newBalance -= chargeAmount;
          newBilledMinutes += minutesChargedNow;
          newTotalCharged += chargeAmount;
        }

        // If we could not afford all started minutes (balance reached 0), auto-end with no extra debit
        if (minutesChargedNow < minutesToBill) {
          status = 'ended';
          endReason = 'insufficient_balance';
          db.prepare(
            `UPDATE calls
             SET status = 'ended', end_reason = ?, ended_at = ?, billed_minutes = ?, total_charged = ?
             WHERE id = ?`
          ).run(endReason, currentTime, newBilledMinutes, newTotalCharged, call.id);
        } else {
          db.prepare('UPDATE calls SET billed_minutes = ?, total_charged = ? WHERE id = ?').run(
            newBilledMinutes,
            newTotalCharged,
            call.id
          );
        }
      }

      return {
        statusCode: 200 as const,
        payload: {
          call_id: call.id,
          status,
          end_reason: endReason,
          elapsed_seconds: elapsedSeconds,
          billed_minutes: newBilledMinutes,
          total_charged: newTotalCharged,
          balance: newBalance,
        },
      };
    });

    const result = heartbeatTx();
    if ('error' in result) {
      console.log(`[HEARTBEAT] Failed for call ${callId}: ${result.error}`);
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    const p = result.payload;
    console.log(
      `[HEARTBEAT] call=${p.call_id} | elapsed=${p.elapsed_seconds}s | billed_min=${p.billed_minutes} | total_charged=₹${p.total_charged} | balance=₹${p.balance} | status=${p.status}${p.end_reason ? ` (${p.end_reason})` : ''}`
    );
    res.status(result.statusCode).json(p);
  });

  // POST /calls/:id/end
  app.post('/calls/:id/end', requireAuth, (req: AuthenticatedRequest, res) => {
    const callId = req.params.id;
    const callerId = req.user!.id;

    const endTx = db.transaction(() => {
      const call = db.prepare('SELECT * FROM calls WHERE id = ? AND caller_id = ?').get(callId, callerId) as
        | CallRow
        | undefined;

      if (!call) {
        return { statusCode: 404 as const, error: 'Call not found' };
      }

      const caller = db.prepare('SELECT balance FROM users WHERE id = ?').get(callerId) as { balance: number };
      const currentTime = now();

      if (call.status === 'ended') {
        const refTime = call.ended_at ?? currentTime;
        return {
          statusCode: 200 as const,
          payload: {
            call_id: call.id,
            status: 'ended' as const,
            end_reason: call.end_reason,
            elapsed_seconds: Math.max(0, Math.floor((refTime - call.started_at) / 1000)),
            billed_minutes: call.billed_minutes,
            total_charged: call.total_charged,
            balance: caller.balance,
          },
        };
      }

      db.prepare("UPDATE calls SET status = 'ended', end_reason = 'caller_hangup', ended_at = ? WHERE id = ?").run(
        currentTime,
        call.id
      );

      return {
        statusCode: 200 as const,
        payload: {
          call_id: call.id,
          status: 'ended' as const,
          end_reason: 'caller_hangup',
          elapsed_seconds: Math.max(0, Math.floor((currentTime - call.started_at) / 1000)),
          billed_minutes: call.billed_minutes,
          total_charged: call.total_charged,
          balance: caller.balance,
        },
      };
    });

    const result = endTx();
    if ('error' in result) {
      console.log(`[CALL] End call failed for ${callId}: ${result.error}`);
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    const p = result.payload;
    console.log(
      `[CALL] Ended call ${p.call_id} (${p.end_reason}) | elapsed=${p.elapsed_seconds}s | total_charged=₹${p.total_charged} | balance=₹${p.balance}`
    );
    res.status(result.statusCode).json(p);
  });

  return app;
}
