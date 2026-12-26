## 开始使用

1. 安装官方 CLI（npm 包 `@atomgit.com/atomcode`，需 Node.js ≥ 18）：

   ```sh
   npm install -g @atomgit.com/atomcode
   ```

   包主页：https://www.npmjs.com/package/@atomgit.com/atomcode

2. 登录 AtomCode 账号：

   ```sh
   atomcode login
   ```

3. 在 Cindy 的「设置 → 模型供应商」或新建任务的模型选择器中，选择执行引擎 **AtomCode** 和所需模型即可。模型旁会出现思考深度按钮（默认「高」），点击可在 High / Max 间切换；也可以在模型选择器中右键该模型或点滑杆图标调整。

如果提示未登录，运行 `atomcode login` 后重新打开模型选择器刷新。模型调用失败时会显示具体原因；遇到 HTTP 403 套餐不含该模型时，请切换模型或升级套餐。

每轮任务结束后空闲 2 秒会自动关闭引擎进程；期间发送新消息会取消关闭，关闭后下一轮会恢复已保存的会话上下文。

## 自测回归

在插件源码目录运行 `node scripts/self-test.cjs` 一键自测（会消耗少量 AtomCode 额度），包含空闲自动关闭、空闲期间取消关闭和重启后续接会话上下文的检查。
