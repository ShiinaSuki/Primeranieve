import type { Peer } from './peer.ts';

export const inboxReasons = ['mention', 'reply', 'care', 'keyword', 'saved'] as const;
export type InboxReason = (typeof inboxReasons)[number];
export const inboxViews = ['pending', 'later', 'done'] as const;
export type InboxView = (typeof inboxViews)[number];

export interface InboxItem {
  id: number;
  peer: Peer;
  seq: number;
  conversationName: string;
  sender: { name: string; uin: number };
  text: string;
  time: number;
  reason: InboxReason;
  keyword: string | null;
  /** Epoch milliseconds. Message timestamps use seconds. */
  remindAt: number | null;
  doneAt: number | null;
}

export interface InboxSummary {
  pending: number;
  later: number;
  done: number;
  nextReminder: number | null;
  keywords: string[];
}

export const maxInboxKeywords = 20;
export const maxKeywordLength = 48;
