import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import type { Peer } from '@acidify/cecilia-core/model/peer';

export interface WorkspaceActions {
  open: (peer: Peer, seq?: number) => Promise<boolean>;
  inbox: () => void;
  search: () => void;
  remind: (message: ChatMessage) => void;
}

let current: WorkspaceActions | undefined;

/** Bridge the account-scoped workspace to extension commands, even when no chat is mounted. */
export function registerWorkspace(actions: WorkspaceActions) {
  current = actions;
  return () => {
    if (current === actions) current = undefined;
  };
}

export function workspace() {
  return current;
}
