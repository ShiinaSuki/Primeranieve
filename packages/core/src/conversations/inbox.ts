import type { KyselyService } from '@fraqjs/plugin-kysely';
import { sql } from 'kysely';

import type {} from '#core/chat-store/schema.ts';
import { extractSearchableText } from '#core/chat-store/search.ts';
import type { ContactService } from '#core/contacts/service.ts';
import type { ChatContext } from '#core/context.ts';
import { AppError } from '#core/errors.ts';
import type { InboxItem, InboxReason, InboxSummary, InboxView } from '#core/model/inbox.ts';
import type { ChatMessage } from '#core/model/message.ts';
import { type Segment, summarize } from '#core/model/segment.ts';
import type {} from './schema.ts';

// Persisted values. Preserve all matches while showing a single primary reason per message.
const sources = { mention: 1, reply: 2, care: 4, keyword: 8, saved: 16 } satisfies Record<InboxReason, number>;

export function detectMentions(message: ChatMessage, selfUin: number | undefined) {
  let atMe = false;
  let replyMe = false;
  let atAll = false;
  if (message.peer.scene === 'group') {
    for (const segment of message.segments) {
      if (segment.type === 'mention') {
        if (segment.uin === null) atAll = true;
        else if (segment.uin === selfUin) atMe = true;
      } else if (segment.type === 'reply' && selfUin !== undefined && segment.senderUin === selfUin) replyMe = true;
    }
  }
  return { atMe, replyMe, atAll };
}

/** Entries reference stored messages. A read receipt never changes task status. */
export class MessageInbox {
  private readonly ctx: ChatContext;
  private readonly kysely: KyselyService;
  private readonly contacts: ContactService;
  private rules?: Promise<string[]>;

  constructor(ctx: ChatContext, kysely: KyselyService, contacts: ContactService) {
    this.ctx = ctx;
    this.kysely = kysely;
    this.contacts = contacts;
  }

  private get db() {
    return this.kysely.db;
  }

  private changed() {
    this.ctx.emit('store/inbox', {});
  }

  private keywords() {
    this.rules ??= this.db
      .selectFrom('primeranieve_keywords')
      .select('word')
      .orderBy('position')
      .execute()
      .then((rows) => rows.map((row) => row.word))
      .catch((error: unknown) => {
        this.rules = undefined;
        throw error;
      });
    return this.rules;
  }

