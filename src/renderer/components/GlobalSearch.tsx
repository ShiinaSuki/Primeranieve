import { type Conversation, friendName, groupName } from '@acidify/cecilia-core/model/contact';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import {
  buildSearchSnippet,
  type MessageSearchHit,
  maxSearchQueryLength,
  type SearchKind,
} from '@acidify/cecilia-core/model/search';
import { Button, Input, Modal, Spinner, Tabs, TextField } from '@heroui/react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  CornerDownLeft,
  FileText,
  ImageIcon,
  Link2,
  Mic,
  Search,
  SlidersHorizontal,
  Video,
  X,
} from 'lucide-react';
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { VList, type VListHandle } from 'virtua';

import PeerAvatar from '@/components/PeerAvatar';
import { messageTime } from '@/lib/format';
import { chatImageOptions } from '@/lib/image-cache';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

export type Scope = 'all' | 'people' | 'messages' | SearchKind;
const scopes = {
  all: '全部',
  people: '联系人与群',
  messages: '消息',
  image: '图片',
  file: '文件',
  link: '链接',
  video: '视频',
  record: '语音',
} satisfies Record<Scope, string>;
const icons = { image: ImageIcon, file: FileText, link: Link2, video: Video, record: Mic } satisfies Record<
  SearchKind,
  typeof FileText
>;
interface Person {
  type: 'person';
  peer: Peer;
  name: string;
  names: string[];
  tier: number;
}
type Row = Person | { type: 'message'; hit: MessageSearchHit };
interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSelect: (peer: Peer, seq?: number) => void;
  conversations: Conversation[];
  online: boolean;
  initial?: { query: string; scope: Scope };
}

function Thumbnail({ id }: { id: string }) {
  const { data } = useQuery({ ...chatImageOptions(id), retry: false });
  return data ? (
    <img alt="" src={data} className="size-10 shrink-0 rounded-lg object-cover" />
  ) : (
    <ImageIcon className="size-5 text-muted" />
  );
}

function Highlight({ text, query }: { text: string; query: string }) {
  const snippet = buildSearchSnippet(text, query);
  return (
    <>
      {snippet.leadingEllipsis && '…'}
      {snippet.pieces.map((piece) =>
        piece.matched ? (
          <mark className="rounded-xs bg-accent-soft px-0.5 text-accent-soft-foreground" key={piece.offset}>
            {piece.text}
          </mark>
        ) : (
          piece.text
        ),
      )}
      {snippet.trailingEllipsis && '…'}
    </>
  );
}

