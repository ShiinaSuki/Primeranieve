import {
  friendName,
  type GroupMsgMask,
  groupMsgMasks,
  groupName,
  isFoldedInAssistant,
  isFoldedInShielded,
} from '@acidify/cecilia-core/model/contact';
import { chordOf } from '@acidify/cecilia-core/model/keybinding';
import { type Peer, peerKey, samePeer } from '@acidify/cecilia-core/model/peer';
import { Avatar, Button, Chip, Dropdown, SearchField, Separator, Tabs, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  Bell,
  Check,
  CheckCheck,
  ChevronLeft,
  Inbox,
  MessageSquareOff,
  Pin,
  PinOff,
  Search,
  UserX,
} from 'lucide-react';
import {
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { VList, type VListHandle } from 'virtua';

import { ContextMenu, ContextMenuItem, ContextSubmenu, type MenuPosition } from '@/components/ContextMenu';
import { ExtensionSlot } from '@/components/ExtensionSlot';
import Flash from '@/components/Flash';
import PeerAvatar from '@/components/PeerAvatar';
import { useIncreaseCount } from '@/components/useIncreaseCount';
import { type ListedConversation as Conversation, listKey, type SwitchProfile } from '@/lib/account-sessions';
import { isFriendListReady } from '@/lib/contacts';
import { useMenuItems } from '@/lib/extensions/registry';
import { listTime } from '@/lib/format';
import { carriesDraggedImage, carriesDroppableImage, type DroppedImage, readDroppedImage } from '@/lib/image-drop';
import { useKeybindings } from '@/lib/keybindings';
import { useReducedMotion } from '@/lib/media';
import { setAssistantPinned, useAssistantPinned } from '@/lib/preferences';
import { core, errorMessage } from '@/lib/rpc';
import { SearchIndex } from '@/lib/search';

/** Wait briefly for quiet bursts to settle before reordering the sidebar. */
const reorderDebounce = 400;
/** Guarantee periodic reordering even when active groups stream messages nonstop. */
const reorderMaxWait = 1800;
/** Brief grace period after the pointer leaves so brushing the edge does not reorder the list. */
const leaveGrace = 150;
/** Ignore tiny scroll offsets from trackpad bounce at the top of the list. */
const topThreshold = 4;
/** How long a user-sent message waits for its conversation row to arrive before dropping priority. */
const promoteTimeout = 3000;
/** How long a located unread conversation flashes, in ms; the length of `animate-flash`. */
const highlightDuration = 1500;
/** Synthetic row key for the folded group assistant entry; never collides with `peerKey` (`friend:` / `group:`). */
const assistantEntryKey = 'assistant';
/** Synthetic row key for the folded shielded-groups entry; permanently pinned to the bottom of the main list. */
const shieldedEntryKey = 'shielded';

/** Estimated row height (button + 2px vertical gap) so `VList` scrolls to off-screen indices accurately. */
const rowHeightHint = 64;

/** Search result buckets in priority order; lower sorts first so active conversations always outrank unstarted contacts. */
const SearchTier = {
  Main: 0,
  Assistant: 1,
  Shielded: 2,
  Contact: 3,
} as const;

const filters = { all: '全部', unread: '未读', groups: '群聊', drafts: '草稿' } as const;
type Filter = keyof typeof filters;
type FolderKind = 'assistant' | 'shielded';

function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((key, index) => key === b[index]);
}

function mentionPrefix(conversation: Pick<Conversation, 'atMeSeq' | 'replyMeSeq' | 'atAllSeq'>): string | undefined {
  if (conversation.atMeSeq > 0 || conversation.replyMeSeq > 0) {
    return conversation.atMeSeq >= conversation.replyMeSeq ? '[有人@我]' : '[有人回复我]';
  }
  if (conversation.atAllSeq > 0) return '[@全体成员]';
  return undefined;
}

interface AssistantSummary {
  count: number;
  time: number;
  unreadGroups: number;
  featured: Conversation;
  draft: { conversation: Conversation; text: string } | undefined;
}

interface ShieldedSummary {
  count: number;
  draft: { conversation: Conversation; text: string } | undefined;
}

type ListEntry =
  | { kind: 'conversation'; key: string; conversation: Conversation }
  | { kind: 'assistant'; key: typeof assistantEntryKey; summary: AssistantSummary }
  | { kind: 'shielded'; key: typeof shieldedEntryKey; summary: ShieldedSummary }
  /** A friend or group without a conversation yet; offered only while searching the main list. */
  | { kind: 'contact'; key: string; peer: Peer; name: string; names: readonly string[] };

export interface PromotedPeer {
  key: string;
  seq: number;
}

export interface ConversationListHandle {
  /** Scrolls to and flashes the next unmuted unread conversation, or scrolls to the top when none are unread. */
  locateUnread: () => void;
  /** Opens the conversation after (`1`) or before (`-1`) the selected one in the list on screen, wrapping around. */
  selectAdjacent: (offset: 1 | -1) => void;
  /** Opens the next unmuted unread conversation of the main list after the selected one, if there is one. */
  selectNextUnread: () => void;
}

const groupMsgMaskLabels = {
  notify: '接收并提醒',
  receive: '接收不提醒',
  assistant: '收进群助手',
  shield: '屏蔽消息',
} satisfies Record<GroupMsgMask, string>;

/** The mask a group conversation's flags stand for. */
function msgMaskOf(conversation: Conversation): GroupMsgMask {
  if (conversation.shielded) return 'shield';
  if (conversation.assistant) return 'assistant';
  return conversation.muted ? 'receive' : 'notify';
}