  async setKeywords(words: string[]) {
    const unique = new Map<string, string>();
    for (const word of words) {
      const clean = word.normalize('NFKC').trim();
      if (clean) unique.set(clean.toLowerCase(), clean);
    }
    const keywords = Array.from(unique.values());
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('primeranieve_keywords').execute();
      if (keywords.length)
        await trx
          .insertInto('primeranieve_keywords')
          .values(keywords.map((word, position) => ({ word, position })))
          .execute();
    });
    this.rules = Promise.resolve(keywords);
    this.changed();
    return keywords;
  }

  /** Only called for new inbound messages and unread parts of initial sync, never for a search or a history page. */
  async capture(messages: readonly ChatMessage[], selfUin: number | undefined) {
    if (!messages.length) return;
    try {
      const rules = await this.keywords();
      const rows = [];
      for (const message of messages) {
        if (message.seq === null || message.outgoing || message.status !== 'sent') continue;
        const { atMe, replyMe } = detectMentions(message, selfUin);
        const care = this.contacts.friend(message.sender.uin)?.specialCare === true;
        const text = rules.length
          ? extractSearchableText(message.sender.uin, message.segments).normalize('NFKC').toLowerCase()
          : '';
        const keyword = rules.find((word) => text.includes(word.toLowerCase())) ?? null;
        const matches: InboxReason[] = [];
        if (atMe) matches.push('mention');
        if (replyMe) matches.push('reply');
        if (care) matches.push('care');
        if (keyword) matches.push('keyword');
        const reason = matches[0];
        if (reason)
          rows.push({
            message_id: message.id,
            reason,
            source_mask: matches.reduce((mask, source) => mask | sources[source], 0),
            keyword,
            added_at: message.time * 1000,
            remind_at: null,
            done_at: null,
          });
      }
      if (rows.length) {
        const result = await this.db
          .insertInto('primeranieve_inbox')
          .values(rows)
          .onConflict((c) => c.column('message_id').doNothing())
          .executeTakeFirst();
        if (result.numInsertedOrUpdatedRows) this.changed();
      }
    } catch (error) {
      this.ctx.logger.warn('Could not index incoming messages for the inbox', error);
    }
  }

  async summary(): Promise<InboxSummary> {
    const stats = await this.db
      .selectFrom('primeranieve_inbox')
      .select([
        sql<number>`count(*) filter(where done_at is null and remind_at is null)`.as('pending'),
        sql<number>`count(*) filter(where remind_at is not null)`.as('later'),
        sql<number>`count(*) filter(where done_at is not null)`.as('done'),
        sql<number | null>`min(remind_at)`.as('nextReminder'),
      ])
      .executeTakeFirstOrThrow();
    return { ...stats, keywords: await this.keywords() };
  }

  async list(options: { view: InboxView; reason?: InboxReason; cursor?: number | null; limit: number }) {
    const { view, reason, limit } = options;
    const offset = options.cursor ?? 0;
    let query = this.db
      .selectFrom('primeranieve_inbox as i')
      .innerJoin('cecilia_messages as m', 'm.id', 'i.message_id')
      .leftJoin('cecilia_conversations as c', (j) =>
        j.onRef('m.scene', '=', 'c.scene').onRef('m.peer_uin', '=', 'c.peer_uin'),
      )
      .select([
        'i.message_id',
        'i.reason',
        'i.keyword',
        'i.remind_at',
        'i.done_at',
        'm.scene',
        'm.peer_uin',
        'm.seq',
        'm.time',
        'm.sender_uin',
        'm.sender_name',
        'm.segments',
        'c.name',
      ])
      .where('m.status', '=', 'sent')
      .where('m.seq', 'is not', null);
    if (reason) query = query.where(sql<boolean>`(i.source_mask & ${sources[reason]}) <> 0`);
    if (view === 'done') query = query.where('i.done_at', 'is not', null).orderBy('i.done_at', 'desc');
    else if (view === 'later') query = query.where('i.remind_at', 'is not', null).orderBy('i.remind_at', 'asc');
    else query = query.where('i.done_at', 'is', null).where('i.remind_at', 'is', null).orderBy('i.added_at', 'desc');
    const rows = await query
      .orderBy('i.message_id', 'desc')
      .limit(limit + 1)
      .offset(offset)
      .execute();
    const items: InboxItem[] = rows.slice(0, limit).map((row) => {
      const peer = { scene: row.scene, uin: row.peer_uin };
      const conversationName = this.contacts.nameOf(peer) || row.name || String(peer.uin);
      return {
        id: row.message_id,
        peer,
        seq: row.seq as number,
        conversationName,
        sender: { uin: row.sender_uin, name: row.sender_name || String(row.sender_uin) },
        time: row.time,
        text: summarize(JSON.parse(row.segments) as Segment[]).slice(0, 600) || '[消息]',
        reason: reason ?? row.reason,
        keyword: row.keyword,
        remindAt: row.remind_at,
        doneAt: row.done_at,
      };
    });
    return { items, nextCursor: rows.length > limit ? offset + limit : null };
  }

  /** Re-adding an item restores it to pending without changing its original classification. */
  async save(id: number, remindAt?: number, markSaved = false) {
    const now = Date.now();
    if (remindAt !== undefined && remindAt <= now) throw new AppError('bad_request', '请选择未来的提醒时间');
    await this.db.transaction().execute(async (trx) => {
      const message = await trx
        .selectFrom('cecilia_messages')
        .select('id')
        .where('id', '=', id)
        .where('status', '=', 'sent')
        .where('seq', 'is not', null)
        .executeTakeFirst();
      if (!message) throw new AppError('bad_request', '原消息已不可用');
      const update = { added_at: now, remind_at: remindAt ?? null, done_at: null };
      await trx
        .insertInto('primeranieve_inbox')
        .values({ message_id: id, reason: 'saved', source_mask: sources.saved, keyword: null, ...update })
        .onConflict((c) =>
          c
            .column('message_id')
            .doUpdateSet(markSaved ? { ...update, source_mask: sql<number>`source_mask | ${sources.saved}` } : update),
        )
        .execute();
    });
    this.changed();
  }

  async complete(id: number) {
    const result = await this.db
      .updateTable('primeranieve_inbox')
      .set({ done_at: Date.now(), remind_at: null })
      .where('message_id', '=', id)
      .executeTakeFirst();
    if (!result.numUpdatedRows) throw new AppError('bad_request', '原消息已不可用');
    this.changed();
  }

  /** Atomically claim expired reminders so two connected windows cannot both deliver them. */
  async wake() {
    const now = Date.now();
    const ids = await this.db
      .updateTable('primeranieve_inbox')
      .set({ remind_at: null, added_at: now })
      .where('remind_at', '<=', now)
      .returning('message_id')
      .execute();
    if (!ids.length) return 0;
    this.changed();
    const target = await this.db
      .selectFrom('cecilia_messages')
      .selectAll()
      .where('id', '=', ids[0].message_id)
      .executeTakeFirst();
    if (target?.seq && target.status === 'sent') {
      const peer = { scene: target.scene, uin: target.peer_uin };
      this.ctx.emit('store/alert', {
        peer,
        seq: target.seq,
        time: Math.floor(now / 1000),
        conversationName: this.contacts.nameOf(peer) || String(peer.uin),
        senderName: target.sender_name,
        senderUin: target.sender_uin,
        body:
          ids.length > 1
            ? `有 ${ids.length} 条稍后提醒到期`
            : `稍后提醒：${summarize(JSON.parse(target.segments) as Segment[])}`,
      });
    }
    return ids.length;
  }
}
