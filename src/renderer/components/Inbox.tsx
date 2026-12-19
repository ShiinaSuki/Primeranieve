import {
  type InboxItem,
  type InboxReason,
  type InboxSummary,
  type InboxView,
  inboxReasons,
  inboxViews,
  maxInboxKeywords,
  maxKeywordLength,
} from '@acidify/cecilia-core/model/inbox';
import { Button, Input, Modal, Spinner, TextField, toast } from '@heroui/react';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  AtSign,
  Bell,
  Check,
  ChevronRight,
  CircleCheck,
  Clock3,
  CornerUpLeft,
  Hash,
  Inbox,
  Plus,
  Reply,
  Star,
  TimerReset,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import PeerAvatar from '@/components/PeerAvatar';
import { invalidateInbox } from '@/lib/cache';
import { messageTime } from '@/lib/format';
import { hasCustomWindowControls } from '@/lib/preferences';
import { core, coreClient, errorMessage } from '@/lib/rpc';

const buckets = {
  pending: {
    label: '待处理',
    icon: Inbox,
    empty: '没有待处理的消息',
    hint: '右键任意消息，选择「加入收件箱」即可留到稍后处理。',
  },
  later: {
    label: '稍后提醒',
    icon: Clock3,
    empty: '还没有提醒',
    hint: '在消息菜单或收件箱中选择「稍后提醒」，到时会重新出现在待处理列表。',
  },
  done: {
    label: '已完成',
    icon: CircleCheck,
    empty: '还没有已完成的消息',
    hint: '在待处理列表中点按对勾，即可完成一条消息。',
  },
} satisfies Record<InboxView, { label: string; icon: typeof Inbox; empty: string; hint: string }>;
const reasons = {
  mention: { label: '提到我', icon: AtSign },
  reply: { label: '回复我', icon: Reply },
  care: { label: '特别关心', icon: Star },
  keyword: { label: '关键词', icon: Hash },
  saved: { label: '手动添加', icon: Inbox },
} satisfies Record<InboxReason, { label: string; icon: typeof Inbox }>;
export type InboxSelection = { view: InboxView; reason?: InboxReason };
export type ReminderTarget = Pick<InboxItem, 'id' | 'text' | 'remindAt'>;

export function useInboxSummary() {
  const summary = useQuery(core.conversations.inboxSummary.queryOptions());
  const {
    mutate: wake,
    isPending,
    isError,
  } = useMutation({
    ...core.conversations.wakeReminders.mutationOptions(),
    onSuccess: (count) => {
      invalidateInbox();
      if (count > 0 && document.hasFocus()) toast(`${count} 条稍后提醒已回到收件箱`);
    },
  });
  const due = summary.data?.nextReminder;
  useEffect(() => {
    if (!due || isPending) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      clearTimeout(timer);
      const wait = due - Date.now();
      if (wait <= 0) timer = setTimeout(() => wake(), isError ? 30000 : 250);
      else timer = setTimeout(check, Math.min(wait, 60000));
    };
    check();
    window.addEventListener('focus', check);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', check);
    };
  }, [due, isError, isPending, wake]);
  return summary;
}

