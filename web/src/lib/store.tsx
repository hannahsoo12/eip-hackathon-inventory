"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { getBackend, NetworkError, RejectedError, type LinkState } from "./api";
import { deviceId, uid } from "./derive";
import { addToOutbox, listOutbox, markAttempt, removeFromOutbox, type OutboxItem } from "./outbox";
import type { Alert, CountInput, LiveMessage, TaskEventInput, TransferTask, VisionResult, Ward, WardId } from "./types";

export interface TaskView extends TransferTask {
  /** True when this status comes from an action saved on the phone but not yet synced. */
  pendingSync: boolean;
}

interface Ctx {
  mode: "live" | "mock";
  loaded: boolean;
  online: boolean;
  simOffline: boolean;
  setSimOffline(v: boolean): void;
  link: LinkState;
  syncing: boolean;
  pending: OutboxItem[];
  lastSyncAt: string | null;
  rejected: string[];
  wards: Ward[];
  alerts: Alert[];
  tasks: TaskView[];
  now(): string;
  refresh(): Promise<void>;
  visionCount(wardId: WardId, photo: Blob): Promise<VisionResult>;
  submitCount(input: CountInput): Promise<{ queued: boolean }>;
  submitTaskEvent(input: TaskEventInput): Promise<{ queued: boolean }>;
  resetDemo(): Promise<void>;
  /** Supervisor approval. Sent straight away (the supervisor needs to know it worked). */
  approveTask(taskId: string, approvedBy: string): Promise<void>;
  /** Mock mode only: replay the Ward B spike from the dashboard. */
  replaySpike: (() => Promise<void>) | null;
}

const StoreCtx = createContext<Ctx | null>(null);

const SNAPSHOT_KEY = "medimove-snapshot-v1";
const HEARTBEAT_PREFIX = "medimove-hb-";

/**
 * This tab's queued actions, plus any left by a tab that has since closed
 * (no heartbeat for 10 s), so nothing is ever stranded.
 */
