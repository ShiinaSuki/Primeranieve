import {
  hostedProtocol,
  hostedSignerUrl,
  isHostedSigner,
  localSignerUrl,
  type SettingsView,
  signerGuide,
} from '@acidify/cecilia-core/model/settings';
import { Button, FieldError, Input, Label, ListBox, Select, Tabs, TextField, toast } from '@heroui/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronDown, FolderOpen, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

import { errorMessage, queryClient, type ShellOutputs, shell } from '@/lib/rpc';

export function useSignOptions(settings: SettingsView) {
  const [advanced, setAdvanced] = useState(Boolean(settings.signUrl && !isHostedSigner(settings.signUrl)));
  const [local, setLocal] = useState(settings.signUrl.startsWith(`${localSignerUrl}/`));
  const [customUrl, setCustomUrl] = useState(local ? '' : settings.signUrl);
  const [signToken, setSignToken] = useState('');
  const preferred = settings.appInfoOptions.find((option) => option.id === hostedProtocol)?.id ?? settings.appInfo;
  const [appInfo, setAppInfo] = useState(settings.signUrl ? settings.appInfo : preferred);
  const [problem, setProblem] = useState('');
  const backend = useQuery(shell.backend.state.queryOptions()).data;
  const canManage = backend?.mode === 'local';
  const signer = useQuery({ ...shell.signer.state.queryOptions(), enabled: canManage, refetchOnMount: 'always' });
  const address = canManage ? signer.data?.address : undefined;
  const signUrl = advanced
    ? local
      ? (address ?? '')
      : customUrl.trim()
    : isHostedSigner(settings.signUrl)
      ? settings.signUrl
      : hostedSignerUrl;
  const reuse = settings.hasSignToken && settings.signUrl === signUrl && signUrl !== '';
  const clear = () => {
    setSignToken('');
    setProblem('');
  };
  const validate = () => {
    if (advanced && local && !address) {
      setProblem('请先选择并检查本机签名组件');
      return false;
    }
    if (isHostedSigner(signUrl) && !signToken.trim() && !reuse) {
      setProblem('请填写已绑定此 QQ 号的授权 Token');
      return false;
    }
    setProblem('');
    return true;
  };
  return {
    advanced,
    local,
    canManage,
    customUrl,
    signer: signer.data,
    signUrl,
    signToken,
    reuse,
    problem,
    validate,
    clear,
    appInfo: advanced ? appInfo : settings.signUrl && isHostedSigner(settings.signUrl) ? settings.appInfo : preferred,
    setAppInfo,
    toggle: () => {
      clear();
      setAdvanced(!advanced);
    },
    selectLocal: (value: boolean) => {
      if (value !== local) {
        clear();
        setLocal(value);
      }
    },
    setCustomUrl: (url: string) => {
      if (customUrl.trim() !== url.trim()) clear();
      setCustomUrl(url);
    },
    setSignToken: (value: string) => {
      setSignToken(value);
      setProblem('');
    },
  };
}

type Config = ReturnType<typeof useSignOptions>;
type Variant = 'primary' | 'secondary';

function LocalSignerOptions({ config, variant, disabled }: { config: Config; variant: Variant; disabled: boolean }) {
  const [port, setPort] = useState(String(config.signer?.port ?? 8080));
  const success = (next: ShellOutputs['signer']['state']) => {
    queryClient.setQueryData(shell.signer.state.queryKey(), next);
    if (next?.address !== config.signer?.address) config.clear();
  };
  const choose = useMutation({ ...shell.signer.select.mutationOptions(), onSuccess: success });
  const check = useMutation({ ...shell.signer.check.mutationOptions(), onSuccess: success });
  const remove = useMutation({ ...shell.signer.clear.mutationOptions(), onSuccess: success });
  const busy = disabled || choose.isPending || check.isPending || remove.isPending;
  const error = choose.error ?? check.error ?? remove.error;
  const reset = () => {
    choose.reset();
    check.reset();
    remove.reset();
  };
  if (!config.canManage) return <p className="text-muted text-xs">本机组件仅在本机模式下可用。</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-muted text-xs leading-5">
        选择你信任的 Lagrange V2 兼容程序。登录时自动启动，退出应用时停止。安装包不含签名程序。
      </p>
      <div className="flex items-end gap-2">
        <TextField
          aria-label="本机端口"
          variant={variant}
          className="min-w-0 flex-1"
          value={port}
          onChange={(value) => setPort(value.replace(/\D/g, '').slice(0, 5))}
          isDisabled={busy}
        >
          <Label>本机端口</Label>
          <Input className="font-mono" inputMode="numeric" />
        </TextField>
        <Button
          type="button"
          variant="secondary"
          isPending={choose.isPending}
          isDisabled={busy || Number(port) < 1024 || Number(port) > 65535}
          onPress={() => {
            reset();
            choose.mutate({ port: Number(port) });
          }}
        >
          <FolderOpen className="size-4" />
          {config.signer ? '重新选择' : '选择程序'}
        </Button>
      </div>
      {config.signer && (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          <span className="min-w-0 flex-1 truncate">
            {config.signer.name} {config.signer.running ? '运行中' : '按需启动'}{' '}
            <span className="font-mono">:{config.signer.port}</span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            isDisabled={busy}
            isPending={check.isPending}
            onPress={() => {
              reset();
              check.mutate();
            }}
          >
            检查
          </Button>
          <Button
            size="sm"
            variant="ghost"
            type="button"
            isDisabled={busy}
            onPress={() => {
              reset();
              remove.mutate();
            }}
          >
            解除
          </Button>
        </div>
      )}
      {error && <p className="text-xs text-danger">{errorMessage(error)}</p>}
    </div>
  );
}

