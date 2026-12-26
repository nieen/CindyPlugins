# AGENTS.md

## 本仓库是什么

Cindy 插件源码合集，每个一级目录是一个插件。当前只有 `atomcode-harness/`。插件通过 Cindy 插件体系加载，打包产物是一个 `.cindy` 文件（zip，内容为插件目录内的文件，根层直接是 `ghost.json`）。

## 目录职责

| 路径 | 角色 |
| --- | --- |
| `atomcode-harness/ghost.json` | 插件清单：id、版本、入口、发布说明、提示文案指向 |
| `atomcode-harness/main.js` | chip 入口，跑在插件宿主里：把 worker 返回的引擎状态转成 `/harnesses` 注册项 |
| `atomcode-harness/node/worker.cjs` | JSON-RPC stdio worker：`harness/status`、`usage`，调用 CLI 并规范化为 Cindy 结构 |
| `atomcode-harness/node/atomcode-acp.cjs` | 引擎入口：代理 Cindy 与 `atomcode acp` 之间的 ACP 消息，做模式名/错误/空闲退出转换 |
| `atomcode-harness/node/atomcode-cli.cjs` | 定位并启动本机 `atomcode`（支持 `ATOMCODE_PATH` / `ATOMCODE_CLI` 覆盖） |
| `atomcode-harness/scripts/self-test.cjs` | 端到端自测（真实调用 AtomCode，消耗少量额度） |
| `atomcode-harness/intro/*.md`、`locales/*.json` | 中英文说明与界面文案 |

## 改动前必须知道

- **模式名映射是双向的**：Cindy 侧 `default / acceptEdits / auto / plan`，AtomCode 侧 `build / accept_edits / bypass / plan`。改动任一侧时同步 `MODE_TO_HOST`、`MODE_TO_AGENT` 和 `locales/` 里展示的模式说明。
- **`atomcode-acp.cjs` 是纯转发层**：保持消息透传，只做模式翻译、错误改写和空闲退出。未知字段、未知方法一律原样转发，避免破坏上游协议。
- **空闲退出有状态**：`session/prompt` 响应后 `idleEligible` 才为真；有挂起的请求（`pendingMethods` / `pendingServerRequests`）就不计时。动这块逻辑后必须跑自测的空闲/重启校验。
- **错误改写只认 `-32603` + `session/prompt`/`session/new`**，输出带 `_meta.cindy.kind = 'action-required'` 的 `userMessage`；文案中英文成对提供。

## 发布流程

1. 改 `ghost.json` 的 `version` 与 `releaseNotes`（中文），保持 `intro/`、`locales/` 中英文同步。
2. 在 `atomcode-harness/` 下跑自测，全部 PASS 再继续。
3. 打包：把 `atomcode-harness/` 目录内容打成 zip，重命名为 `atomcode-harness-<version>.cindy`（只放根层文件，不含外层目录，不含 `.git`）。
4. `.cindy` 是构建产物，已被 `.gitignore` 忽略，不提交；发布包通过 GitHub Release 附件分发。

## 验证清单

- `node scripts/self-test.cjs` 全部 PASS（含空闲自动关闭、空闲期取消关闭、重启续接会话）。
- `ghost.json` 中 `version`、`releaseNotes`、`readme`、`locales`、`harnesses[0].entry` 指向的文件都存在。
- 提交前 `git status` 干净，无 `.cindy` 或临时文件进索引。
