import type { LoginState } from '@acidify/cecilia-core/model/login';
import { productName } from '@acidify/cecilia-core/model/product';
import { Button, Spinner, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { RotateCw, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';

import AccountSwitcher, { type AccountActions } from '@/components/AccountSwitcher';
import AppLogo from '@/components/AppLogo';
import { backendConnectionLabels } from '@/components/BackendCard';
import PeerAvatar from '@/components/PeerAvatar';
import { hasCustomWindowControls, useSidebarHeaderMode } from '@/lib/preferences';
import { core, errorMessage, shell } from '@/lib/rpc';

const sidebarHeaderClass = hasCustomWindowControls
  ? 'app-drag flex h-16 shrink-0 items-center gap-3 pl-4 pr-2'
  : 'flex h-12 shrink-0 items-center gap-3 px-5 pb-3';

/** The account header stays available while the current account reconnects. */
export default function SidebarHeader({ state, ...actions }: { state: LoginState } & AccountActions) {
  const mode = useSidebarHeaderMode();
  const backend = useQuery(shell.backend.state.queryOptions());
  const accounts = useQuery(shell.accounts.state.queryOptions());
  const sync = useQuery({ ...core.sync.state.queryOptions(), enabled: state.kind === 'online' });
  const reconnect = useMutation({
    ...shell.backend.reconnect.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const remoteDisconnected = backend.data?.mode === 'remote' && backend.data.connection !== 'connected';
  if (remoteDisconnected && backend.data) {
    const busy = backend.data.connection === 'connecting' || backend.data.connection === 'reconnecting';
    return (
      <div className={sidebarHeaderClass}>
        <AppLogo size="sm" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm leading-5">{productName}</span>
          <span className="flex items-center gap-1.5 text-[11px] text-warning-soft-foreground leading-4">
            {busy ? <Spinner size="sm" color="current" className="size-3" /> : <WifiOff className="size-3 shrink-0" />}
            <span className="truncate">{backend.data.error ?? backendConnectionLabels[backend.data.connection]}</span>
          </span>
        </div>
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label="重新连接远端服务"
          isPending={reconnect.isPending}
          onPress={() => reconnect.mutate()}
          className="app-no-drag size-7 shrink-0"
        >
          <RotateCw className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    );
  }

  const profiles = accounts.data?.profiles ?? [];
  const canOpenMenu = profiles.length > 0;

  let content: ReactNode;
  let triggerLabel = '切换账号';

  if (state.kind === 'online') {
    const syncing = sync.data?.syncing === true;
    if (mode === 'brand') {
      content = syncing ? (
        <>
          <AppLogo size="sm" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium text-sm leading-5">{productName}</span>
            <span className="flex items-center gap-1.5 text-[11px] text-muted leading-4">
              <Spinner size="sm" color="current" className="size-3" />
              <span className="truncate">正在同步…</span>
            </span>
          </div>
        </>
      ) : (
        <>
          <AppLogo size="sm" />
          <span className="min-w-0 flex-1 truncate font-semibold text-base tracking-tight">{productName}</span>
        </>
      );
    } else {
      const { self } = state;
      triggerLabel = `切换账号，当前账号 ${self.nickname || self.uin}`;
      content = (
        <>
          <PeerAvatar
            peer={{ scene: 'friend', uin: self.uin }}
            name={self.nickname}
            size="sm"
            previewable={!canOpenMenu}
          />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate font-medium text-sm leading-5">{self.nickname}</span>
            {syncing ? (
              <span className="flex items-center gap-1.5 text-[11px] text-muted leading-4">
                <Spinner size="sm" color="current" className="size-3" />
                <span className="truncate">正在同步…</span>
              </span>
            ) : (
              <span className="truncate font-mono text-[11px] text-muted leading-4">{self.uin}</span>
            )}
          </div>
        </>
      );
    }
  } else {
    const offline = state.kind === 'offline';
    const loggingIn = state.kind === 'logging-in';
    const status = offline ? `连接已断开${state.retryAt ? '，正在重连' : ''}` : loggingIn ? '正在登录…' : '未登录';
    content = (
      <>
        <AppLogo size="sm" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-sm leading-5">{productName}</span>
          <span
            className={`flex items-center gap-1.5 text-[11px] leading-4 ${offline ? 'text-warning-soft-foreground' : 'text-muted'}`}
          >
            {loggingIn ? (
              <Spinner size="sm" color="current" className="size-3" />
            ) : (
              <WifiOff className="size-3 shrink-0" />
            )}
            <span className="truncate">{status}</span>
          </span>
        </div>
      </>
    );
  }

  if (!canOpenMenu) {
    return <div className={sidebarHeaderClass}>{content}</div>;
  }

  return (
    <div className={sidebarHeaderClass}>
      <AccountSwitcher
        {...actions}
        label={triggerLabel}
        className="app-no-drag group -mx-2 -my-1 flex h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl px-2 text-left text-foreground outline-none hover:bg-default-hover focus-visible:ring-2 focus-visible:ring-focus focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar active:scale-[0.985] aria-expanded:bg-default-hover disabled:cursor-default disabled:hover:bg-transparent data-[pressed=true]:scale-[0.985]"
      >
        {content}
      </AccountSwitcher>
    </div>
  );
}