export default function SignOptions({
  settings,
  config,
  errors,
  variant,
  disabled,
  adding = false,
  autoFocus = false,
}: {
  settings: SettingsView;
  config: Config;
  errors: Record<string, string | undefined>;
  variant: Variant;
  disabled: boolean;
  adding?: boolean;
  autoFocus?: boolean;
}) {
  const open = useMutation({
    ...shell.system.openExternal.mutationOptions(),
    onError: (error) => toast.danger(errorMessage(error)),
  });
  const { advanced, local, reuse } = config;
  const placeholder = reuse
    ? adding
      ? '留空沿用当前账号的 Token'
      : '已设置，留空不变'
    : advanced
      ? '按服务要求填写'
      : '填写已绑定此 QQ 号的 Token';
  const disclosure = (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      className="-ml-2 h-8 self-start gap-1 rounded-lg px-2 text-muted text-xs"
      aria-expanded={advanced}
      isDisabled={disabled}
      onPress={config.toggle}
    >
      <ChevronDown className={`size-3.5 transition-transform ${advanced ? 'rotate-180' : ''}`} />
      高级登录选项
    </Button>
  );
  return (
    <>
      {advanced && disclosure}
      {advanced && (
        <>
          {config.canManage && (
            <Tabs
              selectedKey={local ? 'local' : 'custom'}
              onSelectionChange={(key) => config.selectLocal(key === 'local')}
              className="w-full"
            >
              <Tabs.ListContainer>
                <Tabs.List aria-label="签名方式" className="w-full">
                  <Tabs.Tab id="custom" className="flex-1">
                    自定义地址
                    <Tabs.Indicator />
                  </Tabs.Tab>
                  <Tabs.Tab id="local" className="flex-1">
                    本机组件
                    <Tabs.Indicator />
                  </Tabs.Tab>
                </Tabs.List>
              </Tabs.ListContainer>
            </Tabs>
          )}
          {local ? (
            <LocalSignerOptions config={config} variant={variant} disabled={disabled} />
          ) : (
            <TextField
              variant={variant}
              value={config.customUrl}
              onChange={config.setCustomUrl}
              isInvalid={!!errors.signUrl}
              isDisabled={disabled}
            >
              <Label>签名服务地址</Label>
              <Input className="font-mono" placeholder="https://" spellCheck={false} autoFocus={autoFocus} />
              <FieldError>{errors.signUrl}</FieldError>
            </TextField>
          )}
        </>
      )}
      <div className="flex flex-col gap-1.5">
        <TextField
          variant={variant}
          type="password"
          value={config.signToken}
          onChange={config.setSignToken}
          isDisabled={disabled}
          isInvalid={!!config.problem || !!errors.signToken}
        >
          <Label>{advanced ? '签名服务 Token' : '授权 Token'}</Label>
          <Input placeholder={placeholder} autoComplete="off" spellCheck={false} autoFocus={autoFocus && !advanced} />
          <FieldError>{config.problem || errors.signToken}</FieldError>
        </TextField>
        {!advanced && (
          <div className="flex items-center justify-between gap-1 text-xs text-muted">
            <span className="inline-flex min-w-0 items-center gap-1.5">
              <ShieldCheck className="size-3.5 shrink-0" />由 Lagrange 提供签名服务
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 shrink-0 gap-0.5 px-1 text-xs text-accent-soft-foreground"
              onPress={() => open.mutate({ url: signerGuide })}
            >
              申请指南
              <ArrowUpRight className="size-3.5" />
            </Button>
          </div>
        )}
      </div>
      {advanced && (
        <Select
          variant={variant}
          selectedKey={config.appInfo}
          onSelectionChange={(key) => key !== null && config.setAppInfo(String(key))}
          isDisabled={disabled}
          isInvalid={!!errors.appInfo}
        >
          <Label>协议版本</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover className="app-no-drag">
            <ListBox>
              {settings.appInfoOptions.map((option) => (
                <ListBox.Item key={option.id} id={option.id} textValue={option.label}>
                  {option.label}
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
          <FieldError>{errors.appInfo}</FieldError>
        </Select>
      )}
      {!advanced && disclosure}
    </>
  );
}
