import { essentialExtensionIds } from '@acidify/cecilia-core/model/extension';
import { toast } from '@heroui/react';
import { BellPlus, Inbox, Search } from 'lucide-react';

import { invalidateInbox } from '@/lib/cache';
import type { RendererExtensionDefinition } from '@/lib/extensions/types';
import { coreClient, errorMessage } from '@/lib/rpc';
import { workspace } from '@/lib/workspace';

export const inboxEssentialExtension: RendererExtensionDefinition = {
  id: essentialExtensionIds.inbox,
  activate(ctx) {
    ctx.commands.register({
      id: 'inbox.open',
      title: '打开收件箱',
      category: '导航',
      icon: <Inbox className="size-4" />,
      run: () => workspace()?.inbox(),
    });
    ctx.commands.register({
      id: 'search.global',
      title: '全局搜索',
      category: '导航',
      icon: <Search className="size-4" />,
      run: () => workspace()?.search(),
    });
    ctx.menus.register('menu.message', {
      id: 'inbox.save',
      label: '加入收件箱',
      icon: <Inbox className="size-3.5" />,
      priority: 76,
      when: ({ message }) => Boolean(message && message.id > 0 && message.seq && message.status === 'sent'),
      onAction: async ({ message }) => {
        if (!message) return;
        try {
          await coreClient.conversations.saveTask.mutate({ id: message.id, markSaved: true });
          invalidateInbox();
          toast('已加入收件箱');
        } catch (error) {
          toast.danger(errorMessage(error));
        }
      },
    });
    ctx.menus.register('menu.message', {
      id: 'inbox.remind',
      label: '稍后提醒',
      icon: <BellPlus className="size-3.5" />,
      priority: 75,
      when: ({ message }) => Boolean(message && message.id > 0 && message.seq && message.status === 'sent'),
      onAction: ({ message }) => {
        if (message) workspace()?.remind(message);
      },
    });
  },
};
