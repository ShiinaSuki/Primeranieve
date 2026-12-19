import type { Logger } from '@fraqjs/kernel';

import { AppError } from '#core/errors.ts';
import { profileDatabase } from '#core/model/product.ts';
import { type AccountSettings, isHostedSigner, signTokenRefPattern } from '#core/model/settings.ts';
import type { Secrets } from '#core/secrets/service.ts';

import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const indexFileName = 'index.json';

/** One saved real account profile stored under `data/profiles/<id>/`. */
export interface AccountProfile {
  /** Directory name under `data/profiles/`, e.g. `uin-123456789`. */
  id: string;
  /** QQ number bound to this profile. */
  uin: number;
  /** Last known nickname, updated whenever this account comes online. */
  nickname: string;
  /** Epoch ms when this profile was last activated. */
  lastUsedAt: number;
}

/** Snapshot of saved real accounts and which one is active. */
export interface AccountsState {
  /** Absent when connected to an older daemon. The setting belongs to that daemon's registry. */
  mergeConversations?: boolean;
  /** Active profile id (`uin-<qq>`, `'mock'` in mock mode, or `null` when no real account exists yet). */
  activeId: string | null;
  /** Saved accounts ordered by most recently used first. */
  profiles: AccountProfile[];
}

export interface ProfileRegistry {
  mergeConversations?: boolean;
  activeId: string | null;
  profiles: AccountProfile[];
}

export interface AddAccountInput {
  requestQr?: boolean | undefined;
  uin: number;
  signUrl: string;
  signToken?: string | undefined;
  /** Optional profile id whose saved sign token may be reused when `signToken` is omitted and `signUrl` matches. */
  copySignTokenFrom?: string | undefined;
  appInfo: string;
}

export function isValidUin(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 10_000 && value <= 99_999_999_999;
}

export function profileIdOf(uin: number): string {
  return `uin-${uin}`;
}

function sortProfiles(profiles: readonly AccountProfile[]): AccountProfile[] {
  return [...profiles].sort((a, b) => b.lastUsedAt - a.lastUsedAt || a.uin - b.uin);
}

/**
 * Reads `cecilia_settings` directly from a profile's SQLite database, used for copying an existing account's sign
 * token on request without exposing it.
 */
type StoredProfile = Partial<AccountSettings> & { signTokenRef?: string };
export function readProfileSettings(profileDir: string, logger?: Logger): StoredProfile | null {
  const dbPath = join(profileDir, profileDatabase);
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath);
    const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'cecilia_settings'").get();
    if (!table) return null;
    const rows = db.prepare('SELECT key, value FROM cecilia_settings').all() as Array<{
      key: unknown;
      value: unknown;
    }>;
    const parsed: Record<string, unknown> = {};
    for (const row of rows) {
      if (typeof row.key !== 'string' || typeof row.value !== 'string') continue;
      try {
        parsed[row.key] = JSON.parse(row.value);
      } catch {
        // Ignore malformed setting rows.
      }
    }
    const result: StoredProfile = {};
    if (typeof parsed.signTokenRef === 'string' && signTokenRefPattern.test(parsed.signTokenRef))
      result.signTokenRef = parsed.signTokenRef;
    if (isValidUin(parsed.uin)) result.uin = parsed.uin;
    if (typeof parsed.signUrl === 'string') result.signUrl = parsed.signUrl;
    if (typeof parsed.signToken === 'string') result.signToken = parsed.signToken;
    if (typeof parsed.appInfo === 'string') result.appInfo = parsed.appInfo;
    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ERR_SQLITE_ERROR') {
      logger?.warn(`Cannot read settings from ${dbPath}`, error);
    }
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