interface Props {
  ref?: Ref<ConversationListHandle>;
  onSearchMessages: (query: string) => void;
  onSwitchAccount: SwitchProfile;
  conversations: Conversation[];
  online: boolean;
  selfUin?: number | null;
  selected: Peer | undefined;
  /** Unsent draft previews keyed by `peerKey(peer)`. */
  draftPreviews?: ReadonlyMap<string, string>;
  /** Set when this window sends a message, so that conversation moves to the top right away. */
  promoted?: PromotedPeer;
  onSelect: (peer: Peer) => void;
  onDropImage: (peer: Peer, image: DroppedImage) => void;
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  online,
  readOnly,
  active,
  dropping,
  highlighted,
  highlightSeq,
  draft,
  onSelect,
  onDragOver,
  onDragLeave,
  onDrop,
  onTogglePin,
  onSetMsgMask,
}: {
  conversation: Conversation;
  online: boolean;
  readOnly: boolean;
  active: boolean;
  dropping: boolean;
  highlighted: boolean;
  highlightSeq: number;
  draft: string | undefined;
  onSelect: (conversation: Conversation) => void;
  onDragOver: (key: string, event: DragEvent<HTMLButtonElement>, disabled?: boolean) => void;
  onDragLeave: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (peer: Peer, event: DragEvent<HTMLButtonElement>, disabled?: boolean) => void;
  onTogglePin: (peer: Peer, pinned: boolean) => void;
  onSetMsgMask: (group: number, msgMask: GroupMsgMask) => void;
}) {
  const key = listKey(conversation);
  const { owner } = conversation;
  const background = !!owner && !owner.current;
  const mention = mentionPrefix(conversation);
  const unreadIncreases = useIncreaseCount(conversation.unread);
  const msgMask = conversation.peer.scene === 'group' ? msgMaskOf(conversation) : undefined;
  const canTogglePin = !readOnly || conversation.pinned;
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const extMenuItems = useMenuItems('menu.conversation', menuAt ? { conversation, online } : undefined);
  const hasMenu = canTogglePin || Boolean(msgMask) || extMenuItems.length > 0;
  useEffect(() => {
    if (menuAt && !hasMenu) setMenuAt(undefined);
  }, [hasMenu, menuAt]);
  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!background) setMenuAt({ x: event.clientX, y: event.clientY });
  };
  return (
    <div role="listitem" data-owner={owner?.id} data-peer={key} className="px-3 pb-0.5">
      <div className="relative isolate">
        {highlighted && !active && <Flash key={highlightSeq} className="inset-y-0 rounded-xl" />}
        <button
          type="button"
          aria-current={active ? 'true' : undefined}
          onClick={() => onSelect(conversation)}
          onContextMenu={onContextMenu}
          onDragOver={(event) => onDragOver(key, event, readOnly || background)}
          onDragLeave={(event) => onDragLeave(key, event)}
          onDrop={(event) => onDrop(conversation.peer, event, readOnly || background)}
          className={`relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
            active
              ? dropping
                ? 'bg-accent-soft text-accent-soft-foreground ring-2 ring-accent ring-inset'
                : 'workspace-row-selected'
              : dropping
                ? 'bg-accent-soft ring-2 ring-accent ring-inset'
                : 'hover:bg-default-hover'
          }`}
        >
          {highlighted && active && (
            <span
              key={highlightSeq}
              aria-hidden
              className="pointer-events-none absolute inset-0 animate-flash rounded-xl bg-accent/15"
            />
          )}
          <PeerAvatar peer={conversation.peer} name={conversation.name} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium text-sm">{conversation.name}</span>
              {!background && <ExtensionSlot name="conversation.item.badges" props={{ conversation, active }} />}
              {readOnly && (
                <UserX className={`size-3 shrink-0 ${active ? 'opacity-80' : 'text-muted'}`} aria-label="已不是好友" />
              )}
              {conversation.pinned && (
                <Pin className={`size-3 shrink-0 ${active ? 'opacity-80' : 'text-muted'}`} aria-label="已置顶" />
              )}
              <span className={`ml-auto shrink-0 text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                {listTime(conversation.time)}
              </span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className={`truncate text-xs ${active ? 'opacity-80' : 'text-muted'}`}>
                {draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {draft}
                  </>
                ) : mention ? (
                  <>
                    <span className={active ? 'font-medium text-accent-soft-foreground' : 'text-danger'}>
                      {mention}
                    </span>{' '}
                    {conversation.summary}
                  </>
                ) : (
                  conversation.summary || '\u00a0'
                )}
              </span>
              {conversation.unread > 0 && (
                <span
                  key={unreadIncreases}
                  className={`ml-auto min-w-5 ${unreadIncreases > 0 ? 'motion-safe:animate-pop' : ''} shrink-0 rounded-full px-1.5 text-center font-medium text-[11px] leading-5 tabular-nums ${
                    conversation.muted ? 'bg-muted/20 text-muted' : 'bg-accent text-accent-foreground'
                  }`}
                >
                  {conversation.unread > 99 ? '99+' : conversation.unread}
                </span>
              )}
            </div>
            {owner && (
              <span
                title={`${owner.nickname} (${owner.uin})`}
                className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4 text-muted"
              >
                <span
                  aria-hidden="true"
                  className={`size-1.5 shrink-0 rounded-full ${owner.offline ? 'bg-warning' : owner.current ? 'bg-accent' : 'bg-muted/55'}`}
                />
                {owner.nickname && <span className="truncate">{owner.nickname}</span>}
                <span className="shrink-0 font-mono text-[10px] tabular-nums">{owner.uin}</span>
                {owner.offline && <span className="shrink-0">离线</span>}
              </span>
            )}
          </div>
        </button>
        {menuAt && hasMenu && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
            <Dropdown.Menu
              aria-label="会话操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(action) => {
                setMenuAt(undefined);
                if (action === 'toggle-pin') onTogglePin(conversation.peer, !conversation.pinned);
                extMenuItems.find((item) => item.key === action)?.run();
              }}
            >
              {canTogglePin && (
                <ContextMenuItem
                  id="toggle-pin"
                  icon={conversation.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                  label={conversation.pinned ? '取消置顶' : '置顶会话'}
                />
              )}
              {msgMask && (
                <ContextSubmenu id="msg-mask" icon={<Bell className="size-3.5" />} label="消息提醒">
                  <Dropdown.Menu
                    aria-label="选择消息提醒方式"
                    className="gap-0.5"
                    onAction={(key) => {
                      setMenuAt(undefined);
                      if (key !== msgMask) onSetMsgMask(conversation.peer.uin, key as GroupMsgMask);
                    }}
                  >
                    {groupMsgMasks.map((mask) => (
                      <ContextMenuItem
                        key={mask}
                        id={mask}
                        icon={mask === msgMask ? <Check className="size-3.5" /> : <span className="size-3.5" />}
                        label={groupMsgMaskLabels[mask]}
                      />
                    ))}
                  </Dropdown.Menu>
                </ContextSubmenu>
              )}
              {(canTogglePin || Boolean(msgMask)) && extMenuItems.length > 0 && <Separator />}
              {extMenuItems.map((item) => (
                <ContextMenuItem
                  key={item.key}
                  id={item.key}
                  variant={item.variant === 'danger' ? 'danger' : 'default'}
                  icon={item.icon ?? <span className="size-3.5" />}
                  label={item.label}
                />
              ))}
            </Dropdown.Menu>
          </ContextMenu>
        )}
      </div>
    </div>
  );
});

const AssistantRow = memo(function AssistantRow({
  summary,
  onOpen,
  onMarkAllRead,
}: {
  summary: AssistantSummary;
  onOpen: () => void;
  onMarkAllRead: () => void;
}) {
  const [menuAt, setMenuAt] = useState<MenuPosition>();
  const pinned = useAssistantPinned();
  const mention = mentionPrefix(summary.featured);
  const preview = summary.featured.summary
    ? `${summary.featured.name}: ${summary.featured.summary}`
    : summary.featured.name;

  const onContextMenu = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    setMenuAt({ x: event.clientX, y: event.clientY });
  };

  return (
    <div role="listitem" data-peer={assistantEntryKey} className="px-3 pb-0.5">
      <div className="relative isolate">
        <button
          type="button"
          onClick={onOpen}
          onContextMenu={onContextMenu}
          className="relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar"
        >
          <Avatar size="md" color="accent" variant="soft" className="shrink-0">
            <Avatar.Fallback>
              <Inbox className="size-5" aria-hidden="true" />
            </Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-sm">群助手</span>
              {summary.unreadGroups > 0 && (
                <Chip size="sm" variant="soft" color="accent" className="h-5 shrink-0 px-1.5 text-[11px] tabular-nums">
                  {summary.unreadGroups} 个未读
                </Chip>
              )}
              {pinned && <Pin className="size-3 shrink-0 text-muted" aria-label="已置顶" />}
              <span className="ml-auto shrink-0 text-muted text-xs">{listTime(summary.time)}</span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className="truncate text-muted text-xs">
                {summary.draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {summary.draft.conversation.name}: {summary.draft.text}
                  </>
                ) : mention ? (
                  <>
                    <span className="text-danger">{mention}</span> {preview}
                  </>
                ) : (
                  preview || '\u00a0'
                )}
              </span>
            </div>
          </div>
        </button>
        {menuAt && (
          <ContextMenu at={menuAt} onClose={() => setMenuAt(undefined)}>
            <Dropdown.Menu
              aria-label="群助手操作"
              autoFocus="first"
              className="gap-0.5"
              onAction={(key) => {
                setMenuAt(undefined);
                if (key === 'toggle-pin') setAssistantPinned(!pinned);
                else if (key === 'mark-all-read') onMarkAllRead();
              }}
            >
              <ContextMenuItem
                id="toggle-pin"
                icon={pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
                label={pinned ? '取消置顶' : '置顶群助手'}
              />
              {summary.unreadGroups > 0 && (
                <ContextMenuItem id="mark-all-read" icon={<CheckCheck className="size-3.5" />} label="全部标为已读" />
              )}
            </Dropdown.Menu>
          </ContextMenu>
        )}
      </div>
    </div>
  );
});

const ShieldedRow = memo(function ShieldedRow({ summary, onOpen }: { summary: ShieldedSummary; onOpen: () => void }) {
  return (
    <div role="listitem" data-peer={shieldedEntryKey} className="px-3 pb-0.5">
      <div className="relative isolate">
        <button
          type="button"
          onClick={onOpen}
          className="relative flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar"
        >
          <Avatar size="md" color="default" variant="soft" className="shrink-0">
            <Avatar.Fallback>
              <MessageSquareOff className="size-5 text-muted" aria-hidden="true" />
            </Avatar.Fallback>
          </Avatar>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <span className="truncate font-medium text-sm">已屏蔽的群</span>
            </div>
            <div className="flex h-5 items-center gap-2">
              <span className="truncate text-muted text-xs">
                {summary.draft ? (
                  <>
                    <span className="text-danger">[草稿]</span> {summary.draft.conversation.name}: {summary.draft.text}
                  </>
                ) : (
                  <>
                    <span className="tabular-nums">{summary.count}</span> 个群聊
                  </>
                )}
              </span>
            </div>
          </div>
        </button>
      </div>
    </div>
  );
});

/** A friend or group found by searching that has no conversation yet; its number stands where a summary would be. */
const ContactRow = memo(function ContactRow({
  draft,
  peer,
  name,
  active,
  dropping,
  onSelect,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  draft?: string;
  peer: Peer;
  name: string;
  active: boolean;
  dropping: boolean;
  onSelect: (peer: Peer) => void;
  onDragOver: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDragLeave: (key: string, event: DragEvent<HTMLButtonElement>) => void;
  onDrop: (peer: Peer, event: DragEvent<HTMLButtonElement>) => void;
}) {
  const key = peerKey(peer);
  return (
    <div role="listitem" data-peer={key} className="px-3 pb-0.5">
      <button
        type="button"
        aria-current={active ? 'true' : undefined}
        onClick={() => onSelect(peer)}
        onDragOver={(event) => onDragOver(key, event)}
        onDragLeave={(event) => onDragLeave(key, event)}
        onDrop={(event) => onDrop(peer, event)}
        className={`flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left outline-none press-scale focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar ${
          active
            ? dropping
              ? 'bg-accent-soft text-accent-soft-foreground ring-2 ring-accent ring-inset'
              : 'workspace-row-selected'
            : dropping
              ? 'bg-accent-soft ring-2 ring-accent ring-inset'
              : 'hover:bg-default-hover'
        }`}
      >
        <PeerAvatar peer={peer} name={name} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate font-medium text-sm">{name}</span>
          <span className={`h-5 truncate font-mono text-xs leading-5 ${active ? 'opacity-80' : 'text-muted'}`}>
            {draft ? (
              <>
                <span className="text-danger">[草稿]</span> {draft}
              </>
            ) : (
              peer.uin
            )}
          </span>
        </div>
      </button>
    </div>
  );
});

export default function ConversationList({
  onSearchMessages,
  onSwitchAccount,
  ref,
  conversations,
  online,
  selfUin,
  selected,
  draftPreviews,
  promoted,
  onSelect,
  onDropImage,
}: Props) {
  const selectedKey = selected ? peerKey(selected) : undefined;
  const [activeFolder, setActiveFolder] = useState<FolderKind>();
  const prevViewingFolderRef = useRef<FolderKind | undefined>(undefined);
  const folderMotionRef = useRef<'enter' | 'back' | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const assistantPinned = useAssistantPinned();

  const {
    mainConversations,
    assistantConversations,
    shieldedConversations,
    assistantKeys,
    shieldedKeys,
    conversationByKey,
  } = useMemo(() => {
    const main: Conversation[] = [];
    const assistant: Conversation[] = [];
    const shielded: Conversation[] = [];
    const assistantSet = new Set<string>();
    const shieldedSet = new Set<string>();
    const map = new Map<string, Conversation>();
    for (const conversation of conversations) {
      const key = listKey(conversation);
      map.set(key, conversation);
      if (isFoldedInAssistant(conversation)) {
        assistant.push(conversation);
        assistantSet.add(key);
      } else if (isFoldedInShielded(conversation)) {
        shielded.push(conversation);
        shieldedSet.add(key);
      } else {
        main.push(conversation);
      }
    }
    return {
      mainConversations: main,
      assistantConversations: assistant,
      shieldedConversations: shielded,
      assistantKeys: assistantSet,
      shieldedKeys: shieldedSet,
      conversationByKey: map,
    };
  }, [conversations]);

  const viewingFolder: FolderKind | undefined =
    activeFolder === 'assistant' && assistantConversations.length > 0
      ? 'assistant'
      : activeFolder === 'shielded' && shieldedConversations.length > 0
        ? 'shielded'
        : undefined;
  if (prevViewingFolderRef.current !== viewingFolder) {
    folderMotionRef.current = viewingFolder !== undefined ? 'enter' : 'back';
    prevViewingFolderRef.current = viewingFolder;
  }
  const folderMotion =
    folderMotionRef.current === 'enter'
      ? 'motion-safe:animate-slide-in-right'
      : folderMotionRef.current === 'back'
        ? 'motion-safe:animate-slide-in-left'
        : '';

  useEffect(() => {
    if (activeFolder !== undefined && viewingFolder === undefined) {
      setActiveFolder(undefined);
      setQuery('');
    }
  }, [activeFolder, viewingFolder]);

  const selectedAssistantDraftKey =
    selectedKey && assistantKeys.has(selectedKey) && draftPreviews?.has(selectedKey) ? selectedKey : undefined;
  const selectedShieldedDraftKey =
    selectedKey && shieldedKeys.has(selectedKey) && draftPreviews?.has(selectedKey) ? selectedKey : undefined;

  const assistantSummary = useMemo<AssistantSummary | undefined>(() => {
    const first = assistantConversations[0];
    if (!first) return undefined;
    let newest = first;
    let unreadGroups = 0;
    let newestAtMe: Conversation | undefined;
    let newestAtAll: Conversation | undefined;
    let newestUnread: Conversation | undefined;
    let draft: { conversation: Conversation; text: string } | undefined;
    const newer = (candidate: Conversation, current: Conversation | undefined) =>
      current === undefined || candidate.time > current.time;
    for (const conversation of assistantConversations) {
      if (conversation.time > newest.time) newest = conversation;
      if ((conversation.atMeSeq > 0 || conversation.replyMeSeq > 0) && newer(conversation, newestAtMe)) {
        newestAtMe = conversation;
      }
      if (conversation.atAllSeq > 0 && newer(conversation, newestAtAll)) newestAtAll = conversation;
      if (conversation.unread > 0) {
        unreadGroups += 1;
        if (newer(conversation, newestUnread)) newestUnread = conversation;
      }
      if (draftPreviews && newer(conversation, draft?.conversation)) {
        const key = listKey(conversation);
        if (key !== selectedAssistantDraftKey) {
          const text = draftPreviews.get(key);
          if (text) draft = { conversation, text };
        }
      }
    }
    return {
      count: assistantConversations.length,
      time: newest.time,
      unreadGroups,
      featured: newestAtMe ?? newestAtAll ?? newestUnread ?? newest,
      draft,
    };
  }, [assistantConversations, draftPreviews, selectedAssistantDraftKey]);

  const shieldedSummary = useMemo<ShieldedSummary | undefined>(() => {
    if (shieldedConversations.length === 0) return undefined;
    let draft: { conversation: Conversation; text: string } | undefined;
    if (draftPreviews) {
      for (const conversation of shieldedConversations) {
        if (draft !== undefined && conversation.time <= draft.conversation.time) continue;
        const key = listKey(conversation);
        if (key === selectedShieldedDraftKey) continue;
        const text = draftPreviews.get(key);
        if (text) draft = { conversation, text };
      }
    }
    return { count: shieldedConversations.length, draft };
  }, [shieldedConversations, draftPreviews, selectedShieldedDraftKey]);

  const mainEntries = useMemo<ListEntry[]>(() => {
    const entries: ListEntry[] = [];
    let insertedAssistant = !assistantSummary;
    for (const conversation of mainConversations) {
      // A pinned assistant sorts by time among the pinned conversations, ahead of every unpinned one.
      if (
        !insertedAssistant &&
        assistantSummary &&
        (assistantPinned
          ? !conversation.pinned || assistantSummary.time >= conversation.time
          : !conversation.pinned && assistantSummary.time >= conversation.time)
      ) {
        entries.push({ kind: 'assistant', key: assistantEntryKey, summary: assistantSummary });
        insertedAssistant = true;
      }
      entries.push({ kind: 'conversation', key: listKey(conversation), conversation });
    }
    if (!insertedAssistant && assistantSummary) {
      entries.push({ kind: 'assistant', key: assistantEntryKey, summary: assistantSummary });
    }
    if (shieldedSummary) {
      entries.push({ kind: 'shielded', key: shieldedEntryKey, summary: shieldedSummary });
    }
    return entries;
  }, [mainConversations, assistantSummary, shieldedSummary, assistantPinned]);

  const assistantEntries = useMemo<ListEntry[]>(
    () =>
      assistantConversations.map((conversation) => ({
        kind: 'conversation',
        key: listKey(conversation),
        conversation,
      })),
    [assistantConversations],
  );

  const shieldedEntries = useMemo<ListEntry[]>(
    () =>
      shieldedConversations.map((conversation) => ({
        kind: 'conversation',
        key: listKey(conversation),
        conversation,
      })),
    [shieldedConversations],
  );

  const activeEntries =
    viewingFolder === 'assistant' ? assistantEntries : viewingFolder === 'shielded' ? shieldedEntries : mainEntries;
  const { entryByKey, latestKeys } = useMemo(() => {
    const map = new Map<string, ListEntry>();
    const keys: string[] = [];
    for (const entry of activeEntries) {
      map.set(entry.key, entry);
      keys.push(entry.key);
    }
    return { entryByKey: map, latestKeys: keys };
  }, [activeEntries]);

  const friends = useQuery({ ...core.contacts.friends.queryOptions(), enabled: online });
  const friendsReady = isFriendListReady(online, friends.data, friends.isFetching);
  const friendsByUin = useMemo(
    () => new Map((friends.data ?? []).map((friend) => [friend.uin, friend])),
    [friends.data],
  );
  const groups = useQuery({ ...core.contacts.groups.queryOptions(), enabled: online });
  const groupsByUin = useMemo(() => new Map((groups.data ?? []).map((group) => [group.uin, group])), [groups.data]);
  const markAssistantRead = useMutation(
    core.conversations.markAssistantRead.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const setPinned = useMutation(
    core.conversations.setPinned.mutationOptions({
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );
  const setGroupMsgMask = useMutation(
    core.contacts.setGroupMsgMask.mutationOptions({
      onSuccess: (_, { msgMask }) => toast(`已设为${groupMsgMaskLabels[msgMask]}`),
      onError: (error) => toast.danger(errorMessage(error)),
    }),
  );

  const { mutate: mutateAssistantRead } = markAssistantRead;
  const { mutate: mutatePinned } = setPinned;
  const { mutate: mutateMsgMask } = setGroupMsgMask;
  const handleMarkAssistantRead = useCallback(() => mutateAssistantRead(), [mutateAssistantRead]);
  const togglePin = useCallback((peer: Peer, pinned: boolean) => mutatePinned({ peer, pinned }), [mutatePinned]);
  const changeMsgMask = useCallback(
    (group: number, msgMask: GroupMsgMask) => mutateMsgMask({ group, msgMask }),
    [mutateMsgMask],
  );

  const listRef = useRef<VListHandle>(null);
  const pendingScroll = useRef<string | undefined>(selectedKey);
  const pendingLocate = useRef<string>(undefined);
  const lastLocated = useRef<string>(undefined);
  const [highlight, setHighlight] = useState<{ key: string; seq: number }>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const reducedMotion = useReducedMotion();

  const [orderState, setOrderState] = useState<{ folder: FolderKind | undefined; keys: string[] }>(() => ({
    folder: viewingFolder,
    keys: latestKeys,
  }));
  const latestRef = useRef(latestKeys);
  const viewingFolderRef = useRef(viewingFolder);
  const orderRef = useRef(orderState);
  const prevByKey = useRef(conversationByKey);
  const prevAssistantPinned = useRef(assistantPinned);
  const pendingPromote = useRef<{ key: string; expiresAt: number }>(undefined);
  const hovered = useRef(false);
  const dragging = useRef(false);
  const scrolled = useRef(false);
  const [droppingKey, setDroppingKey] = useState<string>();
  const debounceTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const maxWaitTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const cancelReorder = useCallback(() => {
    clearTimeout(debounceTimer.current);
    clearTimeout(maxWaitTimer.current);
    debounceTimer.current = undefined;
    maxWaitTimer.current = undefined;
  }, []);

  const commitOrder = useCallback(() => {
    cancelReorder();
    const next = { folder: viewingFolderRef.current, keys: latestRef.current };
    if (orderRef.current.folder !== next.folder || !sameOrder(orderRef.current.keys, next.keys)) {
      orderRef.current = next;
      setOrderState(next);
    }
  }, [cancelReorder]);

  const endDrag = useCallback(() => {
    setDroppingKey(undefined);
    if (!dragging.current) return;
    dragging.current = false;
    if (!hovered.current && !scrolled.current) commitOrder();
  }, [commitOrder]);

  useEffect(() => {
    if (!online) setDroppingKey(undefined);
  }, [online]);

  useEffect(() => {
    if (!promoted) return;
    pendingPromote.current = { key: promoted.key, expiresAt: Date.now() + promoteTimeout };
  }, [promoted]);

  useEffect(() => {
    const onBlur = () => {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
      endDrag();
      if (!hovered.current) return;
      hovered.current = false;
      if (!scrolled.current) commitOrder();
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('dragend', endDrag);
    return () => {
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('dragend', endDrag);
      cancelReorder();
      clearTimeout(leaveTimer.current);
      clearTimeout(highlightTimer.current);
    };
  }, [cancelReorder, commitOrder, endDrag]);

  // Keep summaries and unread badges fresh in place while deferring row reordering during message bursts and
  // pointer/scroll interaction.
  useEffect(() => {
    latestRef.current = latestKeys;
    viewingFolderRef.current = viewingFolder;
    const prev = prevByKey.current;
    prevByKey.current = conversationByKey;
    const assistantRepinned = prevAssistantPinned.current !== assistantPinned;
    prevAssistantPinned.current = assistantPinned;
    const current = orderRef.current.keys;
    const viewChanged = orderRef.current.folder !== viewingFolder;

    let promotedLanded = false;
    const target = pendingPromote.current;
    if (target) {
      if (Date.now() > target.expiresAt) {
        pendingPromote.current = undefined;
      } else {
        const nextRow = conversationByKey.get(target.key);
        const prevRow = prev.get(target.key);
        if (nextRow && (!prevRow || nextRow !== prevRow)) {
          pendingPromote.current = undefined;
          promotedLanded = true;
        }
      }
    }

    if (!viewChanged && sameOrder(current, latestKeys)) {
      cancelReorder();
      return;
    }

    const removed = current.some((key) => !entryByKey.has(key));
    const structureChanged = [...conversationByKey.entries()].some(([key, row]) => {
      const before = prev.get(key);
      return (
        before !== undefined &&
        (before.pinned !== row.pinned || before.assistant !== row.assistant || before.shielded !== row.shielded)
      );
    });
    const selectedEntryKey =
      selectedKey && viewingFolder === undefined
        ? assistantKeys.has(selectedKey)
          ? assistantEntryKey
          : shieldedKeys.has(selectedKey)
            ? shieldedEntryKey
            : selectedKey
        : selectedKey;
    const selectedAdded =
      selectedEntryKey !== undefined && entryByKey.has(selectedEntryKey) && !current.includes(selectedEntryKey);

    const urgentReorder = [...conversationByKey.entries()].some(([key, row]) => {
      const before = prev.get(key);
      if (
        row.atMeSeq > (before?.atMeSeq ?? 0) ||
        row.replyMeSeq > (before?.replyMeSeq ?? 0) ||
        row.atAllSeq > (before?.atAllSeq ?? 0)
      ) {
        return true;
      }
      if (row.peer.scene !== 'friend') return false;
      return before === undefined
        ? row.time > 0
        : row.time > before.time || row.unread > before.unread || row.summary !== before.summary;
    });

    if (
      viewChanged ||
      current.length === 0 ||
      latestKeys.length === 0 ||
      removed ||
      structureChanged ||
      assistantRepinned ||
      selectedAdded ||
      urgentReorder ||
      promotedLanded
    ) {
      commitOrder();
      return;
    }

    if (hovered.current || dragging.current || scrolled.current) {
      cancelReorder();
      return;
    }

    clearTimeout(debounceTimer.current);
    debounceTimer.current = setTimeout(commitOrder, reorderDebounce);
    if (maxWaitTimer.current === undefined) {
      maxWaitTimer.current = setTimeout(commitOrder, reorderMaxWait);
    }
  }, [
    conversationByKey,
    entryByKey,
    latestKeys,
    selectedKey,
    viewingFolder,
    assistantKeys,
    shieldedKeys,
    assistantPinned,
    cancelReorder,
    commitOrder,
  ]);

  const onPointerActive = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    if (leaveTimer.current !== undefined) {
      clearTimeout(leaveTimer.current);
      leaveTimer.current = undefined;
    }
    if (!hovered.current) {
      hovered.current = true;
      cancelReorder();
    }
  };

  const onPointerLeave = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'touch') return;
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      leaveTimer.current = undefined;
      hovered.current = false;
      if (!dragging.current && !scrolled.current) commitOrder();
    }, leaveGrace);
  };

  const onScroll = useCallback(
    (offset: number) => {
      const next = offset > topThreshold;
      if (next === scrolled.current) return;
      scrolled.current = next;
      if (next) {
        cancelReorder();
      } else if (!hovered.current && !dragging.current) {
        commitOrder();
      }
    },
    [cancelReorder, commitOrder],
  );

  const onQueryChange = (next: string) => {
    setQuery(next);
    if (listRef.current && listRef.current.scrollOffset > 0) {
      listRef.current.scrollTo(0);
    }
  };

  const openFolder = useCallback((folder: FolderKind) => {
    setActiveFolder(folder);
    setQuery('');
    scrolled.current = false;
    listRef.current?.scrollTo(0);
  }, []);

  const openAssistant = useCallback(() => openFolder('assistant'), [openFolder]);
  const openShielded = useCallback(() => openFolder('shielded'), [openFolder]);

  const closeFolder = useCallback(() => {
    setActiveFolder(undefined);
    setQuery('');
    scrolled.current = false;
    listRef.current?.scrollTo(0);
  }, []);

  const bindings = useKeybindings();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const chord = chordOf(event);
    if (viewingFolder !== undefined && chord && bindings['nav.exitFolder'].includes(chord) && !query) {
      event.preventDefault();
      closeFolder();
    }
  };

  const items = useMemo(() => {
    const keys = orderState.folder === viewingFolder && orderState.keys.length > 0 ? orderState.keys : latestKeys;
    const displayed: ListEntry[] = [];
    for (const key of keys) {
      const entry = entryByKey.get(key);
      if (entry) displayed.push(entry);
    }
    return displayed.length === 0 && activeEntries.length > 0 ? activeEntries : displayed;
  }, [orderState, viewingFolder, latestKeys, entryByKey, activeEntries]);

  const searching = query.trim() !== '';
  // Friends and groups without a conversation yet, so that searching the main list can start one.
  const contactEntries = useMemo<ListEntry[]>(() => {
    if ((!searching && filter !== 'drafts') || viewingFolder !== undefined) return [];
    const entries: ListEntry[] = [];
    const add = (peer: Peer, name: string, names: readonly string[]) => {
      const key = peerKey(peer);
      if (!conversationByKey.has(key)) entries.push({ kind: 'contact', key, peer, name, names });
    };
    for (const friend of friends.data ?? []) {
      add({ scene: 'friend', uin: friend.uin }, friendName(friend), [friend.remark, friend.nickname, friend.qid]);
    }
    for (const group of groups.data ?? []) {
      add({ scene: 'group', uin: group.uin }, groupName(group), [group.remark, group.name]);
    }
    return entries;
  }, [searching, filter, viewingFolder, friends.data, groups.data, conversationByKey]);
  const searchPool = useMemo<ListEntry[]>(() => {
    if (viewingFolder === 'assistant') return assistantEntries;
    if (viewingFolder === 'shielded') return shieldedEntries;
    return [...mainEntries, ...assistantEntries, ...shieldedEntries, ...contactEntries];
  }, [viewingFolder, mainEntries, assistantEntries, shieldedEntries, contactEntries]);
  const index = useMemo(() => {
    if (!searching) return undefined;
    return new SearchIndex(searchPool, (entry) => {
      if (entry.kind === 'assistant') return { names: ['群助手'], tier: SearchTier.Main };
      if (entry.kind === 'shielded') return { names: ['已屏蔽的群', '屏蔽'], tier: SearchTier.Main };
      if (entry.kind === 'contact') return { names: entry.names, number: entry.peer.uin, tier: SearchTier.Contact };
      const { conversation } = entry;
      const tier = isFoldedInAssistant(conversation)
        ? SearchTier.Assistant
        : isFoldedInShielded(conversation)
          ? SearchTier.Shielded
          : SearchTier.Main;
      const owner = conversation.owner;
      const accountNames = owner ? [owner.nickname, String(owner.uin)] : [];
      if (owner && !owner.current)
        return { names: [conversation.name, ...accountNames], number: conversation.peer.uin, tier };
      if (conversation.peer.scene === 'group') {
        const group = groupsByUin.get(conversation.peer.uin);
        return {
          names: group
            ? [...new Set([conversation.name, group.remark, group.name, ...accountNames])]
            : [conversation.name, ...accountNames],
          number: conversation.peer.uin,
          tier,
        };
      }
      const friend = friendsByUin.get(conversation.peer.uin);
      return {
        names: friend
          ? [...new Set([conversation.name, friend.remark, friend.nickname, friend.qid, ...accountNames])]
          : [conversation.name, ...accountNames],
        number: conversation.peer.uin,
        tier,
      };
    });
  }, [searching, searchPool, friendsByUin, groupsByUin]);

  const visible = useMemo<ListEntry[]>(() => {
    if (index) return index.search(query);
    if (viewingFolder !== undefined || filter === 'all') return items;
    if (filter === 'drafts') {
      return [...mainEntries, ...assistantEntries, ...shieldedEntries, ...contactEntries].filter(
        (entry) => (entry.kind === 'conversation' || entry.kind === 'contact') && draftPreviews?.has(entry.key),
      );
    }
    if (filter === 'groups')
      return [...mainEntries, ...assistantEntries].filter(
        (entry) => entry.kind === 'conversation' && entry.conversation.peer.scene === 'group',
      );
    return items.filter((entry) =>
      entry.kind === 'conversation'
        ? entry.conversation.unread > 0
        : entry.kind === 'assistant' && entry.summary.unreadGroups > 0,
    );
  }, [
    index,
    query,
    items,
    filter,
    viewingFolder,
    mainEntries,
    assistantEntries,
    shieldedEntries,
    contactEntries,
    draftPreviews,
  ]);
  const visibleIndexByKey = useMemo(() => new Map(visible.map((entry, idx) => [entry.key, idx] as const)), [visible]);
  const visibleIndexRef = useRef(visibleIndexByKey);
  visibleIndexRef.current = visibleIndexByKey;

  const focusRow = useCallback(
    (key: string) => {
      const targetIndex = visibleIndexRef.current.get(key);
      if (targetIndex === undefined) return;
      listRef.current?.scrollToIndex(targetIndex, { align: 'center', smooth: !reducedMotion });
      setHighlight((prev) => ({ key, seq: (prev?.seq ?? 0) + 1 }));
      clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlight(undefined), highlightDuration);
    },
    [reducedMotion],
  );

  useEffect(() => {
    if (searching || !pendingScroll.current) return;
    const target = pendingScroll.current;
    const scrollKey =
      viewingFolder === undefined
        ? assistantKeys.has(target)
          ? assistantEntryKey
          : shieldedKeys.has(target)
            ? shieldedEntryKey
            : target
        : target;
    const targetIndex = visibleIndexByKey.get(scrollKey);
    if (targetIndex === undefined) return;
    pendingScroll.current = undefined;
    listRef.current?.scrollToIndex(targetIndex, { align: 'nearest' });
  }, [searching, viewingFolder, assistantKeys, shieldedKeys, visibleIndexByKey]);

  useEffect(() => {
    if (searching || viewingFolder !== undefined || !pendingLocate.current) return;
    const target = pendingLocate.current;
    if (!conversationByKey.has(target)) {
      pendingLocate.current = undefined;
      return;
    }
    if (!visibleIndexByKey.has(target)) return;
    pendingLocate.current = undefined;
    focusRow(target);
  }, [searching, viewingFolder, conversationByKey, visibleIndexByKey, focusRow]);

  const openOwned = useCallback(
    (conversation: Conversation) => {
      if (conversation.owner && !conversation.owner.current) onSwitchAccount(conversation.owner.id, conversation.peer);
      else onSelect(conversation.peer);
    },
    [onSelect, onSwitchAccount],
  );

  useImperativeHandle(ref, () => {
    /** Opens `conversation` and brings its row into view. */
    const open = (conversation: Conversation) => {
      const key = listKey(conversation);
      openOwned(conversation);
      if (query) setQuery('');
      const index = searching ? undefined : visibleIndexRef.current.get(key);
      // Not on screen yet: the row shows once the search or the folder it was opened from is gone.
      if (index === undefined) pendingScroll.current = key;
      else listRef.current?.scrollToIndex(index, { align: 'nearest' });
    };
    return {
      selectAdjacent: (offset) => {
        const keys = visible.flatMap((entry) => (entry.kind === 'conversation' ? [entry.key] : []));
        const at = selectedKey === undefined ? -1 : keys.indexOf(selectedKey);
        // From a conversation that is not in this list, start at the end the key leads away from.
        const next = at === -1 ? (offset === 1 ? 0 : keys.length - 1) : (at + offset + keys.length) % keys.length;
        const target = conversationByKey.get(keys[next] ?? '');
        if (target) open(target);
      },
      selectNextUnread: () => {
        setFilter('all');
        const listed = mainEntries.flatMap((entry) => (entry.kind === 'conversation' ? [entry.conversation] : []));
        const at = listed.findIndex((conversation) => listKey(conversation) === selectedKey);
        const target = [...listed.slice(at + 1), ...listed.slice(0, at + 1)].find(
          (conversation) => !conversation.muted && conversation.unread > 0 && listKey(conversation) !== selectedKey,
        );
        if (!target) {
          toast('没有未读会话');
          return;
        }
        if (viewingFolder !== undefined) setActiveFolder(undefined);
        open(target);
      },
      locateUnread: () => {
        setFilter('all');
        const inFolder = viewingFolder !== undefined;
        const displayedKeys =
          !inFolder && orderRef.current.folder === undefined && orderRef.current.keys.length > 0
            ? orderRef.current.keys
            : mainEntries.map((entry) => entry.key);
        const displayedSet = new Set(displayedKeys);
        const hasMissingUnread = mainConversations.some(
          (conversation) => !conversation.muted && conversation.unread > 0 && !displayedSet.has(listKey(conversation)),
        );
        if (!inFolder && hasMissingUnread) commitOrder();

        const sourceConversations =
          inFolder || hasMissingUnread
            ? mainConversations
            : items.flatMap((entry) => (entry.kind === 'conversation' ? [entry.conversation] : []));
        const unreadKeys = sourceConversations
          .filter((conversation) => !conversation.muted && conversation.unread > 0)
          .map((conversation) => listKey(conversation));

        if (unreadKeys.length === 0) {
          lastLocated.current = undefined;
          if (inFolder) setActiveFolder(undefined);
          if (query) setQuery('');
          if (reducedMotion) listRef.current?.scrollTo(0);
          else listRef.current?.scrollToIndex(0, { align: 'start', smooth: true });
          return;
        }

        const lastIndex = lastLocated.current ? unreadKeys.indexOf(lastLocated.current) : -1;
        const target = unreadKeys[(lastIndex + 1) % unreadKeys.length];
        if (!target) return;
        lastLocated.current = target;

        if (inFolder || searching || hasMissingUnread) {
          pendingLocate.current = target;
          if (inFolder) setActiveFolder(undefined);
          if (query) setQuery('');
        } else {
          focusRow(target);
        }
      },
    };
  }, [
    mainConversations,
    mainEntries,
    visible,
    items,
    viewingFolder,
    query,
    searching,
    reducedMotion,
    commitOrder,
    focusRow,
    selectedKey,
    conversationByKey,
    openOwned,
  ]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const selectConversation = useCallback(
    (conversation: Conversation) => {
      clearTimeout(highlightTimer.current);
      setHighlight(undefined);
      openOwned(conversation);
      if (queryRef.current.trim() !== '') pendingScroll.current = listKey(conversation);
      if (queryRef.current) setQuery('');
    },
    [openOwned],
  );
  // Has no row to scroll back to once the search clears.
  const selectContact = useCallback(
    (peer: Peer) => {
      onSelect(peer);
      setQuery('');
    },
    [onSelect],
  );
  const onRowDragOver = useCallback(
    (key: string, event: DragEvent<HTMLButtonElement>, disabled = false) => {
      if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
      if (!carriesDroppableImage(event.dataTransfer)) return;
      event.preventDefault();
      const droppable = online && !disabled;
      event.dataTransfer.dropEffect = droppable ? 'copy' : 'none';
      if (!dragging.current) {
        dragging.current = true;
        cancelReorder();
      }
      if (droppable) setDroppingKey((current) => (current === key ? current : key));
    },
    [cancelReorder, online],
  );
  const onRowDragLeave = useCallback((key: string, event: DragEvent<HTMLButtonElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    setDroppingKey((current) => (current === key ? undefined : current));
  }, []);
  const handleDropImage = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>, isContact: boolean, disabled = false) => {
      if (!(event.target instanceof Node && event.currentTarget.contains(event.target))) return;
      if (!carriesDraggedImage(event.dataTransfer) && !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      endDrag();
      if (!online || disabled) return;
      const result = readDroppedImage(event.dataTransfer);
      if (typeof result === 'string') {
        toast.danger(result);
        return;
      }
      if (!result) return;
      if (isContact) {
        onDropImage(peer, result);
        setQuery('');
        return;
      }
      clearTimeout(highlightTimer.current);
      setHighlight(undefined);
      onDropImage(peer, result);
      if (queryRef.current.trim() !== '') pendingScroll.current = peerKey(peer);
      if (queryRef.current) setQuery('');
    },
    [endDrag, onDropImage, online],
  );
  const onConversationDrop = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>, disabled = false) =>
      handleDropImage(peer, event, false, disabled),
    [handleDropImage],
  );
  const onContactDrop = useCallback(
    (peer: Peer, event: DragEvent<HTMLButtonElement>) => handleDropImage(peer, event, true),
    [handleDropImage],
  );

  const searchLabel =
    viewingFolder === 'assistant' ? '搜索群助手' : viewingFolder === 'shielded' ? '搜索已屏蔽的群' : '搜索会话和联系人';
  const searchPlaceholder =
    viewingFolder === 'assistant' ? '搜索群助手' : viewingFolder === 'shielded' ? '搜索已屏蔽的群' : '搜索会话和联系人';

  return (
    <div key={viewingFolder ?? 'main'} onKeyDown={onKeyDown} className={`flex min-h-0 flex-1 flex-col ${folderMotion}`}>
      {viewingFolder !== undefined && (
        <div className="flex shrink-0 items-center gap-1 px-3 pb-1.5">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label="返回会话列表"
            onPress={closeFolder}
            className="size-8 shrink-0 rounded-lg text-muted hover:text-foreground"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <span className="min-w-0 truncate font-medium text-sm">
            {viewingFolder === 'assistant' ? '群助手' : '已屏蔽的群'}{' '}
            <span className="font-normal text-muted tabular-nums">
              {viewingFolder === 'assistant' ? assistantConversations.length : shieldedConversations.length}
            </span>
          </span>
          {viewingFolder === 'assistant' && assistantSummary && assistantSummary.unreadGroups > 0 && (
            <Button
              variant="ghost"
              size="sm"
              isIconOnly
              aria-label="全部标为已读"
              isDisabled={markAssistantRead.isPending}
              onPress={() => markAssistantRead.mutate()}
              className="ml-auto size-8 shrink-0 rounded-lg text-muted hover:text-foreground"
            >
              <CheckCheck className="size-4" />
            </Button>
          )}
        </div>
      )}
      <SearchField
        aria-label={searchLabel}
        value={query}
        onChange={onQueryChange}
        onSubmit={() => {
          const first = visible[0];
          if (!searching) return;
          if (!first) {
            onSearchMessages(query);
            return;
          }
          if (first.kind === 'assistant') openFolder('assistant');
          else if (first.kind === 'shielded') openFolder('shielded');
          else if (first.kind === 'contact') selectContact(first.peer);
          else selectConversation(first.conversation);
        }}
        className="shrink-0 px-3 pb-1.5"
      >
        <SearchField.Group className="h-9 rounded-xl bg-default/65 shadow-none">
          <SearchField.SearchIcon />
          <SearchField.Input placeholder={searchPlaceholder} />
          <SearchField.ClearButton />
        </SearchField.Group>
      </SearchField>
      {!viewingFolder && !searching && (
        <Tabs
          selectedKey={filter}
          onSelectionChange={(key) => {
            setFilter(key as Filter);
            listRef.current?.scrollTo(0);
          }}
          className="shrink-0 gap-0 px-3 pb-2"
        >
          <Tabs.ListContainer>
            <Tabs.List className="w-full" aria-label="会话筛选">
              {Object.entries(filters).map(([id, label]) => (
                <Tabs.Tab key={id} id={id} className="h-7 flex-1 gap-1 px-1 text-xs">
                  {label}
                  {id === 'drafts' && Boolean(draftPreviews?.size) && (
                    <span className="text-[10px] tabular-nums">{draftPreviews?.size}</span>
                  )}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      )}
      {searching && (
        <button
          type="button"
          className="mx-3 mb-2 flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-default-hover"
          onClick={() => onSearchMessages(query)}
        >
          <Search className="size-4 shrink-0 text-muted" />
          <span className="truncate">搜索全部消息中的「{query.trim()}」</span>
        </button>
      )}
      <div
        onPointerEnter={onPointerActive}
        onPointerMove={onPointerActive}
        onPointerLeave={onPointerLeave}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) {
            endDrag();
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        {visible.length === 0 ? (
          <p className="px-6 py-10 text-center text-muted text-sm">
            {searching
              ? viewingFolder
                ? '没有找到群聊'
                : '没有找到会话或联系人'
              : viewingFolder || filter === 'all'
                ? '还没有会话'
                : filter === 'drafts'
                  ? '没有未发送的草稿'
                  : filter === 'groups'
                    ? '还没有群聊'
                    : '没有未读会话'}
          </p>
        ) : (
          <VList
            ref={listRef}
            data={visible}
            itemSize={rowHeightHint}
            role="list"
            onScroll={onScroll}
            className="min-h-0 flex-1 pb-1.5"
          >
            {(entry) => {
              if (entry.kind === 'assistant') {
                return (
                  <AssistantRow
                    key={entry.key}
                    summary={entry.summary}
                    onOpen={openAssistant}
                    onMarkAllRead={handleMarkAssistantRead}
                  />
                );
              }
              if (entry.kind === 'shielded') {
                return <ShieldedRow key={entry.key} summary={entry.summary} onOpen={openShielded} />;
              }
              if (entry.kind === 'contact') {
                return (
                  <ContactRow
                    draft={draftPreviews?.get(entry.key)}
                    key={entry.key}
                    peer={entry.peer}
                    name={entry.name}
                    active={selected !== undefined && samePeer(selected, entry.peer)}
                    dropping={droppingKey === entry.key}
                    onSelect={selectContact}
                    onDragOver={onRowDragOver}
                    onDragLeave={onRowDragLeave}
                    onDrop={onContactDrop}
                  />
                );
              }
              const { conversation } = entry;
              const readOnly =
                (!conversation.owner || conversation.owner.current) &&
                friendsReady &&
                conversation.peer.scene === 'friend' &&
                conversation.peer.uin !== selfUin &&
                !friendsByUin.has(conversation.peer.uin);
              const active = selectedKey === entry.key;
              const highlighted = highlight?.key === entry.key;
              const draft = active && filter !== 'drafts' ? undefined : draftPreviews?.get(entry.key);
              return (
                <ConversationRow
                  key={entry.key}
                  conversation={conversation}
                  online={online}
                  readOnly={readOnly}
                  active={active}
                  dropping={droppingKey === entry.key}
                  highlighted={highlighted}
                  highlightSeq={highlight?.seq ?? 0}
                  draft={draft}
                  onSelect={selectConversation}
                  onDragOver={onRowDragOver}
                  onDragLeave={onRowDragLeave}
                  onDrop={onConversationDrop}
                  onTogglePin={togglePin}
                  onSetMsgMask={changeMsgMask}
                />
              );
            }}
          </VList>
        )}
      </div>
    </div>
  );
}
