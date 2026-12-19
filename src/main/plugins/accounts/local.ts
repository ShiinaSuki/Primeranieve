import type { AppErrorKind } from '@acidify/cecilia-core/errors';
import { SessionFeed } from '@acidify/cecilia-core/model/account-sessions';
import type { QuickLoginCredentials } from '@acidify/cecilia-core/model/login';
import { productName } from '@acidify/cecilia-core/model/product';
import type { AccountSettings } from '@acidify/cecilia-core/model/settings';
import {
  type AccountsState,
  type AddAccountInput,
  type ProfileStore,
  profileIdOf,
} from '@acidify/cecilia-core/profiles';
import type { Logger } from '@fraqjs/kernel';
import { TRPCError } from '@trpc/server';
import { MessageChannelMain, type UtilityProcess, utilityProcess, type WebContents } from 'electron';

import type {
  AccountConfig,
  AccountMessage,
  AccountStatus,
  HostMessage,
  LocalFileUploadError,
  LocalFileUploadRequest,
} from '#account/control.ts';
import { writeForwardedLog } from '#main/logging.ts';
import type { NetworkService } from '#main/plugins/network/service.ts';
import type { SecretStore } from '#main/plugins/secrets/service.ts';
import { callPortMutation, PortFileUploadTransport } from './port-upload.ts';
import type { AccountAlertEvent, AccountRunner, FileUploadProgressCallback, FileUploadTransport } from './service.ts';

import { join } from 'node:path';

/** The channel a window's preload listens on for the port to its account. */
export const corePortChannel = 'cecilia:core-port';

/** Delays before restarting an account process that exited on its own; the last one repeats. */
const restartDelays = [1_000, 5_000, 30_000];
/** How long an account may take to go offline and close its database before it is killed. */
const stopTimeout = 5_000;
/** Maximum time to wait for a newly started account process to report ready during a switch. */
const readyTimeout = 15_000;

const trpcCodeByKind = {
  bad_request: 'BAD_REQUEST',
  not_found: 'NOT_FOUND',
  conflict: 'CONFLICT',
  precondition_failed: 'PRECONDITION_FAILED',
  bad_gateway: 'BAD_GATEWAY',
  internal: 'INTERNAL_SERVER_ERROR',
} satisfies Record<AppErrorKind | 'internal', TRPCError['code']>;

function toUploadTrpcError(error: LocalFileUploadError): TRPCError {
  return new TRPCError({ code: trpcCodeByKind[error.kind], message: error.message });
}

export interface LocalAccountOptions {
  entry: string;
  profilesDir: string;
  mock: boolean;
  mockQuiet?: boolean | undefined;
}

interface LocalSession {
  child?: UtilityProcess;
  ready?: Promise<void>;
  restarts: number;
  restartTimer?: NodeJS.Timeout;
  status: AccountStatus;
}

/** Each profile owns a process and restart policy. Only the foreground process gets a window port. */
export class LocalAccountBackend implements AccountRunner {
  readonly mode = 'local' as const;
  private readonly options: LocalAccountOptions;
  private readonly profiles: ProfileStore;
  private readonly secrets: SecretStore;
  private readonly network: NetworkService;
  private readonly logger: Logger;
  readonly sessions = new SessionFeed();
  private readonly running = new Map<string | null, LocalSession>();
  private get child() {
    return this.running.get(this.profiles.activeId)?.child;
  }
  private readonly windows = new Set<WebContents>();
  private readonly statusListeners = new Set<(status: AccountStatus) => void>();
  private readonly alertListeners = new Set<(event: AccountAlertEvent) => void>();
  private readonly accountsListeners = new Set<(state: AccountsState | null) => void>();
  private nextControlId = 1;
  private readonly pendingLocalUploads = new Map<
    number,
    {
      child: UtilityProcess;
      onProgress?: FileUploadProgressCallback | undefined;
      resolve: (result: { fileId: string }) => void;
      reject: (error: TRPCError) => void;
    }
  >();
  private status: AccountStatus = { login: 'logged-out', unread: 0 };
  private validAppInfos = new Set<string>();
  private stopping = false;
  private transitioning = false;

  constructor(
    options: LocalAccountOptions,
    profiles: ProfileStore,
    secrets: SecretStore,
    network: NetworkService,
    logger: Logger,
  ) {
    this.options = options;
    this.profiles = profiles;
    this.sessions.setEnabled(profiles.merged);
    this.secrets = secrets;
    this.network = network;
    this.logger = logger;
  }

  getStatus(): AccountStatus {
    return this.status;
  }

