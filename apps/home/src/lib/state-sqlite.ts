// Chat SDK StateAdapter backed by SQLite, replacing the scaffold's in-memory state.
// Subscriptions, cache keys (e.g. webhook de-duplication) and lists persist across restarts.
// Locks and the per-thread message queue are deliberately in-process: they only matter
// while a handler is running, the home server is a single process, and queue entries hold
// live Message objects.

import { randomUUID } from "node:crypto";
import type { Lock, QueueEntry, StateAdapter } from "chat";
import { db } from "./db";

export function createSqliteState(): StateAdapter {
  const locks = new Map<string, Lock>();
  const queues = new Map<string, QueueEntry[]>();

  const now = () => Date.now();
  const expiry = (ttlMs?: number) => (ttlMs ? now() + ttlMs : null);

  const purgeKey = (key: string) => {
    db().prepare("DELETE FROM chat_kv WHERE key = ? AND expires_at IS NOT NULL AND expires_at <= ?").run(key, now());
  };

  return {
    async connect() {
      db();
    },
    async disconnect() {},

    async get<T>(key: string): Promise<T | null> {
      purgeKey(key);
      const row = db().prepare("SELECT value FROM chat_kv WHERE key = ?").get(key) as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as T) : null;
    },
    async set(key, value, ttlMs) {
      db()
        .prepare("INSERT INTO chat_kv (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at")
        .run(key, JSON.stringify(value ?? null), expiry(ttlMs));
    },
    async setIfNotExists(key, value, ttlMs) {
      purgeKey(key);
      const res = db()
        .prepare("INSERT OR IGNORE INTO chat_kv (key, value, expires_at) VALUES (?, ?, ?)")
        .run(key, JSON.stringify(value ?? null), expiry(ttlMs));
      return Number(res.changes) > 0;
    },
    async delete(key) {
      db().prepare("DELETE FROM chat_kv WHERE key = ?").run(key);
    },

    async appendToList(key, value, options) {
      const conn = db();
      const exp = expiry(options?.ttlMs);
      const next = (conn.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM chat_lists WHERE key = ?").get(key) as { n: number }).n;
      conn.prepare("INSERT INTO chat_lists (key, seq, value, expires_at) VALUES (?, ?, ?, ?)").run(key, next, JSON.stringify(value ?? null), exp);
      conn.prepare("UPDATE chat_lists SET expires_at = ? WHERE key = ?").run(exp, key);
      if (options?.maxLength) {
        conn.prepare("DELETE FROM chat_lists WHERE key = ? AND seq <= ?").run(key, next - options.maxLength);
      }
    },
    async getList<T>(key: string): Promise<T[]> {
      db().prepare("DELETE FROM chat_lists WHERE key = ? AND expires_at IS NOT NULL AND expires_at <= ?").run(key, now());
      const rows = db().prepare("SELECT value FROM chat_lists WHERE key = ? ORDER BY seq").all(key) as { value: string }[];
      return rows.map((r) => JSON.parse(r.value) as T);
    },

    async subscribe(threadId) {
      db().prepare("INSERT OR IGNORE INTO chat_subscriptions (thread_id) VALUES (?)").run(threadId);
    },
    async unsubscribe(threadId) {
      db().prepare("DELETE FROM chat_subscriptions WHERE thread_id = ?").run(threadId);
    },
    async isSubscribed(threadId) {
      return !!db().prepare("SELECT 1 FROM chat_subscriptions WHERE thread_id = ?").get(threadId);
    },

    async acquireLock(threadId, ttlMs) {
      const held = locks.get(threadId);
      if (held && held.expiresAt > now()) return null;
      const lock: Lock = { threadId, token: randomUUID(), expiresAt: now() + ttlMs };
      locks.set(threadId, lock);
      return lock;
    },
    async extendLock(lock, ttlMs) {
      const held = locks.get(lock.threadId);
      if (!held || held.token !== lock.token) return false;
      held.expiresAt = now() + ttlMs;
      return true;
    },
    async releaseLock(lock) {
      if (locks.get(lock.threadId)?.token === lock.token) locks.delete(lock.threadId);
    },
    async forceReleaseLock(threadId) {
      locks.delete(threadId);
    },

    async enqueue(threadId, entry, maxSize) {
      const q = queues.get(threadId) ?? [];
      q.push(entry);
      while (q.length > maxSize) q.shift();
      queues.set(threadId, q);
      return q.length;
    },
    async dequeue(threadId) {
      const q = queues.get(threadId);
      while (q && q.length > 0) {
        const entry = q.shift()!;
        if (entry.expiresAt > now()) return entry;
      }
      return null;
    },
    async queueDepth(threadId) {
      return queues.get(threadId)?.length ?? 0;
    },
  };
}
