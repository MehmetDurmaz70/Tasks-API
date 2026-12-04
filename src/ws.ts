// Mehmet Durmaz, 2024502045
import type { Task } from "./schema.ts";

export type TaskEventType = "created" | "updated" | "deleted" | "restored";

export interface TaskEvent {
  type: TaskEventType;
  task: Partial<Task> & { id: number };
}

/**
 * Tracks active WebSocket connections keyed by userId and broadcasts task events
 * strictly to the owning user's sockets (Bonus 13).
 */
export class TaskBroadcaster {
  #clients = new Map<number, Set<WebSocket>>();

  add(userId: number, socket: WebSocket): void {
    let set = this.#clients.get(userId);
    if (!set) {
      set = new Set<WebSocket>();
      this.#clients.set(userId, set);
    }
    set.add(socket);
  }

  remove(userId: number, socket: WebSocket): void {
    const set = this.#clients.get(userId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) {
      this.#clients.delete(userId);
    }
  }

  broadcast(userId: number, event: TaskEvent): void {
    const set = this.#clients.get(userId);
    if (!set) return;
    const payload = JSON.stringify(event);
    for (const socket of set) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(payload);
      }
    }
  }

  connectionCount(userId: number): number {
    return this.#clients.get(userId)?.size ?? 0;
  }
}