async function myOutbox(): Promise<OutboxItem[]> {
  const me = deviceId();
  const all = await listOutbox();
  return all.filter((item) => {
    const owner = item.payload.deviceId;
    if (owner === me) return true;
    try {
      const last = Number(localStorage.getItem(HEARTBEAT_PREFIX + owner) ?? 0);
      return Date.now() - last > 10_000;
    } catch {
      return true;
    }
  });
}
interface Snapshot {
  wards: Ward[];
  alerts: Alert[];
  tasks: TransferTask[];
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [item, ...list];
  const next = list.slice();
  next[i] = item;
  return next;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const api = useMemo(() => getBackend(), []);
  const [loaded, setLoaded] = useState(false);
  const [netOnline, setNetOnline] = useState(true);
  const [simOffline, setSimOfflineState] = useState(false);
  const [link, setLink] = useState<LinkState>("connecting");
  const [syncing, setSyncing] = useState(false);
  const [pending, setPending] = useState<OutboxItem[]>([]);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [rejected, setRejected] = useState<string[]>([]);
  const [wards, setWards] = useState<Ward[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [rawTasks, setRawTasks] = useState<TransferTask[]>([]);

  // `ready` stays false until this tab has read its saved simulated-offline flag,
  // so a reload while "offline" never sends queued scans by accident.
  const [ready, setReady] = useState(false);
  const online = ready && netOnline && !simOffline;
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const flushing = useRef(false);

  const reloadPending = useCallback(async () => setPending(await myOutbox()), []);

  const refresh = useCallback(async () => {
    if (!onlineRef.current) return;
    try {
      const [w, a, t] = await Promise.all([api.getWards(), api.getAlerts(), api.getTasks()]);
      setWards(w);
      setAlerts(a);
      setRawTasks(t);
      setLoaded(true);
    } catch {
      /* keep what we have; the connection bar shows the state */
    }
  }, [api]);

  const flush = useCallback(async () => {
    if (flushing.current || !onlineRef.current) return;
    flushing.current = true;
    setSyncing(true);
    try {
      for (const item of await myOutbox()) {
        if (!onlineRef.current) break;
        try {
          if (item.kind === "count") {
            const ward = await api.saveCount(item.payload);
            setWards((l) => upsert(l, ward));
          } else {
            const task = await api.postTaskEvent(item.payload);
            setRawTasks((l) => upsert(l, task));
          }
          await removeFromOutbox(item.id);
          setLastSyncAt(new Date().toISOString());
        } catch (e) {
          if (e instanceof RejectedError) {
            await removeFromOutbox(item.id);
            setRejected((r) => [`${item.kind === "count" ? "Count" : "Task update"} refused by server: ${e.message}`, ...r]);
          } else {
            await markAttempt(item.id, e instanceof Error ? e.message : "Failed");
            break; // keep order: stop and retry later
          }
        }
        await reloadPending();
      }
    } finally {
      flushing.current = false;
      setSyncing(false);
      await reloadPending();
    }
    await refresh();
  }, [api, refresh, reloadPending]);

  // Heartbeat: tells other tabs this "phone" is still open, so they leave its queue alone.
  useEffect(() => {
    const me = deviceId();
    const beat = () => {
      try {
        localStorage.setItem(HEARTBEAT_PREFIX + me, String(Date.now()));
      } catch {
        /* ignore */
      }
    };
    beat();
    const t = setInterval(beat, 2000);
    return () => clearInterval(t);
  }, []);

  // Startup: read simulated-offline flag (per tab), the outbox, and browser connectivity.
  useEffect(() => {
    try {
      setSimOfflineState(sessionStorage.getItem("medimove-sim-offline") === "1");
    } catch {
      /* ignore */
    }
    // Last synced snapshot, so the screens still work after a reload with no signal.
    try {
      const snap = JSON.parse(localStorage.getItem(SNAPSHOT_KEY) ?? "null") as Snapshot | null;
      if (snap) {
        setWards(snap.wards);
        setAlerts(snap.alerts);
        setRawTasks(snap.tasks);
        setLoaded(true);
      }
    } catch {
      /* ignore */
    }
    setNetOnline(navigator.onLine);
    setReady(true);
    const up = () => setNetOnline(true);
    const down = () => setNetOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    void reloadPending();
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, [reloadPending]);

  useEffect(() => {
    if (!loaded) return;
    try {
      localStorage.setItem(SNAPSHOT_KEY, JSON.stringify({ wards, alerts, tasks: rawTasks } satisfies Snapshot));
    } catch {
      /* storage full or blocked */
    }
  }, [loaded, wards, alerts, rawTasks]);

  // Whenever we come back online: fetch fresh data and send everything waiting.
  useEffect(() => {
    if (online) {
      void refresh().then(flush);
    }
  }, [online, refresh, flush]);

  // Retry every 5 s while items are waiting (covers a server that was briefly down).
  useEffect(() => {
    if (!online || pending.length === 0) return;
    const t = setInterval(() => void flush(), 5000);
    return () => clearInterval(t);
  }, [online, pending.length, flush]);

  // Live updates. While offline (real or simulated) we ignore them, as a phone in a lift would.
  useEffect(() => {
    const onMessage = (m: LiveMessage) => {
      if (!onlineRef.current) return;
      if (m.type === "ward.updated") setWards((l) => upsert(l, m.ward));
      else if (m.type === "task.updated") setRawTasks((l) => upsert(l, m.task));
      else if (m.type === "alert.created") setAlerts((l) => upsert(l, m.alert));
      else if (m.type === "reset") void refresh();
    };
    return api.subscribe(onMessage, (s) => {
      setLink(s);
      if (s === "open") void refresh().then(flush);
    });
  }, [api, refresh, flush]);

  const setSimOffline = useCallback((v: boolean) => {
    setSimOfflineState(v);
    try {
      sessionStorage.setItem("medimove-sim-offline", v ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, []);

  const visionCount = useCallback(
    async (wardId: WardId, photo: Blob) => {
      if (!onlineRef.current) throw new NetworkError("No connection");
      return api.visionCount(wardId, photo);
    },
    [api],
  );

  const enqueue = useCallback(
    async (item: OutboxItem) => {
      await addToOutbox(item);
      await reloadPending();
      const queued = !onlineRef.current;
      void flush();
      return { queued };
    },
    [flush, reloadPending],
  );

  const submitCount = useCallback(
    (input: CountInput) => enqueue({ id: input.id, kind: "count", payload: input, createdAt: input.ts, attempts: 0 }),
    [enqueue],
  );
  const submitTaskEvent = useCallback(
    (input: TaskEventInput) => enqueue({ id: input.id, kind: "task_event", payload: input, createdAt: input.ts, attempts: 0 }),
    [enqueue],
  );

  const resetDemo = useCallback(async () => {
    for (const p of await listOutbox()) await removeFromOutbox(p.id);
    await reloadPending();
    setRejected([]);
    await api.reset?.();
    await refresh();
  }, [api, refresh, reloadPending]);

  const now = useCallback(() => api.now(), [api]);

  const approveTask = useCallback(
    async (taskId: string, approvedBy: string) => {
      if (!onlineRef.current) throw new NetworkError("No connection");
      const task = await api.approveTask({ id: uid(), taskId, approvedBy, ts: api.now() });
      setRawTasks((l) => upsert(l, task));
    },
    [api],
  );

  const replaySpike = useMemo(
    () =>
      api.replaySpike
        ? async () => {
            if (!onlineRef.current) throw new NetworkError("No connection");
            await api.replaySpike!();
            await refresh();
          }
        : null,
    [api, refresh],
  );

  // Show actions saved on the phone straight away, marked as waiting to sync.
  const tasks = useMemo<TaskView[]>(() => {
    return rawTasks.map((t) => {
      const mine = pending.filter((p): p is Extract<OutboxItem, { kind: "task_event" }> => p.kind === "task_event" && p.payload.taskId === t.id);
      if (mine.length === 0) return { ...t, pendingSync: false };
      const v: TaskView = { ...t, pendingSync: true };
      for (const p of mine) {
        if (p.payload.type === "pickup" && v.status === "assigned") {
          v.status = "in_transit";
          v.pickedUpAt = p.payload.ts;
        }
        if (p.payload.type === "deliver") {
          v.status = "delivered";
          v.pickedUpAt = v.pickedUpAt ?? p.payload.ts;
          v.deliveredAt = p.payload.ts;
        }
      }
      return v;
    });
  }, [rawTasks, pending]);

  const value: Ctx = {
    mode: api.mode,
    loaded,
    online,
    simOffline,
    setSimOffline,
    link,
    syncing,
    pending,
    lastSyncAt,
    rejected,
    wards,
    alerts,
    tasks,
    now,
    refresh,
    visionCount,
    submitCount,
    submitTaskEvent,
    resetDemo,
    approveTask,
    replaySpike,
  };
  return <StoreCtx.Provider value={value}>{children}</StoreCtx.Provider>;
}

export function useStore(): Ctx {
  const c = useContext(StoreCtx);
  if (!c) throw new Error("useStore outside StoreProvider");
  return c;
}
