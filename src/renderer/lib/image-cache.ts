import type { LoginState } from '@acidify/cecilia-core/model/login';
import { queryOptions } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';

import { core, coreClient, type ImageCacheProgressUpdate, queryClient, shell, shellClient } from '@/lib/rpc';

/** Image URLs expire; one this old is fetched again the next time it is shown. */
export const imageUrlLifetime = 30 * 60 * 1000;

/** Prefix of every query made by `chatImageOptions`. */
export const chatImageKey = ['chat-image'] as const;

export interface ChatImageProgress {
  phase: 'queued' | 'downloading';
  received: number;
  total: number;
}

const progressByFileId = new Map<string, ChatImageProgress>();
const listenersByFileId = new Map<string, Set<() => void>>();

function notifyFileId(fileId: string) {
  const listeners = listenersByFileId.get(fileId);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

function subscribeFileId(fileId: string, listener: () => void): () => void {
  let set = listenersByFileId.get(fileId);
  if (!set) {
    set = new Set();
    listenersByFileId.set(fileId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listenersByFileId.delete(fileId);
  };
}

const noopSubscribe = () => () => {};

/** Applies a live queue/download progress update pushed from the main process `ImageCache`. */
export function applyImageCacheProgress(update: ImageCacheProgressUpdate) {
  const activeId = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (activeId && update.accountId !== activeId) return;
  if (update.phase === 'done') {
    for (const fileId of update.fileIds) {
      if (!progressByFileId.delete(fileId)) continue;
      notifyFileId(fileId);
    }
    return;
  }
  const next: ChatImageProgress = {
    phase: update.phase,
    received: update.received,
    total: update.total,
  };
  for (const fileId of update.fileIds) {
    progressByFileId.set(fileId, next);
    notifyFileId(fileId);
  }
}

/** Drops all transient image download progress entries on account switch or logout. */
export function clearImageCacheProgress() {
  if (progressByFileId.size === 0) return;
  const affected = [...progressByFileId.keys()];
  progressByFileId.clear();
  for (const fileId of affected) notifyFileId(fileId);
}

/** Subscribes to the live download progress of a single chat image `fileId`, re-rendering only that image. */
export function useChatImageProgress(fileId: string | undefined): ChatImageProgress | undefined {
  const subscribe = useCallback(
    (listener: () => void) => (fileId ? subscribeFileId(fileId, listener) : noopSubscribe()),
    [fileId],
  );
  return useSyncExternalStore(subscribe, () => (fileId ? progressByFileId.get(fileId) : undefined));
}

/** Resets a failed or broken chat image query back to pending so it fetches a fresh URL and retries caching. */
export function retryChatImage(fileId: string): Promise<void> {
  return queryClient.resetQueries({ queryKey: [...chatImageKey, fileId], exact: true });
}

async function activeAccountId(): Promise<string> {
  const cached = queryClient.getQueryData(shell.accounts.state.queryKey())?.activeId;
  if (cached) return cached;
  const fresh = (await queryClient.fetchQuery(shell.accounts.state.queryOptions())).activeId;
  if (!fresh) throw new Error('尚未选择账号');
  return fresh;
}

/** Restored chats can render before the saved session reconnects. Only cache misses need to wait. */
function waitForImageLogin(signal: AbortSignal): Promise<void> | undefined {
  const cache = queryClient.getQueryCache();
  const login = cache.find<LoginState>({ queryKey: core.login.state.queryKey() });
  if (login?.state.data?.kind !== 'logging-in') return;
  return new Promise<void>((resolve) => {
    const unsubscribe = cache.subscribe((event) => {
      if (event.query === login && (event.type === 'removed' || login.state.data?.kind !== 'logging-in')) finish();
    });
    function finish() {
      unsubscribe();
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Where to show the image of a message from. The main process keeps every image it has fetched, so the server is
 * asked for an address only the first time; an image that cannot be kept is shown from the server as before.
 */
async function resolveChatImage(fileId: string, signal: AbortSignal): Promise<string> {
  const accountId = await activeAccountId();
  signal.throwIfAborted();
  const cached = await shellClient.media.imageCached.query({ accountId, fileId });
  signal.throwIfAborted();
  if (cached) return cached.src;
  if (!fileId.startsWith('local:')) {
    await waitForImageLogin(signal);
    signal.throwIfAborted();
    if (queryClient.getQueryData(core.login.state.queryKey())?.kind !== 'online')
      throw new Error('账号离线，暂时无法加载图片');
  }
  const url = await coreClient.media.imageUrl.query({ fileId }, { signal });
  signal.throwIfAborted();
  // Not a server address: an image sent from here that the server does not hold yet comes as a data URL.
  if (!/^https?:/.test(url)) return url;
  try {
    return (await shellClient.media.cacheImage.mutate({ accountId, fileId, url })).src;
  } catch {
    return url;
  }
}

/** The address a chat image is shown from, by the `fileId` of its segment. */
export const chatImageOptions = (fileId: string) =>
  queryOptions({
    queryKey: [...chatImageKey, fileId],
    queryFn: ({ signal }) => resolveChatImage(fileId, signal),
    staleTime: imageUrlLifetime,
  });