export function InboxSidebar({
  selection,
  summary,
  onChange,
  onEdit,
}: {
  selection: InboxSelection;
  summary?: InboxSummary;
  onChange: (value: InboxSelection) => void;
  onEdit: () => void;
}) {
  return (
    <nav className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-4" aria-label="收件箱分类">
      <h2 className="mb-3 mt-2 px-2 font-semibold text-lg tracking-tight">收件箱</h2>
      {inboxViews.map((view) => {
        const { label, icon: Icon } = buckets[view];
        const active = selection.view === view;
        return (
          <Button
            key={view}
            variant="ghost"
            aria-pressed={active}
            onPress={() => onChange({ view })}
            className={`mb-1 h-10 w-full justify-start gap-3 rounded-xl px-3 text-sm ${active ? 'workspace-row-selected font-semibold' : 'text-foreground'}`}
          >
            <Icon className="size-4" />
            {label}
            <span className="ml-auto font-normal text-xs tabular-nums opacity-75">{summary?.[view] ?? '–'}</span>
          </Button>
        );
      })}
      <div className="mb-2 mt-5 flex items-center justify-between px-2 text-muted text-xs">
        消息来源
        {selection.reason && (
          <button
            type="button"
            className="cursor-pointer rounded px-1.5 py-1 text-foreground hover:bg-default-hover"
            onClick={() => onChange({ view: selection.view })}
          >
            清除筛选
          </button>
        )}
      </div>
      {inboxReasons.map((reason) => {
        const { label, icon: Icon } = reasons[reason];
        const active = selection.reason === reason;
        return (
          <Button
            key={reason}
            variant="ghost"
            aria-pressed={active}
            onPress={() => onChange({ view: selection.view, reason: active ? undefined : reason })}
            className={`h-9 w-full justify-start gap-3 rounded-xl px-3 font-normal text-sm ${active ? 'bg-default text-foreground' : 'text-muted hover:text-foreground'}`}
          >
            <Icon className="size-4" />
            {label}
            {active && <Check className="ml-auto size-4" />}
          </Button>
        );
      })}
      <div className="mt-auto pt-6">
        <Button variant="secondary" onPress={onEdit} className="h-10 w-full justify-start gap-2 rounded-xl text-sm">
          <Hash className="size-4" />
          关注关键词
          <span className="ml-auto font-normal text-muted text-xs tabular-nums">{summary?.keywords.length ?? 0}</span>
          <ChevronRight className="size-3.5 text-muted" />
        </Button>
      </div>
    </nav>
  );
}

interface RowProps {
  item: InboxItem;
  onOpen: (item: InboxItem) => void;
  onRemind: (item: ReminderTarget) => void;
}

