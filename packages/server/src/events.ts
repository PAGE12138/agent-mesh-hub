import { EventEmitter } from 'node:events';

export interface HubBroadcastEvent {
  type:
    | 'node.updated'
    | 'conversation.updated'
    | 'message.updated'
    | 'delegation.updated'
    | 'approval.updated';
  payload: unknown;
  ts: number;
}

class HubEventBus extends EventEmitter {
  broadcast(type: HubBroadcastEvent['type'], payload: unknown) {
    this.emit('event', { type, payload, ts: Date.now() } satisfies HubBroadcastEvent);
  }
}

export const hubEvents = new HubEventBus();
hubEvents.setMaxListeners(200);
