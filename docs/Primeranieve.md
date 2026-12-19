# Primeranieve v0.3

Primeranieve 基于 Cecilia v0.22.0，桌面应用和独立服务端都使用自己的数据目录。首次启动需要重新添加账号。程序不会自动导入或清理 Cecilia 的登录凭据、插件和聊天记录。

## 启动

Windows x64 用户可从 [Primeranieve 发布页](https://github.com/ChunchunOwO/Primeranieve/releases) 获取已发布的版本。使用便携包时，完整解压后运行根目录的 `Primeranieve.exe`。安装版与便携版默认共用同一份 Primeranieve 用户数据。

从源码运行需要 Node.js 24.13 以上和 pnpm 12.26.0。在仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev:mock
```

`pnpm dev:mock` 使用模拟账号，更新检查也由本机模拟。真实账号用 `pnpm dev`。需要单独的开发环境时，先将 `PRIMERANIEVE_HOME` 指向一个新目录。

## 登录方式

选择「本机」时，账号服务随桌面端运行，不需要另行部署 Primeranieve 服务端。

- **快捷登录**。按 [Lagrange V2 Sign API 使用指南](https://github.com/LagrangeDev/SignApiGuide) 申请授权并绑定要登录的 QQ 号。在客户端填写该号码和 Token，点「获取登录二维码」，用手机 QQ 扫码确认。签名请求发送给 Lagrange 的托管服务 `https://sign.lagrangecore.org`。登录凭据有效且没有主动退出时，下次启动会自动登录。
- **高级登录选项 → 自定义地址**。按原有方式填写兼容服务的地址、Token 和协议版本。更换服务地址后需重新填写对应 Token。不要把 Token 发到聊天或问题反馈中。
- **高级登录选项 → 本机组件**。本机模式下可选择自己信任的兼容签名程序。程序需能独立启动并仅监听 `127.0.0.1`，支持 Lagrange V2 HTTP 接口。填写程序使用的端口，选择文件并在系统对话框确认。客户端会传入 `HOST` 和 `PORT` 环境变量，检查端口是否就绪，后续按需启动，退出时停止。程序被替换后需重新授权。安装包未附带第三方签名程序。
- 本机组件和托管授权任选其一，也可继续使用已配置的自定义服务。仅安装客户端不能免除签名服务本身的授权要求。

## 多账号

从顶部账号菜单进入「账号管理」，或打开「设置 → 账号」，添加并登录其他 QQ 号。打开「合并显示多账号会话」后，已登录账号同时接收消息。即使联系人、群号相同，列表也会分别标出账号昵称和 QQ 号。点会话自动切换，发送前可以在聊天标题下核对 QQ 号。

点击头像或左上角雪花可以快速切换。关闭合并后，仅当前账号保持运行。合并设置与上次选中的账号会保存。远程模式下账号服务与合并设置由该服务的客户端共享，需要同步升级服务端。全局搜索与收件箱仍以当前账号为范围。

## 聊天与收件箱

单账号时点左上角雪花回首页，多账号时从雪花菜单选「返回首页」。首页可以搜索消息、联系人和群聊，也能快速查看图片、文件、链接和待处理消息。左边的会话列表可以按未读、群聊和草稿筛选。

| 操作               | Windows / Linux | macOS |
| ------------------ | --------------- | ----- |
| 全局搜索           | Ctrl+F          | ⌘F    |
| 查找当前聊天记录   | Ctrl+Shift+F    | ⌘⇧F   |
| 聚焦侧栏搜索       | Ctrl+L          | ⌘L    |
| 收起或展开会话列表 | Ctrl+B          | ⌘B    |
| 打开收件箱         | Ctrl+4          | ⌘4    |
| 打开命令面板       | Ctrl+K          | ⌘K    |

- 全局搜索支持拼音、昵称、备注和 QQ 号。消息可按媒体类型、发送人和日期筛选，日期范围包含起止两天。按方向键选择结果，按回车定位，点聊天标题旁的返回按钮继续搜索。消息结果仅覆盖当前账号已同步的记录。
- 群聊中直接提到你、回复你的消息，特别关心的联系人发来的消息，以及命中关注关键词的新消息都会进入收件箱。可以设置最多 20 个关键词。符合多个条件的消息只计一次。打开聊天不会自动完成待办。
- 右键消息可加入收件箱或设置稍后提醒。提醒到期时会回到「待处理」。若客户端已退出或切换了账号，下次打开对应账号时会补处理。系统通知由通知设置控制。
- 草稿保存在本机的 IndexedDB，按服务端和账号隔离。切换会话或重启后可恢复文字、引用、提及、表情和已加载的图片。删除账号会清理本机对应草稿。
- 远程模式下，请将服务端和客户端一并升级以使用收件箱与高级筛选。

## 默认存储位置

| 系统    | 桌面客户端                                   | 独立服务端                                          |
| ------- | -------------------------------------------- | --------------------------------------------------- |
| Windows | `%APPDATA%\Primeranieve`                     | `%APPDATA%\Primeranieve Server`                     |
| macOS   | `~/Library/Application Support/Primeranieve` | `~/Library/Application Support/Primeranieve Server` |
| Linux   | `$XDG_CONFIG_HOME/Primeranieve`              | `$XDG_DATA_HOME/primeranieve-server`                |

Linux 未设置 XDG 变量时，配置根目录为 `~/.config`，数据根目录为 `~/.local/share`。

桌面端的 `data/profiles/uin-<QQ号>/primeranieve.db` 保存各账号的本地数据库，两个模拟账号单独使用 `data/profiles/mock/` 和 `data/profiles/mock-work/`。日志写入 `logs/primeranieve.log`。设置 `PRIMERANIEVE_HOME` 后，Chromium 缓存与会话保存在该目录的 `electron/` 子目录。手动下载仍使用系统下载位置。

## 远程模式

```sh
pnpm build:server
pnpm server --help
pnpm server --host 127.0.0.1 --port 4422
```

服务端接受 `PRIMERANIEVE_DATA_DIR`、`PRIMERANIEVE_LOGS_DIR`、`PRIMERANIEVE_SERVER_HOST`、`PRIMERANIEVE_SERVER_PORT` 和 `PRIMERANIEVE_SERVER_TOKEN`。自定义主密钥与 TLS 证书分别使用 `PRIMERANIEVE_MASTER_KEY`、`PRIMERANIEVE_TLS_CERT` 和 `PRIMERANIEVE_TLS_KEY`。远程客户端可在登录页配置，也可使用 `PRIMERANIEVE_REMOTE_URL` 和 `PRIMERANIEVE_REMOTE_TOKEN`。运行两个服务端时请分配不同端口和存储卷。

Primeranieve 不读取原版的 `CECILIA_*` 环境变量。插件 SDK 的导入路径、插件 API 和 HTTP/2 协议头保持兼容。

## 打包与更新

- 执行 `pnpm icons` 从 `logo.svg` 生成应用图标、菜单栏模板和托盘状态图。原始图案为透明背景的单色雪花。
- 执行 `pnpm package` 生成本地未安装版本。自动更新需要使用 Velopack 打包的发行版本。
- 桌面标识为 `io.github.chunchunowo.primeranieve`，Velopack 包名为 `Primeranieve`。更新器读取 [Primeranieve Releases](https://github.com/ChunchunOwO/Primeranieve/releases) 的平台清单，跳过其他应用的包。
- 手动运行 GitHub Actions 的应用构建流程只生成构建产物。将版本变更推送到 `main` 会触发正式发布。Windows 和 Linux 可独立于 Apple 签名运行，配置 Apple 签名和公证凭据后会同时构建 macOS 版。
