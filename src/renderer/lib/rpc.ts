import { PortConnection, portLink } from '@acidify/cecilia-rpc/port-link';
import type { CoreRouter } from '@acidify/cecilia-rpc/router';
import { QueryClient } from '@tanstack/react-query';
import { createTRPCClient, httpLink, httpSubscriptionLink, splitLink, TRPCClientError } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
import { useSyncExternalStore } from 'react';

// The only renderer file allowed to reach into the main process, and only for types.
import type { ShellRouter } from '#main/shell-rpc.ts';

export type { ChatUpdate, CoreInputs, CoreOutputs } from '@acidify/cecilia-rpc/router';

export type {
  GitHubCommitPreview,
  GitHubIssuePreview,
  GitHubPreviewData,
  GitHubPreviewResult,
  GitHubProfilePreview,
  GitHubPullPreview,
  GitHubReleasePreview,
  GitHubRepoPreview,
  GitHubStatus,
  GitHubTarget,
} from '#main/extensions/github-preview/schema.ts';
export type {
  QmGroupPreview,
  QmPreviewData,
  QmPreviewResult,
  QmTarget,
  QmUserPreview,
} from '#main/extensions/qm-preview/schema.ts';
export type { QuickLoginStateKind, QuickLoginStatus } from '#main/extensions/quick-login/schema.ts';
export type {
  ImageCacheProgressUpdate,
  ShellInputs,
  ShellOutputs,
  StartUploadRequest,
  UploadEvent,
  UploadPhase,
} from '#main/shell-rpc.ts';

/** The account process, over the MessagePort the preload hands over (again after every restart or switch). */
const connection = new PortConnection();
let portProfile: string | null | undefined;
const portListeners = new Set<() => void>();
function observePort(listener: () => void) {
  portListeners.add(listener);
  return () => {
    portListeners.delete(listener);
  };
}

/** Never mount a composer until both the account registry and the RPC port point to the same profile. */
export function usePortProfile() {
  return useSyncExternalStore(observePort, () => portProfile);
}
window.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (
    event.source !== window ||
    event.origin !== window.location.origin ||
    event.data?.type !== 'cecilia:core-port' ||
    !port
  )
    return;
  portProfile = event.data.profileId;
  connection.attach(port);
  for (const listener of portListeners) listener();
});

/** Runs `listener` whenever the window receives a replacement port from the main process. */
export function onCorePortReconnect(listener: () => void): () => void {
  return connection.onReconnect(listener);
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Kept current by the updates subscription instead of refetching.
      staleTime: Number.POSITIVE_INFINITY,
      refetchOnWindowFocus: false,
      retry: (count, error) => count < 1 && !(error instanceof TRPCClientError),
    },
    mutations: { retry: false, gcTime: 0 },
  },
});

export const coreClient = createTRPCClient<CoreRouter>({ links: [portLink(connection)] });
export const core = createTRPCOptionsProxy<CoreRouter>({ client: coreClient, queryClient });

/** The main process, served from app://primeranieve like the page itself. */
export const shellClient = createTRPCClient<ShellRouter>({
  links: [
    splitLink({
      condition: (op) => op.type === 'subscription',
      true: httpSubscriptionLink({ url: '/api/trpc' }),
      false: httpLink({ url: '/api/trpc' }),
    }),
  ],
});
export const shell = createTRPCOptionsProxy<ShellRouter>({ client: shellClient, queryClient });

/** The user-facing message of a failed request. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后重试';
}

/** The message for each invalid input field of a failed request, by field name. */
export function fieldErrors(error: unknown): Record<string, string | undefined> {
  if (!(error instanceof TRPCClientError)) return {};
  const data = error.data as { fieldErrors?: Record<string, string[] | undefined> } | undefined;
  const fields = data?.fieldErrors ?? {};
  return Object.fromEntries(Object.entries(fields).map(([field, messages]) => [field, messages?.[0]]));
}
