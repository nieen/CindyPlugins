## Get started

1. Install the official CLI from npm (package `@atomgit.com/atomcode`, Node.js ≥ 18):

   ```sh
   npm install -g @atomgit.com/atomcode
   ```

   Package page: https://www.npmjs.com/package/@atomgit.com/atomcode

2. Sign in to AtomCode:

   ```sh
   atomcode login
   ```

3. In Cindy, open Settings → Model providers or the new-task model picker, then choose the **AtomCode** engine and a model. A thinking-depth button (default High) appears beside the model; click it to switch between High and Max, or right-click the model / use the slider icon in the model picker.

If Cindy reports that AtomCode is not signed in, run `atomcode login` and reopen the model picker. Model failures show the concrete reason; for HTTP 403 plan restrictions, switch models or upgrade your plan.

After a turn finishes, the engine process closes automatically after 2 seconds of idle time. Starting a new turn during that window cancels the close, and after a close the next turn resumes the saved session context.

## Self-test

Run `node scripts/self-test.cjs` from the plugin source directory (uses a small amount of AtomCode quota). It also checks idle auto-close, cancelling close during the idle window, and resuming session context after restart.
