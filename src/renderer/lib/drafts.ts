import type { ChatMessage } from '@acidify/cecilia-core/model/message';
import { type Peer, peerKey } from '@acidify/cecilia-core/model/peer';
import type { ImageSubType } from '@acidify/cecilia-core/model/segment';
import { useQueries, useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import type { PastedImage } from './composer-images';
import { queryClient, type ShellOutputs } from './rpc';

export type LocalPart =
  | { type: 'text'; text: string }
  | { type: 'mention'; uin: number | null; name: string }
  | { type: 'face'; faceId: number; summary: string }
  | { type: 'image'; image: PastedImage };

export type ComposerDraftPart =
  | LocalPart
  | { type: 'remote-image'; fileId?: string; src?: string; summary: string; subType?: ImageSubType };

export interface ComposerDraft {
  parts: ComposerDraftPart[];
  replyTo?: ChatMessage;
}

type Backend = ShellOutputs['backend']['state'];
export function draftScope(backend: Backend | undefined, profile: string) {
  const server = backend?.mode === 'remote' ? (backend.mock ? 'remote-mock' : backend.url) : 'local';
  return JSON.stringify([server, profile]);
}

type Drafts = ReadonlyMap<string, ComposerDraft>;
const emptyDrafts: Drafts = new Map();
const keyFor = (scope: string) => ['composer-drafts', scope] as const;
const storeName = 'conversations';
let database: Promise<IDBDatabase> | undefined;

// Browser structured cloning retains pasted blobs, unlike a JSON preference or temporary object URL.
function openDatabase() {
  if (database) return database;
  database = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('primeranieve-drafts', 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(storeName, { keyPath: ['scope', 'key'] });
      store.createIndex('scope', 'scope');
    };
    req.onerror = () => {
      database = undefined;
      reject(req.error);
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        database = undefined;
      };
      db.onclose = () => {
        database = undefined;
      };
      resolve(db);
    };
  });
  return database;
}

async function load(scope: string): Promise<Drafts> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const query = db.transaction(storeName).objectStore(storeName).index('scope').getAll(scope);
    query.onerror = () => reject(query.error);
    query.onsuccess = () => {
      const drafts = new Map<string, ComposerDraft>();
      for (const row of query.result) {
        if (typeof row.key === 'string' && Array.isArray(row.draft?.parts)) drafts.set(row.key, row.draft);
      }
      resolve(drafts);
    };
  });
}

async function change(update: (store: IDBObjectStore) => void) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    update(tx.objectStore(storeName));
  });
}

// Account removal can race with the previous editor's unmount and pending sends.
const generations = new Map<string, number>();

export async function removeDrafts(scope: string) {
  generations.set(scope, (generations.get(scope) ?? 0) + 1);
  queryClient.removeQueries({ queryKey: keyFor(scope) });
  await change((store) => store.delete(IDBKeyRange.bound([scope], [scope, []])));
}

/** Read other profiles' previews through the same per-scope cache as each composer. */
export function useOtherDrafts(scopes: string[]) {
  return useQueries({
    queries: scopes.map((scope) => ({
      queryKey: keyFor(scope),
      queryFn: () => load(scope),
      retry: false,
      gcTime: 0,
      staleTime: Infinity,
    })),
    combine: combineDrafts,
  });
}
function combineDrafts(results: readonly { data: Drafts | undefined }[]) {
  return results.map((result) => result.data ?? emptyDrafts);
}

export function useDrafts(scope: string) {
  const generation = useMemo(() => generations.get(scope), [scope]);
  const query = useQuery({
    queryKey: keyFor(scope),
    queryFn: () => load(scope),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const [writeError, setWriteError] = useState(false);
  const save = useCallback(
    (peer: Peer, draft: ComposerDraft | undefined, expected?: ComposerDraft) => {
      if (generation !== generations.get(scope)) return;
      const key = peerKey(peer);
      const queryKey = keyFor(scope);
      const previous = queryClient.getQueryData<Drafts>(queryKey) ?? emptyDrafts;
      if (expected && previous.get(key) !== expected) return;
      if (!draft && !previous.has(key)) return;
      const next = new Map(previous);
      if (draft) next.set(key, draft);
      else next.delete(key);
      queryClient.setQueryData<Drafts>(queryKey, next);
      void change((store) => {
        if (draft) store.put({ scope, key, draft });
        else store.delete([scope, key]);
      }).then(
        () => setWriteError(false),
        () => setWriteError(true),
      );
    },
    [generation, scope],
  );
  return { drafts: query.data ?? emptyDrafts, loading: query.isPending, failed: query.isError || writeError, save };
}
