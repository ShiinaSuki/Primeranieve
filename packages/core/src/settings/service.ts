import { serviceToken } from '@fraqjs/kernel';
import type { KyselyService } from '@fraqjs/plugin-kysely';

import { defaultAppInfo } from '#core/acidify/app-info.ts';
import type { NotificationReadCursor } from '#core/model/notification.ts';
import { type AccountSettings, signTokenRefPattern } from '#core/model/settings.ts';
import type { SyncCursor } from '#core/model/sync.ts';
import type { Secrets } from '#core/secrets/service.ts';
// Declares the table on FraqDatabase; without it, programs that reach this file only through types lose it.
import type {} from './schema.ts';

import { randomBytes } from 'node:crypto';

const defaults: AccountSettings = { uin: null, signUrl: '', signToken: '', appInfo: defaultAppInfo };

/**
 * The account settings, one row per field. Read only after plugin-kysely has migrated, that is from `start` on or
 * later; `apply` is too early.
 */
export class SettingsStore {
  static readonly token = serviceToken<SettingsStore>('cecilia/SettingsStore');
  private readonly kysely: KyselyService;
  private readonly secrets: Secrets;
  private readonly initialSettings: AccountSettings | undefined;
  private readonly fallbackUin: number | null;

  constructor(
    kysely: KyselyService,
    secrets: Secrets,
    initialSettings?: AccountSettings,
    fallbackUin: number | null = null,
  ) {
    this.kysely = kysely;
    this.secrets = secrets;
    this.initialSettings = initialSettings;
    this.fallbackUin = fallbackUin;
  }

  /** Writes seed settings once when a freshly added profile database has not been configured yet. */
  async seed() {
    const rows = await this.kysely.db.selectFrom('cecilia_settings').select(['key', 'value']).execute();
    if (rows.length === 0 && this.initialSettings) await this.save(this.initialSettings);
    // Primeranieve 0.3, 2026-12-19: move previously inline Sign API tokens to the host secret store.
    const legacy = rows.find((row) => row.key === 'signToken');
    if (legacy && legacy.value !== '""' && !rows.some((row) => row.key === 'signTokenRef')) {
      await this.save(await this.load());
    }
  }

  async load(): Promise<AccountSettings> {
    const rows = await this.kysely.db.selectFrom('cecilia_settings').selectAll().execute();
    const stored: Record<string, unknown> = Object.fromEntries(rows.map((row) => [row.key, JSON.parse(row.value)]));
    // A missing or mistyped value falls back to its default rather than break login.
    const text = (key: 'signUrl' | 'signToken' | 'appInfo') =>
      typeof stored[key] === 'string' ? stored[key] : defaults[key];
    return {
      uin: typeof stored.uin === 'number' ? stored.uin : (this.fallbackUin ?? defaults.uin),
      signUrl: text('signUrl'),
      signToken:
        typeof stored.signTokenRef === 'string' && signTokenRefPattern.test(stored.signTokenRef)
          ? ((await this.secrets.get(stored.signTokenRef)) ?? '')
          : text('signToken'),
      appInfo: text('appInfo'),
    };
  }

  async save(settings: AccountSettings) {
    const db = this.kysely.db;
    const previous = await db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'signTokenRef')
      .executeTakeFirst();
    const oldRef = previous ? JSON.parse(previous.value) : undefined;
    // Commit the reference only after the new secret is durable. A failed write keeps the old settings usable.
    const nextRef = settings.signToken ? `sign-token-${randomBytes(16).toString('hex')}` : '';
    if (nextRef) await this.secrets.set(nextRef, settings.signToken);
    try {
      await db.transaction().execute(async (trx) => {
        const values = { ...settings, signToken: '', signTokenRef: nextRef };
        for (const [key, value] of Object.entries(values)) {
          await trx
            .insertInto('cecilia_settings')
            .values({ key, value: JSON.stringify(value) })
            .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: JSON.stringify(value) }))
            .execute();
        }
      });
    } catch (error) {
      if (nextRef) await this.secrets.delete(nextRef).catch(() => undefined);
      throw error;
    }
    if (typeof oldRef === 'string' && signTokenRefPattern.test(oldRef))
      await this.secrets.delete(oldRef).catch(() => undefined);
  }

  /** Whether saved credentials should log in automatically on startup; defaults to true until the user logs out. */
  async isAutoLogin(): Promise<boolean> {
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'autoLogin')
      .executeTakeFirst();
    if (!row) return true;
    try {
      return JSON.parse(row.value) !== false;
    } catch {
      return true;
    }
  }

  async setAutoLogin(enabled: boolean): Promise<void> {
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'autoLogin', value: JSON.stringify(enabled) })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: JSON.stringify(enabled) }))
      .execute();
  }

  async loadSyncCursor(): Promise<SyncCursor | undefined> {
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'syncCursor')
      .executeTakeFirst();
    if (!row) return undefined;
    try {
      const parsed = JSON.parse(row.value) as Partial<SyncCursor> | null;
      if (!parsed || typeof parsed !== 'object') return undefined;
      return {
        c2cCookie: typeof parsed.c2cCookie === 'string' ? parsed.c2cCookie : null,
        lastC2cCookie: typeof parsed.lastC2cCookie === 'string' ? parsed.lastC2cCookie : null,
        c2cLastMsgTime: typeof parsed.c2cLastMsgTime === 'number' ? parsed.c2cLastMsgTime : 0,
        groupLastMsgTime: typeof parsed.groupLastMsgTime === 'number' ? parsed.groupLastMsgTime : 0,
      };
    } catch {
      return undefined;
    }
  }

  async saveSyncCursor(cursor: SyncCursor): Promise<void> {
    const serialized = JSON.stringify(cursor);
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'syncCursor', value: serialized })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
      .execute();
  }

  async loadNotificationReadCursor(): Promise<NotificationReadCursor> {
    const empty: NotificationReadCursor = { friendSeenTime: null, friendSeenKeys: [], groupSeenSeq: null };
    const row = await this.kysely.db
      .selectFrom('cecilia_settings')
      .select('value')
      .where('key', '=', 'notificationReadCursor')
      .executeTakeFirst();
    if (!row) return empty;
    try {
      const parsed = JSON.parse(row.value) as Partial<NotificationReadCursor> | null;
      if (!parsed || typeof parsed !== 'object') return empty;
      const friendSeenTime =
        typeof parsed.friendSeenTime === 'number' &&
        Number.isFinite(parsed.friendSeenTime) &&
        parsed.friendSeenTime >= 0
          ? parsed.friendSeenTime
          : null;
      const friendSeenKeys = Array.isArray(parsed.friendSeenKeys)
        ? parsed.friendSeenKeys
            .filter((item): item is string => typeof item === 'string' && item.length > 0)
            .slice(0, 100)
        : [];
      const groupSeenSeq =
        typeof parsed.groupSeenSeq === 'string' && /^\d+$/.test(parsed.groupSeenSeq) ? parsed.groupSeenSeq : null;
      return { friendSeenTime, friendSeenKeys, groupSeenSeq };
    } catch {
      return empty;
    }
  }

  async saveNotificationReadCursor(cursor: NotificationReadCursor): Promise<void> {
    const serialized = JSON.stringify(cursor);
    await this.kysely.db
      .insertInto('cecilia_settings')
      .values({ key: 'notificationReadCursor', value: serialized })
      .onConflict((conflict) => conflict.column('key').doUpdateSet({ value: serialized }))
      .execute();
  }
}
