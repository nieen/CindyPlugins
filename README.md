# CindyPlugins

Cindy 插件合集，每个子目录是一个独立插件（`.cindy` 包源码）。

## 插件列表

| 插件 | 目录 | 说明 |
| --- | --- | --- |
| AtomCode | [`atomcode-harness/`](atomcode-harness/) | 把本机安装的 AtomCode CLI 接入为 Cindy 任务执行引擎，使用 AtomCode 自己的账号与额度 |

## AtomCode

**安装 CLI**（需要 Node.js ≥ 18）：

```sh
npm install -g @atomgit.com/atomcode
atomcode login
```

**在 Cindy 中使用**：模型选择器中选择执行引擎 **AtomCode**，再选模型；模型旁可切换思考深度（High / Max）。

**功能**
- 发布 AtomCode 执行引擎（可用状态、版本、模型列表含思考深度）
- 上报 AtomCode CodingPlan 额度窗口（剩余百分比、重置时间，缓存 60 秒）
- 把 Cindy 权限模式映射到 AtomCode 模式：`default` → `build`、`acceptEdits` → `accept_edits`、`auto` → `bypass`、`plan` → `plan`
- 常见失败（未登录、套餐不含该模型 403、额度/限流）翻译成可操作的中文/英文提示
- 一轮结束后空闲 2 秒自动关闭引擎进程，期间的请求会取消关闭；下次任务恢复已保存的会话上下文

**自测**（在 `atomcode-harness/` 下运行，会消耗少量 AtomCode 额度）：

```sh
node scripts/self-test.cjs [--model <id>] [--verbose] [--keep]
```

**开发与贡献约定**见 [AGENTS.md](AGENTS.md)。
