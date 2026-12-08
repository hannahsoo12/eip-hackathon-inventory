import type {
  Alert,
  ApproveInput,
  CountInput,
  LiveMessage,
  TaskEventInput,
  TransferTask,
  VisionResult,
  Ward,
  WardId,
} from "./types";
import { createMockBackend } from "./mock";
import { NetworkError, RejectedError } from "./errors";

export type LinkState = "open" | "connecting" | "closed";

export interface Backend {
  mode: "live" | "mock";
  /** Current time as the server sees it (the simulated night-shift clock in mock mode). */
  now(): string;
  getWards(): Promise<Ward[]>;
  getAlerts(wardId?: WardId): Promise<Alert[]>;
  getTasks(assignee?: string): Promise<TransferTask[]>;
  visionCount(wardId: WardId, photo: Blob): Promise<VisionResult>;
  saveCount(input: CountInput): Promise<Ward>;
  postTaskEvent(input: TaskEventInput): Promise<TransferTask>;
  /** Supervisor approves a proposed transfer; it then goes to the runner. */
  approveTask(input: ApproveInput): Promise<TransferTask>;
  /** Demo only (mock mode): replay the Ward B demand spike without the nurse phone. */
  replaySpike?(): Promise<void>;
  /** Live updates. Returns an unsubscribe function. */
  subscribe(onMessage: (m: LiveMessage) => void, onState: (s: LinkState) => void): () => void;
  reset?(): Promise<void>;
}

export { NetworkError, RejectedError };

function createLiveBackend(base: string): Backend {
  const url = (p: string) => `${base.replace(/\/$/, "")}${p}`;

  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await fetch(url(path), { ...init, cache: "no-store" });
    } catch (e) {
      throw new NetworkError(e instanceof Error ? e.message : "Network error");
    }
    if (res.status >= 500) throw new NetworkError(`Server error ${res.status}`);
    if (!res.ok) throw new RejectedError(res.status, (await res.text()) || res.statusText);
    return (await res.json()) as T;
  }
  const json = (body: unknown): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  return {
    mode: "live",
    now: () => new Date().toISOString(),
    getWards: () => call<Ward[]>("/api/wards"),
    getAlerts: (wardId) => call<Alert[]>(`/api/alerts${wardId ? `?wardId=${encodeURIComponent(wardId)}` : ""}`),
    getTasks: (assignee) => call<TransferTask[]>(`/api/tasks${assignee ? `?assignee=${encodeURIComponent(assignee)}` : ""}`),
    visionCount: (wardId, photo) => {
      const fd = new FormData();
      fd.append("wardId", wardId);
      fd.append("photo", photo, "shelf.jpg");
      return call<VisionResult>("/api/vision/count", { method: "POST", body: fd });
    },
    saveCount: (input) => call<Ward>("/api/counts", json(input)),
    postTaskEvent: (input) => call<TransferTask>(`/api/tasks/${encodeURIComponent(input.taskId)}/events`, json(input)),
    approveTask: (input) => call<TransferTask>(`/api/tasks/${encodeURIComponent(input.taskId)}/approve`, json(input)),
    subscribe(onMessage, onState) {
      let ws: WebSocket | null = null;
      let closed = false;
      let delay = 1000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wsUrl = url("/ws").replace(/^http/, "ws");

      const connect = () => {
        if (closed) return;
        onState("connecting");
        ws = new WebSocket(wsUrl);
        ws.onopen = () => {
          delay = 1000;
          onState("open");
        };
        ws.onmessage = (ev) => {
          try {
            onMessage(JSON.parse(ev.data) as LiveMessage);
          } catch {
            /* ignore malformed frames */
          }
        };
        ws.onclose = () => {
          onState("closed");
          if (closed) return;
          timer = setTimeout(connect, delay);
          delay = Math.min(delay * 2, 10_000);
        };
        ws.onerror = () => ws?.close();
      };
      connect();
      return () => {
        closed = true;
        clearTimeout(timer);
        ws?.close();
      };
    },
  };
}

let backend: Backend | null = null;

export function getBackend(): Backend {
  if (!backend) {
    const base = process.env.NEXT_PUBLIC_API_URL;
    backend = base ? createLiveBackend(base) : createMockBackend();
  }
  return backend;
}