function Hit({ hit, name, query }: { hit: MessageSearchHit; name: string; query: string }) {
  const Icon = hit.kind ? icons[hit.kind] : undefined;
  return (
    <>
      {hit.imageId ? <Thumbnail id={hit.imageId} /> : <PeerAvatar peer={hit.peer} name={name} size="sm" />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate font-medium text-sm">{name}</span>
          {(hit.peer.scene === 'group' || hit.outgoing) && (
            <span className="truncate text-muted text-xs">{hit.outgoing ? '我' : hit.sender.name}</span>
          )}
          <span className="ml-auto shrink-0 text-muted text-xs tabular-nums">{messageTime(hit.time)}</span>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-muted text-xs leading-5">
          {Icon && !hit.imageId && <Icon className="size-3.5 shrink-0" />}
          <span className="truncate">
            <Highlight query={query} text={hit.text} />
          </span>
        </div>
      </div>
    </>
  );
}

function localMidnight(value: string, next = false) {
  if (!value) return undefined;
  const date = new Date(`${value}T00:00:00`);
  if (next) date.setDate(date.getDate() + 1);
  return Math.floor(date.getTime() / 1000);
}

export default function GlobalSearch({ isOpen, onClose, onSelect, conversations, online, initial }: Props) {
  const [scope, setScope] = useState<Scope>('all');
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const [sender, setSender] = useState('');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [debounced, setDebounced] = useState({ query: '', sender: '' });
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const list = useRef<VListHandle>(null);
  const prior = useRef<Props['initial']>(undefined);
  const pendingEnter = useRef<string | undefined>(undefined);
  const savedOffset = useRef(0);
  const attachList = useCallback((handle: VListHandle | null) => {
    list.current = handle;
    if (handle && savedOffset.current) {
      requestAnimationFrame(() => {
        if (list.current === handle) handle.scrollTo(savedOffset.current);
      });
    }
  }, []);
  const resetFilters = () => {
    setSender('');
    setStart('');
    setEnd('');
  };
  useEffect(() => {
    if (!isOpen) return;
    if (initial && prior.current !== initial) {
      prior.current = initial;
      savedOffset.current = 0;
      setQuery(initial.query);
      setScope(initial.scope);
      setFilterOpen(false);
      setSender('');
      setStart('');
      setEnd('');
      setActive(0);
    }
    const frame = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen, initial]);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced({ query: query.trim(), sender: sender.trim() }), 150);
    return () => clearTimeout(timer);
  }, [query, sender]);
  const term = debounced.query;
  const waiting = term !== query.trim() || debounced.sender !== sender.trim();
  const filtered = Boolean(sender.trim() || start || end);
  const hasPeople = scope === 'people' || (scope === 'all' && !filtered);
  const kind = scope === 'people' || scope === 'all' || scope === 'messages' ? undefined : scope;
  const invalidDate = !!start && !!end && start > end;
  const canSearch = scope !== 'people' && !invalidDate && Boolean(term || kind || filtered);
  const friends = useQuery({ ...core.contacts.friends.queryOptions(), enabled: isOpen && online && hasPeople }).data;
  const groups = useQuery({ ...core.contacts.groups.queryOptions(), enabled: isOpen && online && hasPeople }).data;
  const byKey = useMemo(() => new Map(conversations.map((c) => [peerKey(c.peer), c.name])), [conversations]);
  const people = useMemo(() => {
    if (!isOpen || !hasPeople) return [];
    const entries = new Map<string, Person>();
    const add = (peer: Peer, name: string, ...names: string[]) => {
      const id = peerKey(peer);
      const old = entries.get(id);
      if (old) old.names.push(name, ...names);
      else entries.set(id, { type: 'person', peer, name, names: [name, ...names], tier: byKey.has(id) ? 0 : 1 });
    };
    for (const c of conversations) add(c.peer, c.name);
    for (const f of friends ?? []) add({ scene: 'friend', uin: f.uin }, friendName(f), f.nickname, f.remark, f.qid);
    for (const g of groups ?? []) add({ scene: 'group', uin: g.uin }, groupName(g), g.name, g.remark);
    return [...entries.values()];
  }, [byKey, conversations, friends, groups, hasPeople, isOpen]);
  const index = useMemo(
    () =>
      isOpen && hasPeople
        ? new SearchIndex(people, (person) => ({ names: person.names, number: person.peer.uin, tier: person.tier }))
        : undefined,
    [people, isOpen, hasPeople],
  );
  const results = useInfiniteQuery({
    ...core.messages.search.infiniteQueryOptions(
      {
        query: term,
        kind,
        sender: debounced.sender || undefined,
        after: localMidnight(start),
        before: localMidnight(end, true),
      },
      { getNextPageParam: (page) => page.nextCursor },
    ),
    enabled: isOpen && canSearch,
    refetchInterval: (q) => (isOpen && canSearch && q.state.data?.pages[0]?.indexing ? 1400 : false),
  });
  const hits = useMemo(() => {
    if (!canSearch) return [];
    const unique = new Map<number, MessageSearchHit>();
    for (const page of results.data?.pages ?? []) for (const hit of page.items) unique.set(hit.id, hit);
    return [...unique.values()];
  }, [canSearch, results.data]);
  const contacts = useMemo(() => {
    const matches = index?.search(term) ?? [];
    return scope === 'people' ? matches : matches.slice(0, term ? 4 : 6);
  }, [term, scope, index]);
  const rows = useMemo<Row[]>(
    () => [...contacts, ...hits.map((hit) => ({ type: 'message' as const, hit }))],
    [contacts, hits],
  );
  const resetKey = JSON.stringify([scope, term, debounced.sender, start, end]);
  const lastReset = useRef(resetKey);
  useEffect(() => {
    if (resetKey === lastReset.current) return;
    lastReset.current = resetKey;
    savedOffset.current = 0;
    list.current?.scrollTo(0);
    setActive(0);
  }, [resetKey]);
  const selected = Math.max(0, Math.min(active, rows.length - 1));
  const choose = useCallback(
    (row: Row, index: number) => {
      if (waiting) return;
      savedOffset.current = list.current?.scrollOffset ?? 0;
      setActive(index);
      if (row.type === 'person') onSelect(row.peer);
      else onSelect(row.hit.peer, row.hit.seq);
    },
    [waiting, onSelect],
  );
  const inputKey = JSON.stringify([scope, query.trim(), sender.trim(), start, end]);
  const loading = waiting || (canSearch && results.isPending && !rows.length);
  useEffect(() => {
    if (!pendingEnter.current) return;
    if (!isOpen || pendingEnter.current !== inputKey) {
      pendingEnter.current = undefined;
      return;
    }
    if (loading) return;
    pendingEnter.current = undefined;
    if (rows[0]) choose(rows[0], 0);
  }, [isOpen, inputKey, loading, rows, choose]);
  const more = () => {
    if (canSearch && results.hasNextPage && !results.isFetching && !results.isFetchNextPageError)
      void results.fetchNextPage();
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (loading) {
        pendingEnter.current = inputKey;
        if (waiting) setDebounced({ query: query.trim(), sender: sender.trim() });
      } else if (rows[selected]) choose(rows[selected], selected);
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
      setActive(next);
      list.current?.scrollToIndex(next, { align: 'nearest' });
      if (next >= rows.length - 3) more();
    }
  };
  const changeScope = (key: Scope) => {
    setScope(key);
    if (key === 'people') {
      resetFilters();
      setFilterOpen(false);
    }
    inputRef.current?.focus();
  };
  return (
    <Modal.Backdrop isOpen={isOpen} onOpenChange={(open) => !open && onClose()} isDismissable className="app-no-drag">
      <Modal.Container placement="center">
        <Modal.Dialog
          aria-label="全局搜索"
          className="flex h-[min(35rem,calc(100dvh-4rem))] w-[40rem] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0"
        >
          <div className="flex shrink-0 items-center gap-2 px-4 py-3">
            <Search className="size-5 shrink-0 text-muted" />
            <TextField className="min-w-0 flex-1" aria-label="搜索所有聊天记录" value={query} onChange={setQuery}>
              <Input
                ref={inputRef}
                autoFocus
                maxLength={maxSearchQueryLength}
                onKeyDown={keys}
                placeholder={scope === 'people' ? '搜索昵称、备注、拼音或 QQ 号' : '搜索消息、联系人和群聊'}
                className="w-full border-0 bg-transparent px-1 text-base shadow-none ring-0 focus:ring-0"
              />
            </TextField>
            {query && (
              <Button
                size="sm"
                isIconOnly
                variant="ghost"
                aria-label="清空关键词"
                onPress={() => {
                  setQuery('');
                  inputRef.current?.focus();
                }}
              >
                <X className="size-4" />
              </Button>
            )}
            {scope !== 'people' && (
              <Button
                variant={filterOpen || filtered ? 'secondary' : 'ghost'}
                size="sm"
                aria-expanded={filterOpen}
                onPress={() => setFilterOpen((v) => !v)}
              >
                <SlidersHorizontal className="size-3.5" />
                {filtered ? '已筛选' : '筛选'}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              aria-label="关闭全局搜索"
              onPress={onClose}
              className="h-7 min-w-0 px-2 font-mono text-muted text-xs"
            >
              Esc
            </Button>
          </div>
          <Tabs
            className="mx-4 shrink-0 gap-0"
            selectedKey={scope}
            onSelectionChange={(key) => changeScope(key as Scope)}
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label="搜索范围" className="w-full">
                {Object.entries(scopes).map(([id, label]) => (
                  <Tabs.Tab key={id} id={id} className="h-8 flex-1 whitespace-nowrap px-2 text-xs">
                    {label}
                    <Tabs.Indicator />
                  </Tabs.Tab>
                ))}
              </Tabs.List>
            </Tabs.ListContainer>
          </Tabs>
          {filterOpen && (
            <div className="flex items-end gap-2 px-4 pt-3">
              <label className="flex min-w-0 flex-1 flex-col gap-1 text-muted text-xs">
                发送人
                <input
                  className="workspace-field h-8 min-w-0"
                  placeholder="昵称或 QQ 号"
                  value={sender}
                  onChange={(e) => setSender(e.target.value)}
                  maxLength={80}
                />
              </label>
              <label className="flex flex-col gap-1 text-muted text-xs">
                起始日期
                <input
                  type="date"
                  min="1970-01-01"
                  max={end || '9999-12-31'}
                  className="workspace-field h-8"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1 text-muted text-xs">
                截止日期
                <input
                  type="date"
                  min={start || '1970-01-01'}
                  max="9999-12-31"
                  className="workspace-field h-8"
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <Button size="sm" variant="ghost" isDisabled={!filtered} onPress={resetFilters}>
                重置
              </Button>
            </div>
          )}
          <div className="flex h-10 shrink-0 items-center justify-between px-5 text-muted text-xs tabular-nums">
            <span>
              {invalidDate
                ? '截止日期不能早于起始日期'
                : waiting
                  ? '搜索中…'
                  : scope === 'people'
                    ? `${contacts.length} 个联系人与群`
                    : !term && !canSearch
                      ? scope === 'messages'
                        ? '搜索本地消息'
                        : '最近会话'
                      : `${hits.length}${results.hasNextPage ? '+' : ''} 条消息${contacts.length ? `，${contacts.length} 个会话` : ''}`}
            </span>
            {canSearch && results.data?.pages[0]?.indexing && <span>正在索引本地消息…</span>}
          </div>
          {loading ? (
            <div className="grid flex-1 place-items-center">
              <Spinner />
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted">
              <Search className="size-7 opacity-40" />
              <p className="text-sm">
                {invalidDate
                  ? '请调整日期范围'
                  : canSearch && results.isError
                    ? '搜索未完成'
                    : !term && !canSearch && scope === 'messages'
                      ? '输入关键词或设置筛选条件'
                      : '没有找到匹配结果'}
              </p>
            </div>
          ) : (
            <VList
              ref={attachList}
              className="min-h-0 flex-1 px-2 pb-1"
              data={rows}
              itemSize={62}
              role="listbox"
              aria-label="搜索结果"
              onScroll={() => {
                const v = list.current;
                if (v && v.scrollSize - v.scrollOffset - v.viewportSize < 180) more();
              }}
            >
              {(row, index) => {
                const person = row.type === 'person';
                const key = person ? peerKey(row.peer) : String(row.hit.id);
                return (
                  <div key={key} className="px-1 pb-0.5">
                    <button
                      type="button"
                      role="option"
                      aria-selected={selected === index}
                      onClick={() => choose(row, index)}
                      onFocus={() => setActive(index)}
                      onPointerMove={() => setActive(index)}
                      className={`flex min-h-[3.75rem] w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus ${selected === index ? 'bg-accent-soft/70' : 'hover:bg-default-hover'}`}
                    >
                      {person ? (
                        <>
                          <PeerAvatar peer={row.peer} name={row.name} size="sm" />
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="truncate font-medium text-sm">{row.name}</span>
                            <span className="text-muted text-xs">
                              {row.peer.scene === 'group' ? '群聊' : '联系人'}{' '}
                              <span className="font-mono">{row.peer.uin}</span>
                            </span>
                          </span>
                          <CornerDownLeft className="size-3.5 text-muted" />
                        </>
                      ) : (
                        <Hit
                          hit={row.hit}
                          name={byKey.get(peerKey(row.hit.peer)) || String(row.hit.peer.uin)}
                          query={term}
                        />
                      )}
                    </button>
                  </div>
                );
              }}
            </VList>
          )}
          {canSearch && results.isError && (
            <div className="flex items-center justify-center gap-2 px-4 py-2 text-danger text-xs">
              {errorMessage(results.error)}
              <Button
                variant="secondary"
                size="sm"
                onPress={() => void (results.isFetchNextPageError ? results.fetchNextPage() : results.refetch())}
              >
                重试
              </Button>
            </div>
          )}
          <footer className="flex h-11 shrink-0 items-center gap-4 border-separator border-t px-5 text-muted text-xs">
            <span className="inline-flex items-center gap-1">
              <ArrowUp className="size-3.5" />
              <ArrowDown className="size-3.5" />
              选择
            </span>
            <span className="inline-flex items-center gap-1">
              <CornerDownLeft className="size-3.5" />
              打开
            </span>
            <span className="ml-auto">仅搜索当前账号已同步的记录</span>
            {canSearch && results.hasNextPage && (
              <Button size="sm" variant="ghost" isPending={results.isFetchingNextPage} onPress={more}>
                更多结果
              </Button>
            )}
          </footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
