import Database from 'better-sqlite3';

export interface UserRow {
  id: string;
  phone: string;
  role: 'caller' | 'listener';
  name: string;
  balance: number;
}

export interface CallRow {
  id: string;
  caller_id: string;
  listener_id: string;
  status: 'active' | 'ended';
  end_reason: string | null;
  idempotency_key: string | null;
  started_at: number;
  ended_at: number | null;
  billed_minutes: number;
  total_charged: number;
}

export function initDatabase(dbPath: string = 'pulse.db'): Database.Database {
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      phone TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('caller', 'listener')),
      name TEXT NOT NULL,
      balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0)
    );

    CREATE TABLE IF NOT EXISTS otp_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone TEXT NOT NULL,
      code TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS calls (
      id TEXT PRIMARY KEY,
      caller_id TEXT NOT NULL,
      listener_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
      end_reason TEXT,
      idempotency_key TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      billed_minutes INTEGER NOT NULL DEFAULT 0,
      total_charged INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (caller_id) REFERENCES users(id),
      FOREIGN KEY (listener_id) REFERENCES users(id)
    );

    CREATE INDEX IF NOT EXISTS idx_calls_caller_status ON calls (caller_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_calls_idempotency ON calls (caller_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);

  const seedUser = db.prepare(`
    INSERT OR IGNORE INTO users (id, phone, role, name, balance)
    VALUES (?, ?, ?, ?, ?)
  `);

  seedUser.run('caller-1', '+910000000001', 'caller', 'Caller', 0);
  seedUser.run('listener-asha', '+910000000002', 'listener', 'Asha', 0);

  return db;
}
