import { Dropdown, Spinner } from '@heroui/react';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, House, UsersRound } from 'lucide-react';
import type { ReactNode } from 'react';

import PeerAvatar from '@/components/PeerAvatar';
import { type SwitchProfile, useSessions } from '@/lib/account-sessions';
import { shell } from '@/lib/rpc';

export interface AccountActions {
  onSwitchAccount: SwitchProfile;
  onManageAccounts: () => void;
  switchingAccount: boolean;
}

interface Props extends AccountActions {
  children: ReactNode;
  label: string;
  className: string;
  onHome?: () => void;
}

export const sessionNames = {
  online: '在线',
  offline: '离线',
  'logged-out': '未登录',
  'logging-in': '正在登录',
} satisfies Record<import('@acidify/cecilia-plugin-sdk/model').AccountLoginState, string>;

export default function AccountSwitcher({
  children,
  label,
  className,
  onHome,
  onSwitchAccount,
  onManageAccounts,
  switchingAccount,
}: Props) {
  const accounts = useQuery(shell.accounts.state.queryOptions()).data;
  const sessions = useSessions();
  const activeId = accounts?.activeId;
  const ordered = [...(accounts?.profiles ?? [])].sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
  return (
    <Dropdown>
      <Dropdown.Trigger aria-label={label} className={className} isDisabled={switchingAccount}>
        {children}
        {!onHome &&
          (switchingAccount ? (
            <Spinner size="sm" color="current" className="size-3.5 shrink-0 text-muted" />
          ) : (
            <ChevronDown
              aria-hidden
              className="size-3.5 shrink-0 text-muted transition-transform group-aria-expanded:rotate-180"
            />
          ))}
      </Dropdown.Trigger>
      <Dropdown.Popover
        placement={onHome ? 'right top' : 'bottom start'}
        offset={6}
        className="app-no-drag max-h-[min(24rem,calc(100dvh-6rem))] w-64 rounded-xl"
      >
        <Dropdown.Menu
          aria-label="切换账号"
          className="gap-0.5"
          onAction={(key) => {
            if (switchingAccount) return;
            if (key === 'manage') onManageAccounts();
            else if (key === 'home') onHome?.();
            else if (key !== activeId) onSwitchAccount(String(key));
          }}
        >
          {ordered.map((profile) => {
            const current = profile.id === activeId;
            const session = accounts?.mergeConversations ? sessions.find((s) => s.id === profile.id) : undefined;
            const name = profile.nickname || String(profile.uin);
            const unread = session?.status.unread ?? 0;
            return (
              <Dropdown.Item
                key={profile.id}
                id={profile.id}
                textValue={`${name} ${profile.uin}`}
                aria-label={`${current ? '当前账号' : '切换到'} ${name} ${profile.uin}`}
                className="gap-2.5 rounded-lg px-2 py-2"
              >
                <div className="relative shrink-0">
                  <PeerAvatar peer={{ scene: 'friend', uin: profile.uin }} name={name} size="sm" />
                  {session && (
                    <span
                      className={`absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-overlay ${session.status.login === 'online' ? 'bg-success' : 'bg-muted'}`}
                    />
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate font-medium text-sm">{name}</span>
                  <span className="flex items-center gap-2 text-muted text-[11px]">
                    {profile.nickname && <span className="font-mono">{profile.uin}</span>}
                    {session && <span>{sessionNames[session.status.login]}</span>}
                  </span>
                </div>
                {unread > 0 && (
                  <span className="text-xs text-muted tabular-nums">{unread > 99 ? '99+' : unread} 未读</span>
                )}
                {current && <Check className="size-4 shrink-0 text-accent-soft-foreground" />}
              </Dropdown.Item>
            );
          })}
          {onHome && (
            <Dropdown.Item id="home" textValue="返回首页" className="gap-2.5 rounded-lg px-2 py-2">
              <House className="size-4 text-muted" />
              返回首页
            </Dropdown.Item>
          )}
          <Dropdown.Item id="manage" textValue="账号管理" className="gap-2.5 rounded-lg px-2 py-2">
            <UsersRound className="size-4 text-muted" />
            账号管理
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
