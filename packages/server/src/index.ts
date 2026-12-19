#!/usr/bin/env node

import { formatAccountError } from '@acidify/cecilia-core/acidify/sourcemap';
import { productName, productSlug } from '@acidify/cecilia-core/model/product';
import { h2ProtocolVersion } from '@acidify/cecilia-rpc/h2-protocol';
import { Command, InvalidArgumentError } from 'commander';

import manifest from '../../../package.json' with { type: 'json' };
import { CeciliaDaemon } from './daemon.ts';

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

interface CliOptions {
  host: string;
  port: number;
  dataDir: string;
  logsDir?: string | undefined;
  token?: string | undefined;
  masterKey?: string | undefined;
  tlsCert?: string | undefined;
  tlsKey?: string | undefined;
  allowNoToken?: boolean | undefined;
  printReady?: boolean | undefined;
}

function defaultDataDir(env: NodeJS.ProcessEnv): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', `${productName} Server`);
  }
  if (process.platform === 'win32') {
    return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), `${productName} Server`);
  }
  const xdg = env.XDG_DATA_HOME?.trim();
  return join(xdg || join(homedir(), '.local', 'share'), `${productSlug}-server`);
}

function parsePort(raw: string): number {
  if (!/^\d+$/.test(raw.trim())) {
    throw new InvalidArgumentError(`Invalid port: ${raw}`);
  }
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new InvalidArgumentError(`Port must be between 0 and 65535: ${raw}`);
  }
  return parsed;
}

function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === 'localhost' || normalized === '::1';
}

async function run(options: CliOptions) {
  const host = options.host.trim();
  const port = options.port;
  const dataDir = resolve(options.dataDir);
  const logsDir = options.logsDir?.trim() ? resolve(options.logsDir.trim()) : undefined;
  const authToken = options.token?.trim() || undefined;
  const masterKey = options.masterKey?.trim() || undefined;

  if (!isLoopbackHost(host) && !authToken && !options.allowNoToken) {
    process.stderr.write(
      `Refusing to bind non-loopback host "${host}" without --token (or PRIMERANIEVE_SERVER_TOKEN).\n` +
        'Pass --allow-no-token only if exposed exclusively inside a trusted private network.\n',
    );
    process.exit(1);
  }

  const certPath = options.tlsCert?.trim();
  const keyPath = options.tlsKey?.trim();
  if ((certPath && !keyPath) || (!certPath && keyPath)) {
    process.stderr.write('Both --tls-cert and --tls-key must be provided to enable TLS.\n');
    process.exit(1);
  }
  const tls = certPath && keyPath ? { cert: readFileSync(certPath), key: readFileSync(keyPath) } : undefined;

  const daemon = new CeciliaDaemon({
    host,
    port,
    dataDir,
    logsDir,
    authToken,
    masterKey,
    tls,
    appVersion: manifest.version,
    mock: false,
  });

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    daemon
      .stop()
      .catch((error: unknown) => {
        process.stderr.write(`Shutdown failed: ${formatAccountError(error)}\n`);
      })
      .finally(() => process.exit(0));
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const bound = await daemon.start();
  if (options.printReady) {
    process.stdout.write(`PRIMERANIEVE_SERVER_READY ${JSON.stringify(bound)}\n`);
  }
}

const env = process.env;
const program = new Command();

program
  .name(`${productSlug}-server`)
  .description(`Standalone headless HTTP/2 daemon for ${productName}`)
  .version(`${manifest.version} (protocol v${h2ProtocolVersion})`, '-V, --version')
  .option('-H, --host <host>', 'Address to listen on', env.PRIMERANIEVE_SERVER_HOST?.trim() || '127.0.0.1')
  .option(
    '-p, --port <port>',
    'Port to listen on (0 for ephemeral)',
    parsePort,
    parsePort(env.PRIMERANIEVE_SERVER_PORT?.trim() || '4422'),
  )
  .option(
    '-d, --data-dir <dir>',
    'Directory for profiles, database, and server secrets',
    env.PRIMERANIEVE_DATA_DIR?.trim() || defaultDataDir(env),
  )
  .option(
    '--logs-dir <dir>',
    'Directory for server.log (defaults to <data-dir>/logs)',
    env.PRIMERANIEVE_LOGS_DIR?.trim() || undefined,
  )
  .option(
    '-t, --token <token>',
    'Bearer token required by remote clients',
    env.PRIMERANIEVE_SERVER_TOKEN?.trim() || undefined,
  )
  .option(
    '--master-key <key>',
    'Master secret for AES-256-GCM FileSecrets encryption',
    env.PRIMERANIEVE_MASTER_KEY?.trim() || undefined,
  )
  .option(
    '--tls-cert <file>',
    'PEM TLS certificate file (enables HTTPS/H2 instead of h2c)',
    env.PRIMERANIEVE_TLS_CERT?.trim() || undefined,
  )
  .option('--tls-key <file>', 'PEM TLS private key file', env.PRIMERANIEVE_TLS_KEY?.trim() || undefined)
  .option('--allow-no-token', 'Allow binding a non-loopback address without bearer token auth', false)
  .option(
    '--print-ready',
    'Print a machine-readable PRIMERANIEVE_SERVER_READY JSON line on stdout',
    env.PRIMERANIEVE_SERVER_PRINT_READY === '1',
  )
  .action(async (options: CliOptions) => {
    try {
      await run(options);
    } catch (error) {
      process.stderr.write(`${productName} daemon failed to start: ${formatAccountError(error)}\n`);
      process.exit(1);
    }
  });

await program.parseAsync(process.argv);
