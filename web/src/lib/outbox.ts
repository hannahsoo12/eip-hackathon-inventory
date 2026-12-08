// Append-only outbox on the phone (IndexedDB via Dexie).
// Every action is written here first, then sent. If there is no signal it stays here,
// with its original time, until the connection returns. Each item has its own id,
// so sending it twice is harmless (the server ignores ids it has already seen).

import Dexie, { type Table } from "dexie";
import type { CountInput, TaskEventInput } from "./types";

export type OutboxItem =
  | { id: string; kind: "count"; payload: CountInput; createdAt: string; attempts: number; lastError?: string }
  | { id: string; kind: "task_event"; payload: TaskEventInput; createdAt: string; attempts: number; lastError?: string };

class OutboxDB extends Dexie {
  outbox!: Table<OutboxItem, string>;
  constructor() {
    super("medimove");
    this.version(1).stores({ outbox: "id, createdAt" });
  }
}

let db: OutboxDB | null = null;
const memory = new Map<string, OutboxItem>(); // fallback if IndexedDB is blocked (private mode)

function getDb(): OutboxDB | null {
  if (db) return db;
  try {
    db = new OutboxDB();
    return db;
  } catch {
    return null;
  }
}

export async function addToOutbox(item: OutboxItem): Promise<void> {
  try {
    await getDb()!.outbox.put(item);
  } catch {
    memory.set(item.id, item);
  }
}

export async function listOutbox(): Promise<OutboxItem[]> {
  try {
    const rows = await getDb()!.outbox.orderBy("createdAt").toArray();
    return [...rows, ...memory.values()];
  } catch {
    return [...memory.values()];
  }
}

export async function removeFromOutbox(id: string): Promise<void> {
  memory.delete(id);
  try {
    await getDb()!.outbox.delete(id);
  } catch {
    /* already gone */
  }
}

export async function markAttempt(id: string, error: string): Promise<void> {
  const m = memory.get(id);
  if (m) {
    memory.set(id, { ...m, attempts: m.attempts + 1, lastError: error });
    return;
  }
  try {
    const row = await getDb()!.outbox.get(id);
    if (row) await getDb()!.outbox.put({ ...row, attempts: row.attempts + 1, lastError: error });
  } catch {
    /* ignore */
  }
}
