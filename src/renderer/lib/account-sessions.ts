import type { AccountSession } from '@acidify/cecilia-core/model/account-sessions';
import type { Conversation } from '@acidify/cecilia-core/model/contact';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { type ShellOutputs, shell } from './rpc';

export type AccountProfile = ShellOutputs['accounts']['state']['profiles'][number];
export type AccountOwner = Pick<AccountProfile, 'id' | 'uin' | 'nickname'> & { current: boolean; offline: boolean };
export type ListedConversation = Conversation & { owner?: AccountOwner };
export type SwitchProfile = (id: string, peer?: Peer) => void;
const empty: AccountSession[] = [];

export function useSessions() {
  const state = useQuery({ ...shell.accounts.sessions.queryOptions(), enabled: false });
  return state.data?.kind === 'snapshot' ? state.data.sessions : empty;
}

/** Keep active keys compatible with the local draft, drop and extension APIs. */
export function listKey(conversation: ListedConversation) {
  const key = peerKey(conversation.peer);
  return conversation.owner && !conversation.owner.current ? otherPeerKey(conversation.owner.id, key) : key;
}

export function otherPeerKey(id: string, key: string) {
  return `${id}/${key}`;
}

export function useAccountRows(active: Conversation[]) {
  const accounts = useQuery(shell.accounts.state.queryOptions()).data;
  const sessions = useSessions();
  return useMemo(() => {
    const profiles = accounts?.profiles ?? [];
    const current = profiles.find((p) => p.id === accounts?.activeId);
    const others: AccountOwner[] = [];
    if (!accounts?.mergeConversations || !current || profiles.length < 2)
      return { rows: active, owner: undefined, others };
    const owner = { ...current, current: true, offline: false };
    const rows: ListedConversation[] = active.map((c) => ({ ...c, owner }));
    for (const profile of profiles) {
      if (profile.id === current.id) continue;
      const session = sessions.find((s) => s.id === profile.id);
      if (!session || (session.status.login !== 'online' && session.status.login !== 'offline')) continue;
      const account = { ...profile, current: false, offline: session.status.login === 'offline' };
      others.push(account);
      for (const conversation of session.conversations) rows.push({ ...conversation, owner: account });
    }
    rows.sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.time - a.time || (a.owner?.uin ?? 0) - (b.owner?.uin ?? 0),
    );
    return { rows, owner, others };
  }, [accounts, active, sessions]);
}
