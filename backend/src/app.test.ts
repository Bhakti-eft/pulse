import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { initDatabase } from './db.js';
import { createApp } from './app.js';

describe('Pulse Backend API & Billing', () => {
  let currentTimeMs: number;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    currentTimeMs = 1_700_000_000_000;
    const db = initDatabase(':memory:');
    app = createApp({
      db,
      now: () => currentTimeMs,
      isProd: false,
    });
  });

  async function loginSeededCaller(): Promise<string> {
    const reqRes = await request(app)
      .post('/auth/otp/request')
      .send({ phone: '+910000000001' })
      .expect(200);

    expect(reqRes.body.dev_otp).toMatch(/^\d{6}$/);

    const verifyRes = await request(app)
      .post('/auth/otp/verify')
      .send({ phone: '+910000000001', code: reqRes.body.dev_otp })
      .expect(200);

    expect(verifyRes.body.token).toBeTruthy();
    expect(verifyRes.body.user.balance).toBe(0);
    return verifyRes.body.token;
  }

  it('logs in seeded caller, starts at 0 balance, and tops up wallet', async () => {
    const token = await loginSeededCaller();

    const walletRes = await request(app)
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(walletRes.body.balance).toBe(0);

    const topupRes = await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);
    expect(topupRes.body.balance).toBe(5);
  });

  it('bills ₹2 for a 61-second call', async () => {
    const token = await loginSeededCaller();
    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    // Connect debits first minute (₹1)
    const startRes = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: 'listener-asha' })
      .expect(201);

    expect(startRes.body.balance).toBe(4);
    expect(startRes.body.billed_minutes).toBe(1);
    const callId = startRes.body.call_id;

    // Advance 61 seconds (now in minute 2)
    currentTimeMs += 61_000;
    const hbRes = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(hbRes.body.status).toBe('active');
    expect(hbRes.body.elapsed_seconds).toBe(61);
    expect(hbRes.body.billed_minutes).toBe(2);
    expect(hbRes.body.total_charged).toBe(2);
    expect(hbRes.body.balance).toBe(3);
  });

  it('REQUIRED: double heartbeat in the same minute results in only one charge', async () => {
    const token = await loginSeededCaller();
    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    const startRes = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: 'listener-asha' })
      .expect(201);

    const callId = startRes.body.call_id;
    expect(startRes.body.balance).toBe(4);

    // Two heartbeats in minute 1 (15s and 30s) -> no extra charge
    currentTimeMs += 15_000;
    const hb1 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb1.body.billed_minutes).toBe(1);
    expect(hb1.body.balance).toBe(4);

    currentTimeMs += 15_000; // 30s total
    const hb2 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb2.body.billed_minutes).toBe(1);
    expect(hb2.body.balance).toBe(4);

    // Two heartbeats in minute 2 (65s and 80s) -> only ONE charge for minute 2
    currentTimeMs += 35_000; // 65s total
    const hb3 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb3.body.billed_minutes).toBe(2);
    expect(hb3.body.total_charged).toBe(2);
    expect(hb3.body.balance).toBe(3);

    currentTimeMs += 15_000; // 80s total
    const hb4 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb4.body.billed_minutes).toBe(2);
    expect(hb4.body.total_charged).toBe(2);
    expect(hb4.body.balance).toBe(3);
  });

  it('REQUIRED: auto-ends the call at zero balance with no extra debit', async () => {
    const token = await loginSeededCaller();
    // Top up ₹2 -> allows 2 minutes total
    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 2 })
      .expect(200);

    const startRes = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: 'listener-asha' })
      .expect(201);

    const callId = startRes.body.call_id;
    expect(startRes.body.balance).toBe(1);
    expect(startRes.body.billed_minutes).toBe(1);

    // At 61s (minute 2): debits ₹1, balance reaches 0, call remains active for minute 2
    currentTimeMs += 61_000;
    const hbMin2 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(hbMin2.body.status).toBe('active');
    expect(hbMin2.body.balance).toBe(0);
    expect(hbMin2.body.billed_minutes).toBe(2);
    expect(hbMin2.body.total_charged).toBe(2);

    // At 120s (minute 3): balance is 0, cannot bill minute 3 -> auto-ends with no extra debit
    currentTimeMs += 59_000; // 120s total
    const hbMin3 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(hbMin3.body.status).toBe('ended');
    expect(hbMin3.body.end_reason).toBe('insufficient_balance');
    expect(hbMin3.body.balance).toBe(0);
    expect(hbMin3.body.billed_minutes).toBe(2);
    expect(hbMin3.body.total_charged).toBe(2);
  });

  it('prevents double-tap duplicate calls and double charging', async () => {
    const token = await loginSeededCaller();
    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    const first = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tap-1')
      .send({ listener_id: 'listener-asha' })
      .expect(201);

    const second = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'tap-2')
      .send({ listener_id: 'listener-asha' })
      .expect(200);

    expect(second.body.call_id).toBe(first.body.call_id);
    expect(second.body.balance).toBe(4);
  });
});