function TaskRow({ item, onOpen, onRemind }: RowProps) {
  const { label, icon: Icon } = reasons[item.reason];
  const detail = item.keyword ? `命中关键词「${item.keyword}」` : label;
  const done = item.doneAt !== null;
  const later = item.remindAt !== null;
  const change = useMutation({
    mutationFn: async (restore: boolean) => {
      if (restore) await coreClient.conversations.saveTask.mutate({ id: item.id });
      else await coreClient.conversations.completeTask.mutate({ id: item.id });
    },
    onSuccess: invalidateInbox,
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const finishLabel = done ? '恢复到待处理' : '标为完成';
  return (
    <div className="group flex min-w-0 items-center gap-1 px-3 py-2 transition-colors hover:bg-default-hover/45">
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 rounded-xl p-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-focus"
        onClick={() => onOpen(item)}
      >
        <PeerAvatar peer={item.peer} name={item.conversationName} size="sm" />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
          <div className="flex w-full min-w-0 items-center gap-2">
            <span className="truncate font-semibold text-sm">{item.conversationName}</span>
            <span title={detail} className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted">
              <Icon className="size-3" />
              {item.reason === 'keyword' && item.keyword ? (
                <span className="max-w-20 truncate">{item.keyword}</span>
              ) : (
                label
              )}
            </span>
            <span className="ml-auto shrink-0 text-[11px] text-muted tabular-nums">{messageTime(item.time)}</span>
          </div>
          <p
            className={`line-clamp-2 max-w-full wrap-anywhere text-[13px] leading-5 ${done ? 'text-muted' : 'text-foreground/85'}`}
          >
            {item.peer.scene === 'group' && <span className="text-muted">{item.sender.name}：</span>}
            {item.text}
          </p>
          {item.remindAt !== null && (
            <span className="mt-1 flex items-center gap-1 text-muted text-xs tabular-nums">
              <Bell className="size-3" />
              {messageTime(item.remindAt / 1000)} 提醒
            </span>
          )}
        </div>
      </button>
      <div className="flex shrink-0 items-center gap-0.5">
        {!done && (
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={later ? '修改提醒' : '稍后提醒'}
            onPress={() => onRemind(item)}
            className="size-8 rounded-lg text-muted hover:text-foreground"
          >
            <Clock3 className="size-4" />
          </Button>
        )}
        {later && (
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="取消提醒并移回待处理"
            isDisabled={change.isPending}
            onPress={() => change.mutate(true)}
            className="size-8 rounded-lg text-muted"
          >
            <TimerReset className="size-4" />
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          aria-label={finishLabel}
          isPending={change.isPending}
          onPress={() => change.mutate(done)}
          className="size-8 rounded-lg text-muted hover:bg-success-soft hover:text-success-soft-foreground"
        >
          {done ? <CornerUpLeft className="size-4" /> : <CircleCheck className="size-[18px]" />}
        </Button>
      </div>
    </div>
  );
}

export function InboxPane({
  selection,
  onOpen,
  onRemind,
  scroll,
}: Omit<RowProps, 'item'> & { selection: InboxSelection; scroll: { current: number } }) {
  const container = useRef<HTMLDivElement>(null);
  const { view, reason } = selection;
  const meta = buckets[view];
  const list = useInfiniteQuery(
    core.conversations.inbox.infiniteQueryOptions({ view, reason }, { getNextPageParam: (p) => p.nextCursor }),
  );
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const Empty = meta.icon;
  const sectionKey = view + (reason ?? '');
  useLayoutEffect(() => {
    if (!list.isPending && container.current) container.current.scrollTop = scroll.current;
  }, [list.isPending, scroll]);
  return (
    <section className="flex min-w-0 flex-1 flex-col bg-background">
      <header
        className={`app-drag flex h-16 shrink-0 items-center gap-3 border-separator border-b pl-6 ${hasCustomWindowControls ? 'pr-[148px]' : 'pr-6'}`}
      >
        <h2 className="font-semibold text-base">{meta.label}</h2>
        {reason && <span className="text-muted text-sm">{reasons[reason].label}</span>}
      </header>
      <div
        key={sectionKey}
        ref={container}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          scroll.current = event.currentTarget.scrollTop;
        }}
      >
        <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-3 px-5 py-5">
          {list.isPending ? (
            <Spinner className="m-auto" />
          ) : list.isError ? (
            <div className="m-auto flex flex-col items-center gap-3 text-danger text-sm">
              {errorMessage(list.error)}
              <Button size="sm" variant="secondary" onPress={() => void list.refetch()}>
                重试
              </Button>
            </div>
          ) : !rows.length ? (
            <div className="m-auto flex max-w-xs flex-col items-center gap-2 pb-10 text-center">
              <Empty className="mb-2 size-9 text-muted opacity-60" strokeWidth={1.5} />
              <p className="font-medium text-sm">{reason ? '没有符合筛选条件的消息' : meta.empty}</p>
              <p className="text-muted text-xs leading-5">{reason ? '切换消息来源或清除筛选条件。' : meta.hint}</p>
            </div>
          ) : (
            <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
              {rows.map((item) => (
                <TaskRow key={item.id} item={item} onOpen={onOpen} onRemind={onRemind} />
              ))}
            </div>
          )}
          {list.hasNextPage && (
            <Button
              size="sm"
              variant="secondary"
              className="self-center"
              isPending={list.isFetchingNextPage}
              onPress={() => void list.fetchNextPage()}
            >
              加载更多
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}

export function InboxPreview({ onOpen, onRemind, onView }: Omit<RowProps, 'item'> & { onView: () => void }) {
  const list = useInfiniteQuery(
    core.conversations.inbox.infiniteQueryOptions(
      { view: 'pending', limit: 3 },
      { getNextPageParam: (p) => p.nextCursor },
    ),
  );
  const rows = list.data?.pages[0]?.items;
  if (!rows?.length) return null;
  return (
    <div className="flex w-full flex-col gap-2.5">
      <div className="flex items-center justify-between px-1">
        <span className="inline-flex items-center gap-2 font-medium text-sm">
          <Inbox className="size-4 text-muted" />
          待处理
        </span>
        <Button variant="ghost" size="sm" onPress={onView} className="gap-1 px-2 text-muted text-xs">
          收件箱
          <ArrowUpRight className="size-3.5" />
        </Button>
      </div>
      <div className="divide-y divide-separator overflow-hidden rounded-2xl border border-separator bg-surface">
        {rows.map((item) => (
          <TaskRow key={item.id} item={item} onOpen={onOpen} onRemind={onRemind} />
        ))}
      </div>
    </div>
  );
}

export function KeywordDialog({ keywords, onClose }: { keywords: string[]; onClose: () => void }) {
  const [words, setWords] = useState(keywords);
  const [input, setInput] = useState('');
  const save = useMutation({
    ...core.conversations.setKeywords.mutationOptions(),
    onSuccess: () => {
      invalidateInbox();
      onClose();
    },
  });
  const clean = input.trim().normalize('NFKC');
  const duplicate = words.some((w) => w.toLowerCase() === clean.toLowerCase());
  const canAdd = !!clean && !duplicate && words.length < maxInboxKeywords && clean.length <= maxKeywordLength;
  const add = () => {
    if (canAdd) {
      setWords([...words, clean]);
      setInput('');
    }
  };
  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()} className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog aria-label="关注关键词" className="w-[26rem] max-w-full gap-4 p-6">
          <div>
            <h2 className="font-semibold text-lg">关注关键词</h2>
            <p className="mt-1.5 text-muted text-sm leading-5">
              收到包含任一关键词的新消息时，自动加入收件箱。仅对当前账号生效。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <TextField className="min-w-0 flex-1" aria-label="新关键词" value={input} onChange={setInput}>
              <Input
                autoFocus
                placeholder="输入关键词，回车添加"
                maxLength={maxKeywordLength}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    add();
                  }
                }}
              />
            </TextField>
            <Button isIconOnly variant="secondary" aria-label="添加关键词" isDisabled={!canAdd} onPress={add}>
              <Plus className="size-4" />
            </Button>
          </div>
          <div className="flex max-h-[30vh] min-h-6 flex-wrap gap-2 overflow-y-auto">
            {words.map((word) => (
              <button
                key={word}
                type="button"
                aria-label={`移除 ${word}`}
                className="flex max-w-full cursor-pointer items-center gap-2 rounded-lg bg-default px-2.5 py-1.5 text-xs hover:bg-default-hover"
                onClick={() => setWords(words.filter((w) => w !== word))}
              >
                <span className="truncate">{word}</span>
                <X className="size-3.5 shrink-0" />
              </button>
            ))}
          </div>
          {save.error && <p className="text-danger text-xs">{errorMessage(save.error)}</p>}
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-muted text-xs tabular-nums">
              {duplicate ? '已添加此关键词' : `${words.length} / ${maxInboxKeywords}`}
            </span>
            <Button size="sm" variant="secondary" onPress={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              isPending={save.isPending}
              isDisabled={!!clean && !canAdd && !duplicate}
              onPress={() => save.mutate(canAdd ? [...words, clean] : words)}
            >
              保存
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

function toLocalTime(at: number) {
  const date = new Date(at);
  return new Date(at - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function ReminderDialog({ target, onClose }: { target: ReminderTarget; onClose: () => void }) {
  const [now] = useState(Date.now);
  const nextDay = new Date(now);
  nextDay.setDate(nextDay.getDate() + 1);
  nextDay.setHours(9, 0, 0, 0);
  const [value, setValue] = useState(toLocalTime(target.remindAt ?? now + 30 * 60_000));
  const save = useMutation({
    ...core.conversations.saveTask.mutationOptions(),
    onSuccess: () => {
      invalidateInbox();
      toast('已设置提醒');
      onClose();
    },
  });
  const time = new Date(value).getTime();
  const presets = [
    ['10 分钟后', now + 10 * 60_000],
    ['1 小时后', now + 3600_000],
    ['明早 9 点', nextDay.getTime()],
  ] as const;
  return (
    <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()} className="app-no-drag">
      <Modal.Container>
        <Modal.Dialog aria-label="稍后提醒" className="w-[26rem] max-w-full gap-4 p-6">
          <div>
            <h2 className="font-semibold text-lg">稍后提醒</h2>
            <p className="mt-1 line-clamp-2 wrap-anywhere text-muted text-sm">{target.text}</p>
          </div>
          <div className="flex gap-2">
            {presets.map(([title, at]) => (
              <Button
                key={title}
                variant="secondary"
                size="sm"
                className="flex-1"
                onPress={() => setValue(toLocalTime(at))}
              >
                {title}
              </Button>
            ))}
          </div>
          <label className="flex flex-col gap-2 text-sm">
            提醒时间
            <input
              type="datetime-local"
              min={toLocalTime(now)}
              aria-label="提醒时间"
              className="workspace-field h-10 w-full"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
          {save.error && <p className="text-danger text-xs">{errorMessage(save.error)}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button size="sm" variant="secondary" onPress={onClose}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              isPending={save.isPending}
              isDisabled={!(time > now)}
              onPress={() => save.mutate({ id: target.id, remindAt: time })}
            >
              设置提醒
            </Button>
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
