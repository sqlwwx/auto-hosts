/**
 * 全局常量与日志。
 *
 * `__HOME__` 是安装期占位符，由 install.sh 在 bun build 之后 sed 替换。
 */

import { execFile } from 'node:child_process';

/** @type {string} 被托管的 hosts 文件 */
export const HOSTS = '/etc/hosts';
/** @type {string} 用户配置目录；`__HOME__` 由 install.sh 在安装时替换 */
export const CONF_DIR = '__HOME__/.local/etc/auto-hosts';
/** @type {string} 规则配置文件 */
export const RULES_FILE = `${CONF_DIR}/hosts-auto.rules`;
/** @type {string} 托管槽位起始标记 */
export const MARK_START = '# >>> auto-hosts managed block >>>';
/** @type {string} 托管槽位结束标记 */
export const MARK_END = '# <<< auto-hosts managed block <<<';
/** @type {string} syslog 标签 */
export const TAG = 'auto-hosts';
/** @type {Set<string>} dispatcher 事件白名单：up/down 之外，网络就绪后的变更事件也触发重算 */
export const EVENTS = new Set(['up', 'down', 'dns-change', 'connectivity-change', 'dhcp4-change']);
/** @type {RegExp} 不处理的网卡（回环、tailscale、容器与网桥） */
export const SKIP_IFACE = /^(lo|tailscale0|docker0|veth.*|br-.*)$/;

/**
 * 写 syslog：异步、不等待、失败忽略——日志不该影响主流程。
 * @param {string} msg 日志内容
 * @returns {void}
 */
export const log = (msg) => {
  execFile('logger', ['-t', TAG, msg], () => {});
};
