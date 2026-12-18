/**
 * 外部命令与网络探测：网卡/连接名查询、ping、TCP 端口检测。
 */

import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SKIP_IFACE } from './config.mjs';

const execFileP = promisify(execFile);

/**
 * 执行外部命令并返回标准输出；任何失败（含超时）都返回空串。
 * @param {string} cmd 命令名
 * @param {string[]} args 参数列表
 * @returns {Promise<string>} stdout，失败为空串
 */
export async function sh(cmd, args) {
  try {
    const { stdout } = await execFileP(cmd, args, { timeout: 5000 });
    return stdout;
  } catch {
    return '';
  }
}

/**
 * 取默认路由的出口网卡（手动执行时 dispatcher 不会传网卡名）。
 * @returns {Promise<string>} 网卡名；无默认路由返回空串
 */
export async function defaultIface() {
  const out = await sh('ip', ['route', 'show', 'default']);
  const m = out.match(/\bdev\s+(\S+)/);
  return m ? m[1] : '';
}

/**
 * 取当前业务网卡：优先默认路由出口；若出口被 `SKIP_IFACE` 排除（如 tailscale 出口），
 * 退回 NetworkManager 里第一个已连接的非排除设备。
 * @returns {Promise<string>} 网卡名；找不到返回空串
 */
export async function activeIface() {
  const route = await defaultIface();
  if (route && !SKIP_IFACE.test(route)) return route;

  const out = await sh('nmcli', ['-t', '-f', 'DEVICE,TYPE,STATE', 'device', 'status']);
  for (const line of out.split('\n')) {
    const [dev = '', , state = ''] = line.split(':');
    if (dev && state === 'connected' && !SKIP_IFACE.test(dev)) return dev;
  }
  return route;
}

/**
 * 查询网卡当前的 NetworkManager 连接名。
 * @param {string} iface 网卡名
 * @returns {Promise<string>} 连接名；nmcli 不可用或未连接返回空串
 */
export async function connectionName(iface) {
  if (!iface) return '';
  const out = await sh('nmcli', ['-t', '-f', 'GENERAL.CONNECTION', 'device', 'show', iface]);
  const m = out.match(/^GENERAL\.CONNECTION:(.*)$/m);
  // nmcli 的 -t 模式会把值里的 ':' 转义成 '\:'
  return m ? m[1].replace(/\\:/g, ':').trim() : '';
}

/**
 * 判断 IPv4 是否可达（单次 ICMP，2.5 秒无响应即视为不可达）。
 * @param {string} ip 目标地址
 * @returns {Promise<boolean>} 能 ping 通返回 true
 */
export async function reachable(ip) {
  try {
    await execFileP('ping', ['-c', '1', '-W', '1', ip], { timeout: 2500 });
    return true;
  } catch {
    return false;
  }
}

/**
 * 判断 TCP 端口是否可连接（1500ms 超时；握手成功即可，不做应用层探测）。
 * @param {string} ip 目标 IPv4
 * @param {number} port 目标端口
 * @returns {Promise<boolean>} 可连接返回 true
 */
export function portOpen(ip, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: ip, port, timeout: 1500 });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
  });
}

/**
 * 探测地址是否可达：先 ping，带端口时再 TCP connect。
 * @param {string} ip IPv4 地址
 * @param {number|null} port 可选端口
 * @returns {Promise<{ok: boolean, reason: string}>} 不通时 reason 为失败原因
 */
export async function probe(ip, port) {
  if (!(await reachable(ip))) return { ok: false, reason: 'ping failed' };
  if (port != null && !(await portOpen(ip, port))) return { ok: false, reason: `port ${port} closed` };
  return { ok: true, reason: '' };
}
