/**
 * 一次性安装 dispatcher：写 dispatcher wrapper、删旧入口软链、建配置。
 * 由 npm postinstall（src/postinstall.mjs）与 `auto-hosts install` 共用。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES_FILE } from './config.mjs';

/** @type {string} dispatcher 文件路径（NM 要求 root:root 0755 非软链） */
export const DISPATCHER = '/etc/NetworkManager/dispatcher.d/auto-hosts';
/** @type {string} 旧版 install.sh 留下的 CLI 软链（PATH 排在 /usr/bin 前，会遮住 npm 的 bin） */
export const OLD_CLI = '/usr/local/bin/auto-hosts';

/**
 * 单引号 shell 转义。
 * @param {string} s 原始字符串
 * @returns {string} 可安全放进 sh 的字符串
 */
const shellQuote = (s) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * 生成 dispatcher 的 sh wrapper 文本。
 * @returns {string} wrapper 全文
 */
export function wrapperText() {
  const main = fileURLToPath(new URL('./main.mjs', import.meta.url));
  return `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(main)} "$@"\n`;
}

/**
 * 执行一次性的 dispatcher 安装（调用方保证是 root）。
 * @returns {void}
 */
export function runSetup() {
  fs.mkdirSync(path.dirname(DISPATCHER), { recursive: true });
  fs.rmSync(DISPATCHER, { force: true });
  fs.writeFileSync(DISPATCHER, wrapperText(), { mode: 0o755 });
  fs.chmodSync(DISPATCHER, 0o755);

  try {
    if (fs.lstatSync(OLD_CLI).isSymbolicLink()) fs.unlinkSync(OLD_CLI);
  } catch {}

  if (!fs.existsSync(RULES_FILE)) {
    fs.writeFileSync(RULES_FILE, '', { mode: 0o644 });
    console.log(`created ${RULES_FILE}`);
  }

  // sudo 调用时把配置属主改成调用者，TUI 的 e 编辑器（普通用户）才能保存
  const uid = Number(process.env.SUDO_UID);
  const gid = Number(process.env.SUDO_GID);
  if (Number.isInteger(uid) && uid > 0) {
    try {
      fs.chownSync(RULES_FILE, uid, Number.isInteger(gid) ? gid : uid);
    } catch {}
  }

  console.log(`installed ${DISPATCHER}`);
  console.log(`config:   ${RULES_FILE}`);
}
