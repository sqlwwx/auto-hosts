# Changelog

All notable changes to this project will be documented in this file. See [standard-version](https://github.com/conventional-changelog/standard-version) for commit guidelines.

## [0.2.0](https://github.com/sqlwwx/auto-hosts/compare/v0.1.1...v0.2.0) (2026-12-26)


### Features

* 新增 auto-hosts update 子命令绕过 npm 缓存 ([a246305](https://github.com/sqlwwx/auto-hosts/commit/a246305656b9cfa631aae47d437c356c0985eaae))

### 0.1.1 (2026-12-25)


### Features

* 按连接名分段托管 hosts 槽位（Node 单脚本，含并列段名与域名级优先级） ([43de3ec](https://github.com/sqlwwx/auto-hosts/commit/43de3ecaedcb8025d6d45357fadbe07c50fc9c8e))
* 规则支持端口检测，未配置端口降级为只 ping ([19acfa8](https://github.com/sqlwwx/auto-hosts/commit/19acfa8268937271b455dde33ebb950cae452b6a))
* 无参数进入 TUI 模式 ([8a908f6](https://github.com/sqlwwx/auto-hosts/commit/8a908f632fd94c528d29b55c7920f27840adc50b))
* status 显示 hosts 槽位内的实际条目 ([9a59fba](https://github.com/sqlwwx/auto-hosts/commit/9a59fba24444f3252ce4ffc9d00a19458f0b4cc3))


### Bug Fixes

* 端口不通时回退次优先级规则并简化英文 status 输出 ([c7e014b](https://github.com/sqlwwx/auto-hosts/commit/c7e014b2d1888d7451c7535f57dd70e4cf93e356))
* 网络就绪后的 dns-change/connectivity-change/dhcp4-change 也触发重算 ([8ae34fe](https://github.com/sqlwwx/auto-hosts/commit/8ae34fe4ede07f4dd31af8ba331d2c30a988c3ad))
* 运行时输出统一英文 ([1ae7b7d](https://github.com/sqlwwx/auto-hosts/commit/1ae7b7dcc994428975346d8190a026438772f946))