  onStatusChange(listener: (status: AccountStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  onAlert(listener: (event: AccountAlertEvent) => void): () => void {
    this.alertListeners.add(listener);
    return () => {
      this.alertListeners.delete(listener);
    };
  }

  getAccountsState(): AccountsState {
    return this.profiles.getState();
  }

  onAccountsChange(listener: (state: AccountsState | null) => void): () => void {
    this.accountsListeners.add(listener);
    return () => {
      this.accountsListeners.delete(listener);
    };
  }

  private setStatus(status: AccountStatus) {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private emitAlert(event: AccountAlertEvent) {
    for (const listener of this.alertListeners) listener(event);
  }

  private emitAccounts() {
    const snapshot = this.getAccountsState();
    for (const listener of this.accountsListeners) listener(snapshot);
  }

  start() {
    void this.startProfile(this.profiles.activeId).catch((error: unknown) => {
      this.logger.error('Failed to start account process', error);
    });
    this.startOtherProfiles();
  }

  private startOtherProfiles() {
    if (!this.profiles.merged || this.stopping) return;
    for (const { id } of this.profiles.getState().profiles) {
      if (id === this.profiles.activeId || this.running.has(id)) continue;
      void this.startProfile(id).catch((error: unknown) =>
        this.logger.error('Failed to start a background account', error),
      );
    }
  }

  async setMerged(merged: boolean): Promise<AccountsState> {
    return this.runTransition(async () => {
      await this.profiles.setMerged(merged);
      this.sessions.setEnabled(merged);
      if (merged) this.startOtherProfiles();
      else
        await Promise.all(
          [...this.running.keys()].filter((id) => id !== this.profiles.activeId).map((id) => this.stopProfile(id)),
        );
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async selectActive(initialSettings?: AccountSettings, requestQr = false) {
    const id = this.profiles.activeId;
    const existing = this.running.get(id);
    if (existing?.child) {
      this.setStatus(existing.status);
      for (const window of this.windows) this.connectTo(window);
      await existing.ready;
    } else {
      this.setStatus({ login: 'logged-out', unread: 0 });
      await this.startProfile(id, initialSettings, requestQr);
    }
  }

  /** Creates a new isolated profile for `input.uin`, switches to it, and seeds its initial settings. */
  async addAccount(input: AddAccountInput): Promise<AccountsState> {
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持添加账号' });
    }
    if (this.validAppInfos.size > 0 && !this.validAppInfos.has(input.appInfo)) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '所选的协议版本不存在' });
    }
    const id = profileIdOf(input.uin);
    if (this.profiles.has(id)) {
      throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
    }

    return this.runTransition(async () => {
      if (this.profiles.has(id)) {
        throw new TRPCError({ code: 'CONFLICT', message: '该 QQ 号已添加，请直接切换' });
      }
      const initialSettings = await this.profiles.resolveInitialSettings(input, (dir) =>
        this.secrets.forDir(join(dir, 'secrets')),
      );
      if (!this.profiles.merged || this.profiles.activeId === null) await this.stopProfile(this.profiles.activeId);
      await this.profiles.add(input.uin);
      await this.selectActive(initialSettings, input.requestQr);
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  /** Switches the active account process to another saved profile without touching the previous profile's data. */
  async switchAccount(id: string): Promise<AccountsState> {
    if (!this.profiles.has(id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }
    if (this.profiles.activeId === id) {
      return this.getAccountsState();
    }

    return this.runTransition(async () => {
      if (!this.profiles.has(id)) throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      if (this.profiles.activeId === id) return this.getAccountsState();

      if (this.profiles.merged) await this.startProfile(id);
      else await this.stopProfile(this.profiles.activeId);
      await this.profiles.activate(id);
      await this.selectActive();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  /** Permanently deletes a saved profile and all of its local messages, session, and caches. */
  async removeAccount(id: string): Promise<AccountsState> {
    if (this.options.mock) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: '模拟模式不支持删除账号' });
    }
    if (!this.profiles.has(id)) {
      throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
    }

    return this.runTransition(async () => {
      if (!this.profiles.has(id)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: '账号不存在' });
      }
      const wasActive = this.profiles.activeId === id;
      await this.stopProfile(id);

      await this.profiles.remove(id);

      if (wasActive) await this.selectActive();
      this.emitAccounts();
      return this.getAccountsState();
    });
  }

  private async runTransition<T>(task: () => Promise<T>): Promise<T> {
    if (this.stopping) {
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: '应用正在退出' });
    }
    if (this.transitioning) {
      throw new TRPCError({ code: 'CONFLICT', message: '正在切换账号，请稍候' });
    }
    this.transitioning = true;
    try {
      return await task();
    } finally {
      this.transitioning = false;
    }
  }

  private startProfile(profileId: string | null, initialSettings?: AccountSettings, requestQr = false): Promise<void> {
    if (this.stopping) return Promise.resolve();
    const slot: LocalSession = this.running.get(profileId) ?? {
      restarts: 0,
      status: { login: 'logged-out', unread: 0 },
    };
    if (slot.child) return slot.ready ?? Promise.resolve();
    this.running.set(profileId, slot);
    clearTimeout(slot.restartTimer);
    delete slot.restartTimer;
    const profileDir = profileId ? this.profiles.profileDirOf(profileId) : null;
    const child = utilityProcess.fork(this.options.entry, [], {
      serviceName: `${productName} Account`,
      stdio: 'inherit',
    });
    slot.child = child;

    let settleReady: ((error?: Error) => void) | undefined;
    const readyPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        settleReady = undefined;
        reject(new Error('Account process timed out before becoming ready'));
      }, readyTimeout);
      settleReady = (error?: Error) => {
        clearTimeout(timer);
        settleReady = undefined;
        if (error) reject(error);
        else resolve();
      };
    });

    slot.ready = readyPromise;
    child.on('message', (message: AccountMessage) =>
      this.handle(
        child,
        profileId,
        profileDir,
        message,
        () => {
          slot.restarts = 0;
          settleReady?.();
        },
        (err) => settleReady?.(err),
      ),
    );
    child.once('exit', (code) => {
      settleReady?.(new Error(`Account process exited with code ${code}`));
      this.rejectPendingLocalUploads(child);
      if (this.running.get(profileId) !== slot || this.stopping) return;
      delete slot.child;
      delete slot.ready;
      slot.status = { login: 'offline', unread: slot.status.unread };
      this.sessions.change(profileId, { kind: 'status', status: slot.status });
      if (profileId === this.profiles.activeId) this.setStatus(slot.status);
      const delay = restartDelays[Math.min(slot.restarts++, restartDelays.length - 1)] ?? 30_000;
      this.logger.warn(`Account process exited with code ${code}; restarting in ${delay / 1000}s`);
      slot.restartTimer = setTimeout(() => {
        if (this.running.get(profileId) !== slot) return;
        void this.startProfile(profileId).catch((error: unknown) => {
          this.logger.error('Failed to restart account process', error);
        });
      }, delay);
    });

    const config: AccountConfig = {
      profileId,
      profileDir,
      signBridgeUrl: this.network.signBridgeUrl,
      requestQr,
      mock: this.options.mock,
      mockQuiet: this.options.mockQuiet,
      ...(initialSettings ? { initialSettings } : {}),
    };
    child.postMessage({ type: 'init', config } satisfies HostMessage);
    if (this.profiles.activeId === profileId) for (const window of this.windows) this.connectTo(window);
    return readyPromise;
  }

  private async stopProfile(id: string | null) {
    const slot = this.running.get(id);
    if (!slot) return;
    this.running.delete(id);
    clearTimeout(slot.restartTimer);
    this.sessions.change(id, { kind: 'remove' });
    if (id === this.profiles.activeId) this.setStatus({ login: 'logged-out', unread: 0 });
    const child = slot.child;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.logger.warn('Account process did not stop in time; killing it');
        child.kill();
      }, stopTimeout);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.postMessage({ type: 'stop' } satisfies HostMessage);
    });
  }

  private handle(
    child: UtilityProcess,
    profileId: string | null,
    profileDir: string | null,
    message: AccountMessage,
    onReady: () => void,
    onFailed: (error: Error) => void,
  ) {
    const slot = this.running.get(profileId);
    switch (message.type) {
      case 'ready':
        this.validAppInfos = new Set(message.appInfoOptions.map((option) => option.id));
        this.logger.info(`Account process is ready (${profileId ?? 'unconfigured'})`);
        onReady();
        break;
      case 'failed':
        this.logger.error(`Account process failed: ${message.error}`);
        onFailed(new Error(message.error));
        break;
      case 'log':
        writeForwardedLog('account', message.log);
        break;
      case 'conversation':
        if (slot?.child === child) this.sessions.change(profileId, message.change);
        break;
      case 'status':
        if (slot?.child !== child) return;
        slot.status = message.status;
        this.sessions.change(profileId, { kind: 'status', status: slot.status });
        if (profileId === this.profiles.activeId) this.setStatus(message.status);
        if (
          profileId &&
          message.status.login === 'online' &&
          message.status.nickname &&
          message.status.uin !== undefined
        ) {
          if (this.profiles.updateNickname(profileId, message.status.uin, message.status.nickname)) {
            this.emitAccounts();
          }
        }
        break;
      case 'alert':
        if (slot?.child !== child || (this.child !== child && !this.profiles.merged)) return;
        this.emitAlert({ kind: 'show', profileId, alert: message.alert });
        break;
      case 'alert-dismiss':
        if (slot?.child !== child) return;
        this.emitAlert({ kind: 'dismiss', profileId, dismiss: message.dismiss });
        break;
      case 'request-alert':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'show-request', profileId, alert: message.alert });
        break;
      case 'request-alert-dismiss':
        if (this.child !== child) return;
        this.emitAlert({ kind: 'dismiss-request', profileId, dismiss: message.dismiss });
        break;
      case 'secret': {
        const reply = (result: { value?: string | undefined; error?: string }) =>
          child.postMessage({ type: 'secret-result', id: message.id, ...result } satisfies HostMessage);
        if (!profileDir) {
          if (message.op === 'get') reply({ value: undefined });
          else reply({ error: 'No active account profile' });
          break;
        }
        const store = this.secrets.forDir(join(profileDir, 'secrets'));
        const run =
          message.op === 'get'
            ? store.get(message.key)
            : message.op === 'set'
              ? store.set(message.key, message.value).then(() => undefined)
              : store.delete(message.key).then(() => undefined);
        run
          .then((value) => reply({ value }))
          .catch((error: unknown) => {
            this.logger.error(`Secret ${message.op} ${message.key} failed`, error);
            reply({ error: error instanceof Error ? error.message : String(error) });
          });
        break;
      }
      case 'upload-local-file-progress': {
        const pending = this.pendingLocalUploads.get(message.id);
        if (!pending || pending.child !== child) break;
        pending.onProgress?.(message.uploaded, message.total);
        break;
      }
      case 'upload-local-file-result': {
        const pending = this.pendingLocalUploads.get(message.id);
        if (!pending || pending.child !== child) break;
        this.pendingLocalUploads.delete(message.id);
        if (message.error) pending.reject(toUploadTrpcError(message.error));
        else if (message.fileId) pending.resolve({ fileId: message.fileId });
        else pending.reject(new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: '文件上传失败' }));
        break;
      }
      case 'stopped':
        break;
    }
  }

  private rejectPendingLocalUploads(child: UtilityProcess) {
    const error = new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: '账号连接已断开' });
    for (const [id, pending] of this.pendingLocalUploads) {
      if (pending.child !== child) continue;
      this.pendingLocalUploads.delete(id);
      pending.reject(error);
    }
  }

  supportsLocalFileUpload(): boolean {
    return this.child !== undefined;
  }

  uploadLocalFile(
    request: LocalFileUploadRequest,
    onProgress?: FileUploadProgressCallback,
  ): Promise<{ fileId: string }> {
    const child = this.child;
    if (!child) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    const id = this.nextControlId++;
    return new Promise<{ fileId: string }>((resolve, reject) => {
      this.pendingLocalUploads.set(id, { child, onProgress, resolve, reject });
      child.postMessage({ type: 'upload-local-file', id, request } satisfies HostMessage);
    });
  }

  openFileUploadTransport(): FileUploadTransport | undefined {
    if (!this.child) return undefined;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect' } satisfies HostMessage, [port1]);
    return new PortFileUploadTransport(port2);
  }

  fetchQuickLoginCredentials(signal?: AbortSignal): Promise<QuickLoginCredentials> {
    if (!this.child) {
      return Promise.reject(new TRPCError({ code: 'PRECONDITION_FAILED', message: '尚未登录' }));
    }
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect' } satisfies HostMessage, [port1]);
    return callPortMutation<QuickLoginCredentials>(port2, 'login.quickLoginCredentials', undefined, {
      signal,
      fallbackErrorMessage: '无法获取快捷登录凭据',
    });
  }

  /** Gives the window a port to the account, now and after every restart or switch, until the window is destroyed. */
  connect(window: WebContents) {
    if (!this.windows.has(window)) {
      this.windows.add(window);
      window.once('destroyed', () => this.windows.delete(window));
    }
    this.connectTo(window);
  }

  private connectTo(window: WebContents) {
    if (!this.child || window.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    this.child.postMessage({ type: 'connect' } satisfies HostMessage, [port1]);
    window.postMessage(corePortChannel, this.profiles.activeId, [port2]);
  }

  onSystemResume(sleepMs?: number) {
    if (this.stopping || this.transitioning) return;
    for (const [id, slot] of this.running) {
      if (slot.child)
        slot.child.postMessage({
          type: 'system-resume',
          ...(sleepMs !== undefined ? { sleepMs } : {}),
        } satisfies HostMessage);
      else if (slot.restartTimer) {
        slot.restarts = 0;
        void this.startProfile(id).catch((error: unknown) => this.logger.error('Account resume failed', error));
      }
    }
  }

  async dispose() {
    this.stopping = true;
    this.statusListeners.clear();
    this.alertListeners.clear();
    for (const listener of this.accountsListeners) listener(null);
    this.accountsListeners.clear();
    await Promise.all([...this.running.keys()].map((id) => this.stopProfile(id)));
    await this.profiles.flush();
  }
}
