import { definePlugin } from '#main/context.ts';
import { ShellPrefsStore } from '#main/plugins/prefs/service.ts';
import { SecretStore } from '#main/plugins/secrets/service.ts';
import { NetworkService } from './service.ts';

export const NetworkPlugin = definePlugin({
  name: 'network',
  inject: { prefs: ShellPrefsStore, secrets: SecretStore },
  provides: [NetworkService],
  async apply(ctx) {
    ctx.provide(NetworkService, await NetworkService.create(ctx.prefs, ctx.secrets, ctx.logger));
  },
  start(ctx) {
    ctx.resolve(NetworkService).start();
  },
});
