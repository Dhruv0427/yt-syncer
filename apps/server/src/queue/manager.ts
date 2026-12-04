import { randomUUID } from "node:crypto";
import type { QueueItem, QueueMutation, QueueState } from "@yt-syncer/shared";

const MAX_QUEUE_LENGTH = 500;

export class QueueManager {
  private items: QueueItem[] = [];
  private updatedAt = Date.now();

  snapshot(): QueueState {
    return { items: this.items.map((item) => ({ ...item })), updatedAt: this.updatedAt };
  }

  mutate(mutation: QueueMutation): { ok: boolean; state: QueueState; error?: string } {
    if (mutation.action === "CLEAR") {
      this.items = [];
    } else if (mutation.action === "REMOVE") {
      const index = this.items.findIndex((item) => item.queueId === mutation.queueId);
      if (index < 0) return { ok: false, state: this.snapshot(), error: "That queue item no longer exists." };
      this.items.splice(index, 1);
    } else {
      if (this.items.length >= MAX_QUEUE_LENGTH) {
        return { ok: false, state: this.snapshot(), error: "The queue is full. Remove a song before adding another." };
      }
      const item: QueueItem = {
        ...mutation.track,
        queueId: randomUUID(),
        addedAt: Date.now(),
      };
      if (mutation.action === "PLAY_NEXT") this.items.unshift(item);
      else this.items.push(item);
    }

    this.updatedAt = Date.now();
    return { ok: true, state: this.snapshot() };
  }

  peek(): QueueItem | undefined {
    const item = this.items[0];
    return item ? { ...item } : undefined;
  }

  remove(queueId: string): boolean {
    const index = this.items.findIndex((item) => item.queueId === queueId);
    if (index < 0) return false;
    this.items.splice(index, 1);
    this.updatedAt = Date.now();
    return true;
  }
}
