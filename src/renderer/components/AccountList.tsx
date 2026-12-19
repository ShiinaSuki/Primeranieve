import { Button, Chip, Spinner, toast } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { ArrowLeftRight, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { sessionNames } from '@/components/AccountSwitcher';
import PeerAvatar from '@/components/PeerAvatar';
import RemoveAccountDialog from '@/components/RemoveAccountDialog';
import { useSessions } from '@/lib/account-sessions';
import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

type AccountProfile = ShellOutputs['accounts']['state']['profiles'][number];

interface Props {
  profiles: AccountProfile[];
  activeId: string | null;
  removable?: boolean;
  onSwitched?: () => void;
  className?: string;
}

/** Lists saved local account profiles with quick switching and confirmed deletion. */
export default function AccountList({ profiles, activeId, onSwitched, className, removable = true }: Props) {
  const sessions = useSessions();
  const [removing, setRemoving] = useState<AccountProfile | null>(null);
  const switchAccount = useMutation({
    ...shell.accounts.switch.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
      onSwitched?.();
    },
    onError: (error) => toast.danger(errorMessage(error)),
  });

  const switchingId = switchAccount.isPending ? switchAccount.variables?.id : undefined;

  return (
    <>
      <ul className={`flex flex-col divide-y divide-separator ${className ?? ''}`}>
        {profiles.map((profile) => {
          const isActive = profile.id === activeId;
          const session = sessions.find((s) => s.id === profile.id);
          const displayName = profile.nickname || String(profile.uin);
          return (
            <li key={profile.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <PeerAvatar peer={{ scene: 'friend', uin: profile.uin }} name={displayName} size="sm" previewable />
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className={`truncate text-sm ${profile.nickname ? 'font-medium' : 'font-mono font-medium'}`}>
                    {displayName}
                  </span>
                  {isActive && (
                    <Chip size="sm" variant="soft" color="accent" className="shrink-0">
                      当前
                    </Chip>
                  )}
                </div>
                <div className="flex items-center gap-2 truncate text-muted text-xs">
                  {profile.nickname && <span className="font-mono">{profile.uin}</span>}
                  {session && <span className="truncate">{sessionNames[session.status.login]}</span>}
                  {!!session?.status.unread && (
                    <span className="shrink-0 tabular-nums">{session.status.unread} 未读</span>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!isActive && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label={`切换到 ${displayName}`}
                    isPending={switchingId === profile.id}
                    isDisabled={switchAccount.isPending}
                    onPress={() => switchAccount.mutate({ id: profile.id })}
                  >
                    {switchingId === profile.id ? (
                      <Spinner size="sm" color="current" className="size-3.5" />
                    ) : (
                      <ArrowLeftRight className="size-3.5" aria-hidden="true" />
                    )}
                  </Button>
                )}
                {removable && (
                  <Button
                    size="sm"
                    variant="ghost"
                    isIconOnly
                    aria-label={`删除账号 ${displayName}`}
                    isDisabled={switchAccount.isPending}
                    onPress={() => setRemoving(profile)}
                  >
                    <Trash2 className="size-3.5 text-muted" aria-hidden="true" />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <RemoveAccountDialog profile={removing} onClose={() => setRemoving(null)} />
    </>
  );
}
