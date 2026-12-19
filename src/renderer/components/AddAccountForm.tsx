import type { SettingsView } from '@acidify/cecilia-core/model/settings';
import { Button, FieldError, Input, Label, TextField } from '@heroui/react';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';

import SignOptions, { useSignOptions } from '@/components/SignOptions';
import { errorMessage, fieldErrors, queryClient, shell } from '@/lib/rpc';

interface Props {
  settings: SettingsView;
  /** Optional QQ number to prefill, e.g. when adding an account detected during a mismatched QR scan. */
  initialUin?: string | undefined;
  /** Active profile id used to prefill sign settings; when set and the URL stays unchanged, its token can be reused. */
  sourceProfileId?: string | null | undefined;
  /** Use `secondary` when the form sits inside a `bg-surface` card or modal dialog. */
  variant?: 'primary' | 'secondary';
  /** Use `secondary` inside modal dialogs to match other dialog footers; defaults to `ghost` in inline flows. */
  cancelVariant?: 'ghost' | 'secondary';
  autoFocus?: boolean;
  onAdded?: () => void;
  onCancel?: () => void;
}

/** Creates a new isolated account profile and switches to it without modifying any existing account's data. */
export default function AddAccountForm({
  settings,
  initialUin,
  sourceProfileId,
  variant = 'primary',
  cancelVariant = 'ghost',
  autoFocus = true,
  onAdded,
  onCancel,
}: Props) {
  const [uin, setUin] = useState(initialUin ?? '');
  const [invalidUin, setInvalidUin] = useState(false);
  const config = useSignOptions(settings);
  const { signUrl, signToken, appInfo } = config;
  const add = useMutation({
    ...shell.accounts.add.mutationOptions(),
    onSuccess: (next) => {
      queryClient.setQueryData(shell.accounts.state.queryKey(), next);
      onAdded?.();
    },
  });
  const errors = fieldErrors(add.error);
  const canReuseToken =
    Boolean(sourceProfileId) && settings.hasSignToken && signUrl.trim() !== '' && signUrl.trim() === settings.signUrl;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (add.isPending) return;
    if (!/^[1-9]\d{4,10}$/.test(uin)) {
      setInvalidUin(true);
      return;
    }
    if (!config.validate()) return;
    add.mutate({
      requestQr: !config.advanced,
      uin: uin === '' ? Number.NaN : Number(uin),
      signUrl,
      signToken,
      ...(canReuseToken && signToken.trim() === '' && sourceProfileId ? { copySignTokenFrom: sourceProfileId } : {}),
      appInfo,
    });
  };

  return (
    <form onSubmit={submit} className="flex w-full flex-col gap-4 [@media(max-height:580px)]:gap-2" noValidate>
      <TextField
        variant={variant}
        value={uin}
        onChange={(value) => {
          setInvalidUin(false);
          setUin(value.replace(/\D/g, ''));
        }}
        isInvalid={invalidUin || errors.uin !== undefined}
      >
        <Label>QQ 号</Label>
        <Input
          className="font-mono"
          inputMode="numeric"
          placeholder="输入 QQ 号"
          maxLength={11}
          autoFocus={autoFocus}
        />
        <FieldError>{invalidUin ? '请填写正确的 QQ 号' : errors.uin}</FieldError>
      </TextField>
      <SignOptions
        settings={settings}
        config={config}
        errors={errors}
        variant={variant}
        disabled={add.isPending}
        adding
      />
      {add.error && Object.keys(errors).length === 0 && (
        <p className="text-sm text-danger">{errorMessage(add.error)}</p>
      )}
      <div className="flex justify-end gap-2 pt-2">
        {onCancel && (
          <Button variant={cancelVariant} onPress={onCancel} isDisabled={add.isPending}>
            取消
          </Button>
        )}
        <Button type="submit" variant="primary" fullWidth={!onCancel} isPending={add.isPending}>
          {config.advanced ? '添加账号' : '获取登录二维码'}
        </Button>
      </div>
    </form>
  );
}