function parseRegistry(raw: unknown): ProfileRegistry {
  if (!raw || typeof raw !== 'object') return { activeId: null, profiles: [] };
  const record = raw as Record<string, unknown>;
  const seen = new Set<string>();
  const profiles: AccountProfile[] = [];
  if (Array.isArray(record.profiles)) {
    for (const item of record.profiles) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      if (!isValidUin(entry.uin)) continue;
      const id = profileIdOf(entry.uin);
      if (seen.has(id)) continue;
      seen.add(id);
      profiles.push({
        id,
        uin: entry.uin,
        nickname: typeof entry.nickname === 'string' ? entry.nickname : '',
        lastUsedAt: typeof entry.lastUsedAt === 'number' && Number.isFinite(entry.lastUsedAt) ? entry.lastUsedAt : 0,
      });
    }
  }
  const sorted = sortProfiles(profiles);
  const rawActive = typeof record.activeId === 'string' ? record.activeId : null;
  const activeId = rawActive && seen.has(rawActive) ? rawActive : (sorted[0]?.id ?? null);
  return { activeId, profiles: sorted, mergeConversations: record.mergeConversations === true };
}

/** Persists the profile registry atomically under `profilesDir/index.json`. */
export async function saveRegistry(
  profilesDir: string,
  registry: ProfileRegistry,
  filename = indexFileName,
): Promise<void> {
  await mkdir(profilesDir, { recursive: true });
  const finalPath = join(profilesDir, filename);
  const tmpPath = join(profilesDir, `.${filename}.${randomBytes(6).toString('hex')}.tmp`);
  const payload: ProfileRegistry = {
    activeId: registry.activeId,
    mergeConversations: registry.mergeConversations === true,
    profiles: sortProfiles(registry.profiles),
  };
  await writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tmpPath, finalPath);
}

/** Loads `profiles/index.json`, returning an empty registry when it does not exist yet. */
export async function loadRegistry(profilesDir: string, logger: Logger): Promise<ProfileRegistry> {
  const indexPath = join(profilesDir, indexFileName);
  try {
    const raw = await readFile(indexPath, 'utf8');
    return parseRegistry(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn('Failed to read profile index; starting fresh', error);
    }
    return { activeId: null, profiles: [] };
  }
}

/**
 * Pure-Node persistent registry of per-account profiles under `profilesDir`. Shared by the local Electron host and
 * standalone daemon hosts so profile lifecycle and disk layout stay identical.
 */
export class ProfileStore {
  private readonly profilesDir: string;
  private readonly mock: boolean;
  private readonly logger: Logger;
  private registry: ProfileRegistry;
  private writeQueue: Promise<void> = Promise.resolve();

  private constructor(profilesDir: string, mock: boolean, registry: ProfileRegistry, logger: Logger) {
    this.profilesDir = profilesDir;
    this.mock = mock;
    this.registry = registry;
    this.logger = logger;
  }

  static async load(profilesDir: string, mock: boolean, logger: Logger): Promise<ProfileStore> {
    if (!mock) return new ProfileStore(profilesDir, false, await loadRegistry(profilesDir, logger), logger);
    // Never read or write a real registry in the demo, even when sharing an application directory.
    const registry: ProfileRegistry = {
      activeId: 'mock',
      mergeConversations: true,
      profiles: [
        { id: 'mock', uin: 10000, nickname: 'Primeranieve', lastUsedAt: 1 },
        { id: 'mock-work', uin: 90002, nickname: '工作号', lastUsedAt: 0 },
      ],
    };
    try {
      const saved = JSON.parse(await readFile(join(profilesDir, 'mock-index.json'), 'utf8'));
      if (saved.activeId === 'mock-work') registry.activeId = 'mock-work';
      if (typeof saved.mergeConversations === 'boolean') registry.mergeConversations = saved.mergeConversations;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn('Could not read mock preferences', error);
    }
    return new ProfileStore(profilesDir, true, registry, logger);
  }

  get activeId(): string | null {
    return this.registry.activeId;
  }

  getState(): AccountsState {
    return {
      activeId: this.registry.activeId,
      mergeConversations: this.merged,
      profiles: this.registry.profiles.map((profile) => ({ ...profile })),
    };
  }

  get merged(): boolean {
    return this.registry.mergeConversations === true;
  }

  async setMerged(merged: boolean) {
    if (this.merged === merged) return;
    const previous = this.merged;
    this.registry.mergeConversations = merged;
    try {
      await this.persist();
    } catch (error) {
      this.registry.mergeConversations = previous;
      throw error;
    }
  }

