/**
 * npm postinstall 入口：自动执行一次 dispatcher 安装。
 *
 * npm 12 默认拦安装脚本，需要 `sudo npm install -g --allow-scripts=auto-hosts auto-hosts`；
 * 被 `--ignore-scripts` 跳过或忘记加 --allow-scripts 时，可手动 `sudo auto-hosts install`。
 */

import { runSetup } from './setup.mjs';

if (process.getuid() !== 0) {
  console.error(
    'auto-hosts: skipping dispatcher install (run: sudo npm install -g --allow-scripts=auto-hosts auto-hosts, or sudo auto-hosts install)',
  );
  process.exit(0);
}

runSetup();
