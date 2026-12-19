import type { AccountStatus } from '@acidify/cecilia-plugin-sdk/model';

import type { Conversation } from './contact.ts';
import { type Peer, samePeer } from './peer.ts';

/** Read-only overview. Only the selected account has a renderer RPC port. */
export interface AccountSession {
  id: string;
  status: AccountStatus;
  conversations: Conversation[];
}

export type ConversationChange =
  | { kind: 'list'; conversations: Conversation[] }
  | { kind: 'put'; conversation: Conversation }
  | { kind: 'delete'; peer: Peer };

export type SessionEvent =
  | { kind: 'snapshot'; sessions: AccountSession[] }
  | {
      kind: 'change';
      id: string;
      change: ConversationChange | { kind: 'status'; status: AccountStatus } | { kind: 'remove' };
    };

export function updateSessions(previous: AccountSession[], event: SessionEvent): AccountSession[] {
  if (event.kind === 'snapshot') return event.sessions;
  const { id, change } = event;
  if (change.kind === 'remove') return previous.filter((s) => s.id !== id);
  const index = previous.findIndex((s) => s.id === id);
  const current = previous[index] ?? { id, status: { login: 'logged-out', unread: 0 }, conversations: [] };
  let { status, conversations } = current;
  switch (change.kind) {
    case 'status':
      status = change.status;
      if (status.login === 'logged-out') conversations = [];
      break;
    case 'list':
      conversations = change.conversations;
      break;
    case 'put': {
      const i = conversations.findIndex((c) => samePeer(c.peer, change.conversation.peer));
      conversations = i === -1 ? [...conversations, change.conversation] : conversations.with(i, change.conversation);
      break;
    }
    case 'delete':
      conversations = conversations.filter((c) => !samePeer(c.peer, change.peer));
      break;
  }
  const next = { id, status, conversations };
  return index === -1 ? [...previous, next] : previous.with(index, next);
}

/** Keeps the latest snapshot for new windows and forwards only a delta for each subsequent change. */
export class SessionFeed {
  private sessions: AccountSession[] = [];
  private readonly listeners = new Set<(e: SessionEvent) => void>();
  private enabled = false;

  snapshot(): SessionEvent {
    return { kind: 'snapshot', sessions: this.enabled ? this.sessions : [] };
  }
  listen(fn: (e: SessionEvent) => void) {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }
  setEnabled(value: boolean) {
    if (this.enabled === value) return;
    this.enabled = value;
    this.emit(this.snapshot());
  }
  private emit(event: SessionEvent) {
    for (const listener of this.listeners) listener(event);
  }
  apply(event: SessionEvent) {
    this.sessions = updateSessions(this.sessions, event);
    if (this.enabled) this.emit(event);
  }
  change(id: string | null, change: Extract<SessionEvent, { kind: 'change' }>['change']) {
    if (id) this.apply({ kind: 'change', id, change });
  }
}
