import type { InboxItem } from '@acidify/cecilia-core/model/inbox';
import { chordLabel } from '@acidify/cecilia-core/model/keybinding';
import { productName } from '@acidify/cecilia-core/model/product';
import type { SearchKind } from '@acidify/cecilia-core/model/search';
import { Button } from '@heroui/react';
import { FileText, ImageIcon, Link2, Search } from 'lucide-react';

import { InboxPreview, type ReminderTarget } from '@/components/Inbox';
import { useKeybindings } from '@/lib/keybindings';
import { isMac } from '@/lib/preferences';

interface Props {
  onSearch: (kind?: SearchKind) => void;
  onInbox: () => void;
  onOpen: (item: InboxItem) => void;
  onRemind: (item: ReminderTarget) => void;
}

const shortcuts = [
  { id: 'image', label: '图片', icon: ImageIcon },
  { id: 'file', label: '文件', icon: FileText },
  { id: 'link', label: '链接', icon: Link2 },
] as const;

export default function ChatHome({ onSearch, onInbox, onOpen, onRemind }: Props) {
  const key = useKeybindings()['nav.globalSearch'][0];
  return (
    <section className="workspace-home relative isolate flex min-w-0 flex-1 flex-col">
      <div className="app-drag h-11 shrink-0" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[38rem] flex-col justify-center gap-7 px-7 pt-4 pb-14">
          <div className="flex flex-col items-center gap-5">
            <h1 className="select-none font-semibold text-[1.8rem] tracking-[-0.035em]">{productName}</h1>
            <button
              type="button"
              onClick={() => onSearch()}
              aria-label="全局搜索"
              className="flex h-[3.3rem] w-full cursor-pointer items-center gap-3 rounded-2xl border border-separator bg-surface px-4 text-left text-muted text-sm shadow-xs outline-none transition-shadow hover:shadow-sm focus-visible:ring-2 focus-visible:ring-focus"
            >
              <Search className="size-[18px]" />
              <span className="min-w-0 flex-1 truncate">搜索消息、联系人和群聊</span>
              {key && <kbd className="rounded-md bg-default px-2 py-1 font-mono text-xs">{chordLabel(key, isMac)}</kbd>}
            </button>
            <div className="flex items-center justify-center gap-3">
              {shortcuts.map(({ id, label, icon: Icon }) => (
                <Button
                  variant="ghost"
                  key={id}
                  onPress={() => onSearch(id)}
                  size="sm"
                  className="gap-2 rounded-xl px-3 font-normal text-muted hover:text-foreground"
                >
                  <Icon className="size-4" />
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <InboxPreview onOpen={onOpen} onView={onInbox} onRemind={onRemind} />
        </div>
      </div>
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-1/3 w-full text-accent"
        viewBox="0 0 900 260"
        preserveAspectRatio="none"
      >
        <path
          fill="currentColor"
          opacity=".045"
          d="M0 125 115 76 215 133 266 114 375 163 530 113 588 139 775 26 900 91V260H0Z"
        />
        <path
          fill="currentColor"
          opacity=".06"
          d="M0 165 136 117 207 156 268 131 435 213 530 156 613 188 824 84 900 120V260H0Z"
        />
        <path
          fill="currentColor"
          opacity=".065"
          d="M0 215 147 178 282 218 363 196 457 225 567 210 721 155 774 168 900 137V260H0Z"
        />
      </svg>
    </section>
  );
}
