/**
 * 无参数 / `auto-hosts tui` 的全屏状态面板。
 * 零依赖：node:readline 的按键事件 + ANSI 转义控制备用屏。
 */

import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { RULES_FILE } from './config.mjs';
import { collectStatus } from './status.mjs';

const ENTER_SCREEN = '\x1b[?1049h\x1b[?25l';
const LEAVE_SCREEN = '\x1b[?25h\x1b[?1049l';
const HINT = 'r refresh  a apply  e edit config  q quit';

/**
 * 进入 TUI 主循环，直到用户按 `q` / Ctrl-C 退出。
 * 调用方需保证 stdin/stdout 是 TTY。
 * @returns {Promise<number>} 退出码
 */
export async function runTui() {
  const stdin = process.stdin;
  const stdout = process.stdout;

  if (!stdin.isTTY || !stdout.isTTY) return 2;

  let lines = [];
  let scroll = 0;
  let message = '';
  let busy = false;
  let suspended = false;
  let resolveExit;
  const done = new Promise((resolve) => {
    resolveExit = resolve;
  });

  const bodyHeight = () => Math.max(1, Math.max(4, stdout.rows || 24) - 2);

  const draw = () => {
    const max = Math.max(0, lines.length - bodyHeight());
    if (scroll > max) scroll = max;
    const body = lines.slice(scroll, scroll + bodyHeight());
    const range = lines.length > bodyHeight() ? `  [${scroll + 1}-${Math.min(scroll + bodyHeight(), lines.length)}/${lines.length}]` : '';
    const footer = message ? `${message}   ${HINT}` : HINT;
    stdout.write('\x1b[2J\x1b[H' + ['auto-hosts TUI' + range, ...body, footer].join('\n') + '\n');
  };

  const load = async () => {
    message = 'Checking…';
    draw();
    try {
      lines = await collectStatus();
      message = '';
    } catch (err) {
      message = `Read failed: ${err?.message ?? err}`;
    }
    draw();
  };

  const act = async (fn) => {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch (err) {
      message = `Error: ${err?.message ?? err}`;
      draw();
    } finally {
      busy = false;
    }
  };

  // 跑 sudo / 编辑器前退出全屏与 raw mode，让子进程能正常用终端、密码提示可见
  const suspend = () => {
    suspended = true;
    stdout.write(LEAVE_SCREEN);
    try {
      stdin.setRawMode(false);
    } catch {}
    stdin.pause();
  };

  const resume = () => {
    suspended = false;
    stdout.write(ENTER_SCREEN);
    stdin.setRawMode(true);
    stdin.resume();
  };

  const doApply = async () => {
    suspend();
    const r = spawnSync(process.execPath, [process.argv[1], 'apply'], { stdio: 'inherit' });
    resume();
    await load();
    message = r.error
      ? `apply failed: ${r.error.code ?? r.error.message}`
      : r.status === 0
        ? 'apply done'
        : `apply failed (exit ${r.status ?? '?'})`;
    draw();
  };

  const doEdit = async () => {
    const raw = (process.env.VISUAL || process.env.EDITOR || 'vi').trim();
    const [cmd, ...rest] = raw.split(/\s+/).filter(Boolean);
    suspend();
    const r = spawnSync(cmd, [...rest, RULES_FILE], { stdio: 'inherit' });
    resume();
    await load();
    message = r.error
      ? `Failed to start editor: ${r.error.code ?? r.error.message}`
      : r.status === 0
        ? 'Config edited'
        : `Editor exited with code ${r.status}`;
    draw();
  };

  const onKeypress = (str, key) => {
    if (key && key.ctrl && key.name === 'c') return resolveExit(0);
    if (str === 'q' || str === 'Q') return resolveExit(0);
    if (busy) return;

    switch (str) {
      case 'r':
      case 'R':
        void act(load);
        return;
      case 'a':
      case 'A':
        void act(doApply);
        return;
      case 'e':
      case 'E':
        void act(doEdit);
        return;
    }

    const name = key?.name;
    const page = Math.max(1, bodyHeight() - 1);
    if (name === 'up' || str === 'k') {
      scroll = Math.max(0, scroll - 1);
      draw();
    } else if (name === 'down' || str === 'j') {
      scroll = Math.min(Math.max(0, lines.length - bodyHeight()), scroll + 1);
      draw();
    } else if (name === 'pageup') {
      scroll = Math.max(0, scroll - page);
      draw();
    } else if (name === 'pagedown') {
      scroll = Math.min(Math.max(0, lines.length - bodyHeight()), scroll + page);
      draw();
    } else if (str === 'g') {
      scroll = 0;
      draw();
    } else if (str === 'G') {
      scroll = Math.max(0, lines.length - bodyHeight());
      draw();
    }
  };

  const onResize = () => {
    if (!suspended) draw();
  };
  const onSignal = () => resolveExit(0);

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    stdin.removeListener('keypress', onKeypress);
    stdout.removeListener('resize', onResize);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try {
      stdin.setRawMode(false);
    } catch {}
    stdin.pause();
    stdout.write(LEAVE_SCREEN);
  };

  readline.emitKeypressEvents(stdin);
  stdout.write(ENTER_SCREEN);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.on('keypress', onKeypress);
  stdout.on('resize', onResize);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  void act(load);

  try {
    return await done;
  } finally {
    cleanup();
  }
}
