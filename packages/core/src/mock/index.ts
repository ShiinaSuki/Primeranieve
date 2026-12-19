import { KyselyService } from '@fraqjs/plugin-kysely';

import type {} from '#core/chat-store/schema.ts';
import { ChatClient } from '#core/client/service.ts';
import { definePlugin } from '#core/context.ts';
import { MockClient, type MockOptions } from './service.ts';

/** Provides a made-up ChatClient for development. Installed instead of the acidify plugin. */
export const MockPlugin = definePlugin({
  name: 'mock',
  inject: { kysely: KyselyService },
  provides: [ChatClient],
  apply(ctx, options?: MockOptions) {
    ctx.provide(ChatClient, new MockClient(ctx, options));
  },
  async start(ctx) {
    const client = ctx.resolve(ChatClient) as MockClient;
    const tails = await ctx.kysely.db
      .selectFrom('cecilia_messages')
      .select(['scene', 'peer_uin'])
      .select((eb) => eb.fn.max<number>('seq').as('last'))
      .where('seq', 'is not', null)
      .groupBy(['scene', 'peer_uin'])
      .execute();
    client.resume(tails);
    client.startChatter();
    void client.login();
  },
});
