import { EventEmitter } from 'node:events';

export interface HubBroadcastEvent {
  type:
    | 'node.updated'
    | 'node.capacity'
    | 'workspace.updated'
    | 'conversation.updated'
    | 'message.updated'
    | 'delegation.updated'
    | 'task-plan.updated'
    | 'approval.updated';
  payload: unknown;
  ts: number;
}

class HubEventBus extends EventEmitter {
  broadcast(type: HubBroadcastEvent['type'], payload: unknown) {
    const ev: HubBroadcastEvent = { type, payload, ts: Date.now() };
    for (const listener of this.listeners('event')) {
      try {
        (listener as (e: HubBroadcastEvent) => void)(ev);
      } catch {
        // Isolate broken SSE sockets so other clients keep receiving events
      }
    }
  }
}

export const hubEvents = new HubEventBus();
hubEvents.setMaxListeners(200);
