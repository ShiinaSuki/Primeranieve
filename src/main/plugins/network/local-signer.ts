import { localSignerUrl } from '@acidify/cecilia-core/model/settings';
import { TRPCError } from '@trpc/server';
import { dialog } from 'electron';

import type { SecretStore } from '#main/plugins/secrets/service.ts';

import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { basename, dirname, extname, isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const storageKey = 'local-signer-v1';
interface ApprovedProgram {
  file: string;
  digest: string;
  port: number;
}
function unavailable(message: string) {
  return new TRPCError({ code: 'PRECONDITION_FAILED', message });
}

async function fingerprint(file: string) {
  if (
    !isAbsolute(file) ||
    !(await stat(file)).isFile() ||
    (process.platform === 'win32' && extname(file).toLowerCase() !== '.exe')
  )
    throw unavailable('请选择有效的本机签名程序');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (ready: boolean) => {
      socket.destroy();
      resolve(ready);
    };
    socket.setTimeout(350);
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
    socket.once('connect', () => finish(true));
  });
}

/** Runs only a manually approved, unchanged local Lagrange V2 provider. No command line comes from the renderer. */
export class LocalSigner {
  private readonly secrets: SecretStore;
  private approved?: ApprovedProgram;
  private child?: ChildProcess;
  private starting?: Promise<string>;
  private selecting = false;
  private disposed = false;

  constructor(secrets: SecretStore) {
    this.secrets = secrets;
  }

  async load() {
    const saved = await this.secrets.get(storageKey);
    if (!saved) return;
    const config = JSON.parse(saved) as ApprovedProgram;
    if (
      typeof config.file === 'string' &&
      isAbsolute(config.file) &&
      /^[a-f0-9]{64}$/.test(config.digest) &&
      Number.isInteger(config.port) &&
      config.port >= 1024 &&
      config.port <= 65535
    )
      this.approved = config;
  }

  state() {
    const config = this.approved;
    return config
      ? {
          name: basename(config.file),
          port: config.port,
          address: `${localSignerUrl}/${config.digest}`,
          running: !!this.child && !this.starting,
        }
      : null;
  }

  async select(port: number) {
    if (this.disposed || this.selecting || this.starting) throw unavailable('正在准备本机组件，请稍候');
    this.selecting = true;
    try {
      const result = await dialog.showOpenDialog({
        title: '选择可信的 Lagrange V2 兼容签名程序',
        properties: ['openFile'],
        ...(process.platform === 'win32' ? { filters: [{ name: '可执行程序', extensions: ['exe'] }] } : {}),
      });
      if (result.canceled || !result.filePaths[0]) return this.state();
      const file = await realpath(result.filePaths[0]);
      const digest = await fingerprint(file);
      const { response } = await dialog.showMessageBox({
        type: 'warning',
        title: '授权本机签名组件',
        message: '允许 Primeranieve 在需要签名时启动此程序？',
        detail: `${file}\n\n程序将以你的系统权限运行，处理签名请求。请确认文件来源可信，且仅监听 127.0.0.1:${port}。更换程序后需重新授权。`,
        buttons: ['取消', '允许并检查连接'],
        defaultId: 0,
        cancelId: 0,
      });
      if (response !== 1 || this.disposed) return this.state();
      const config = { file, digest, port };
      await this.stop();
      const previous = this.approved;
      this.approved = config;
      try {
        await this.ensure();
        await this.secrets.set(storageKey, JSON.stringify(config));
      } catch (error) {
        await this.stop();
        if (previous) this.approved = previous;
        else delete this.approved;
        throw error;
      }
      return this.state();
    } finally {
      this.selecting = false;
    }
  }

  async clear() {
    if (this.selecting || this.starting) throw unavailable('正在准备本机组件，请稍候');
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: '停止并解除本机签名组件授权？',
      detail: '使用此组件的账号将无法继续签名。程序文件会保留。',
      buttons: ['取消', '解除授权'],
      defaultId: 0,
      cancelId: 0,
    });
    if (response === 1) {
      await this.secrets.delete(storageKey);
      delete this.approved;
      await this.stop();
    }
    return this.state();
  }

  async check() {
    await this.ensure();
    return this.state();
  }

  async resolve(target: string) {
    const config = this.approved;
    if (!config || target !== `${this.state()?.address}/api/sign/sec-sign`)
      throw unavailable('请在高级登录选项中重新选择本机签名组件');
    const base = await this.ensure();
    return `${base}/api/sign/sec-sign`;
  }

  private async ensure(): Promise<string> {
    if (this.disposed || !this.approved) throw unavailable('请先选择本机签名组件');
    if (!this.starting) {
      this.starting = this.start(this.approved).finally(() => {
        delete this.starting;
      });
    }
    return this.starting;
  }

  private async start(config: ApprovedProgram) {
    const { port, file, digest } = config;
    const base = `http://127.0.0.1:${port}`;
    if (this.child && this.child.exitCode === null && !this.child.killed) return base;
    if ((await fingerprint(file).catch(() => null)) !== digest)
      throw unavailable('签名组件已移动或发生变化，请重新选择并授权');
    if (await listening(port)) throw unavailable('本机端口已被占用，请检查组件端口或使用自定义地址');
    if (this.disposed || config !== this.approved) throw unavailable('已取消启动');
    const env: NodeJS.ProcessEnv = { HOST: '127.0.0.1', PORT: String(port) };
    for (const key of [
      'PATH',
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'HOME',
      'USERPROFILE',
      'LOCALAPPDATA',
      'APPDATA',
      'LANG',
    ]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawn(file, [], { cwd: dirname(file), windowsHide: true, shell: false, stdio: 'ignore', env });
    this.child = child;
    const exited = () => {
      if (this.child === child) delete this.child;
    };
    child.once('error', exited);
    child.once('exit', exited);
    const deadline = Date.now() + 8500;
    while (!this.disposed && this.child === child && Date.now() < deadline) {
      await delay(125);
      if ((await listening(port)) && this.child === child && !this.disposed) return base;
    }
    if (this.child === child) await this.stop();
    throw unavailable(`签名组件未在 127.0.0.1:${port} 就绪，请检查端口和程序配置`);
  }

  private async stop() {
    const child = this.child;
    delete this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        resolve();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill();
    });
  }

  async dispose() {
    this.disposed = true;
    await this.stop();
  }
}