  has(id: string): boolean {
    return this.registry.profiles.some((profile) => profile.id === id);
  }

  find(id: string): AccountProfile | undefined {
    return this.registry.profiles.find((profile) => profile.id === id);
  }

  profileDirOf(id: string): string {
    return join(this.profilesDir, id);
  }

  resolveActiveTarget(): { profileId: string | null; profileDir: string | null } {
    if (!this.registry.activeId) {
      return { profileId: null, profileDir: null };
    }
    return { profileId: this.registry.activeId, profileDir: join(this.profilesDir, this.registry.activeId) };
  }

  /** Builds seed settings for a newly added account, optionally reusing a matching profile's saved sign token. */
  async resolveInitialSettings(
    input: AddAccountInput,
    secretsFor: (dir: string) => Pick<Secrets, 'get'>,
  ): Promise<AccountSettings> {
    let signToken = input.signToken ?? '';
    if (!signToken && input.copySignTokenFrom) {
      const copySource = this.find(input.copySignTokenFrom);
      if (copySource) {
        const sourceSettings = readProfileSettings(this.profileDirOf(copySource.id), this.logger);
        if (sourceSettings && sourceSettings.signUrl === input.signUrl) {
          const ref = sourceSettings.signTokenRef;
          signToken = ref
            ? ((await secretsFor(this.profileDirOf(copySource.id)).get(ref)) ?? '')
            : (sourceSettings.signToken ?? '');
        }
      }
    }
    if (isHostedSigner(input.signUrl) && !signToken)
      throw new AppError('bad_request', '请填写已绑定此 QQ 号的授权 Token');
    return {
      uin: input.uin,
      signUrl: input.signUrl,
      signToken,
      appInfo: input.appInfo,
    };
  }

  async add(uin: number): Promise<AccountProfile> {
    const id = profileIdOf(uin);
    const entry: AccountProfile = { id, uin, nickname: '', lastUsedAt: Date.now() };
    this.registry = {
      ...this.registry,
      activeId: id,
      profiles: [entry, ...this.registry.profiles],
    };
    await this.persist();
    return entry;
  }

  async activate(id: string): Promise<void> {
    const updated = sortProfiles(
      this.registry.profiles.map((profile) => (profile.id === id ? { ...profile, lastUsedAt: Date.now() } : profile)),
    );
    this.registry = { ...this.registry, activeId: id, profiles: updated };
    await this.persist();
  }

  async remove(id: string): Promise<{ wasActive: boolean }> {
    const wasActive = this.registry.activeId === id;
    const remaining = this.registry.profiles.filter((profile) => profile.id !== id);
    const nextActiveId = wasActive ? (remaining[0]?.id ?? null) : this.registry.activeId;
    this.registry = { ...this.registry, activeId: nextActiveId, profiles: remaining };
    await this.persist();
    await rm(this.profileDirOf(id), { recursive: true, force: true });
    return { wasActive };
  }

  /** Updates a profile's cached nickname when it changes, scheduling a background save. */
  updateNickname(profileId: string, uin: number, nickname: string): boolean {
    if (this.mock) return false;
    const existing = this.registry.profiles.find((profile) => profile.id === profileId && profile.uin === uin);
    if (!existing || existing.nickname === nickname) return false;
    this.registry = {
      ...this.registry,
      profiles: this.registry.profiles.map((profile) =>
        profile.id === profileId ? { ...profile, nickname } : profile,
      ),
    };
    void this.persist().catch((error: unknown) => {
      this.logger.warn('Failed to persist updated profile nickname', error);
    });
    return true;
  }

  flush(): Promise<void> {
    return this.writeQueue.catch(() => undefined);
  }

  private persist(): Promise<void> {
    const snapshot: ProfileRegistry = {
      mergeConversations: this.merged,
      activeId: this.registry.activeId,
      profiles: this.registry.profiles.map((profile) => ({ ...profile })),
    };
    this.writeQueue = this.writeQueue
      .catch(() => undefined)
      .then(() => saveRegistry(this.profilesDir, snapshot, this.mock ? 'mock-index.json' : indexFileName));
    return this.writeQueue;
  }
}
