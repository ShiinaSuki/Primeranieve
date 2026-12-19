import type { ConversationService } from '@acidify/cecilia-core/conversations/service';
import { inboxReasons, inboxViews, maxInboxKeywords, maxKeywordLength } from '@acidify/cecilia-core/model/inbox';
import { z } from 'zod';

import { peerInput, publicProcedure } from '../procedures.ts';

export function conversationRoutes(conversations: ConversationService) {
  return {
    list: publicProcedure.query(() => conversations.list()),
    inboxSummary: publicProcedure.query(() => conversations.inbox.summary()),
    inbox: publicProcedure
      .input(
        z.object({
          view: z.enum(inboxViews),
          reason: z.enum(inboxReasons).optional(),
          limit: z.number().int().min(1).max(60).default(30),
          cursor: z.number().int().nonnegative().nullish(),
        }),
      )
      .query(({ input }) => conversations.inbox.list(input)),
    saveTask: publicProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          remindAt: z.number().int().positive().optional(),
          markSaved: z.boolean().optional(),
        }),
      )
      .mutation(({ input }) => conversations.inbox.save(input.id, input.remindAt, input.markSaved)),
    completeTask: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(({ input }) => conversations.inbox.complete(input.id)),
    wakeReminders: publicProcedure.mutation(() => conversations.inbox.wake()),
    setKeywords: publicProcedure
      .input(z.array(z.string().trim().min(1).max(maxKeywordLength)).max(maxInboxKeywords))
      .mutation(({ input }) => conversations.inbox.setKeywords(input)),
    markRead: publicProcedure
      .input(z.object({ peer: peerInput }))
      .mutation(({ input }) => conversations.markRead(input.peer)),
    markAssistantRead: publicProcedure.mutation(() => conversations.markAssistantRead()),
    setPinned: publicProcedure
      .input(z.object({ peer: peerInput, pinned: z.boolean() }))
      .mutation(({ input }) => conversations.updatePinned(input.peer, input.pinned)),
  };
}
