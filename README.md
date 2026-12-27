# stepcode-hook-patch

给 StepCode 桌面端 `@step-harness/web` 的 `server.js` 打一个可校验、可回滚的插件 hook 补丁（plan A）。只依赖 Node.js 22 标准库，无第三方依赖。

仓库地址：<https://github.com/pipiz2025/stepcode-hook-patch>。开源协议：MIT。

工具不会使用 `--force`，也不会修改 `--install-dir` 指定的 StepCode 目录之外的任何已安装 StepCode 文件；所有写入都发生在目标 `server.js` 和状态目录内。以下示例以 `D:\software\StepCode` 作为 StepCode 安装目录，请按实际路径替换。

## 文件

- `stepcode-hook-patch.mjs`：CLI 与可测试的导出 API
- `tests/patch.test.mjs`：基于 fixture 的自动化测试
- `README.md`：本说明

## 快速开始

```powershell
# 获取代码
git clone https://github.com/pipiz2025/stepcode-hook-patch.git
Set-Location stepcode-hook-patch

# 启动 StepCode 前执行：已应用则跳过，未知版本/哈希自动发现锚点并校验后应用
node stepcode-hook-patch.mjs ensure --install-dir "D:\software\StepCode"

# 只读检查
node stepcode-hook-patch.mjs check --install-dir "D:\software\StepCode"

# 演练：校验补丁并显示预期 hash，不写目标、不建状态目录、不拿锁
node stepcode-hook-patch.mjs apply --dry-run --install-dir "D:\software\StepCode"

# 正式应用
node stepcode-hook-patch.mjs apply --install-dir "D:\software\StepCode"

# 查看状态（只读）
node stepcode-hook-patch.mjs status --install-dir "D:\software\StepCode"

# 回滚
node stepcode-hook-patch.mjs rollback --install-dir "D:\software\StepCode"
```

### 参数

| 参数 | 说明 |
| --- | --- |
| `status \| check \| apply \| rollback \| ensure` | 必填动作，可放在参数任意位置 |
| `--install-dir <path>` | 必填，StepCode 安装目录 |
| `--state-dir <path>` | 可选，默认 `%USERPROFILE%\.stepcode\patch-backups\stepcode-hooks\` |
| `--dry-run` | 仅 `apply` 可用；完整校验并返回计划 hash，但不写任何文件 |
| `--json` | 输出机器可读 JSON；失败时也输出 JSON 到 stdout |
| `--force` | 不支持，传入会以退出码 7 失败 |

## 退出码

| 退出码 | 含义 |
| --- | --- |
| `0` | 成功（包括 `check` 通过、幂等 `apply` 返回 `already-applied`、`apply --dry-run` 返回 `would-apply`） |
| `2` | 不支持的 StepCode 版本 |
| `3` | 目标文件 SHA-256 不匹配已知源 hash 或 state 记录的 patched hash |
| `4` | 锚点或补丁 marker 冲突（缺失、重复、已存在 marker 等） |
| `5` | backup / state / lock 错误（state 损坏或不匹配、backup 缺失或 hash 不符、锁被占用等） |
| `6` | 回滚被拒绝（无 state、已回滚、当前目标 hash 不等于 state 的 `patchedSha256`） |
| `7` | IO 或参数错误（安装目录/目标不可读、版本信息损坏、写入失败、未知参数等） |
| `8` | `ensure` 发现、校验或应用失败，已安全跳过；目标文件未被修改，原因写入 `upgrade-report.json` |

## `ensure` 升级自适应模式

`ensure` 设计为在每次启动 StepCode 前运行，幂等且失败安全：

1. 当前目标已打补丁，且 `state.json` / backup / 目标 hash 完全匹配时，返回成功 `already-applied`，写入成功报告，不修改目标、state 或 backup。
2. 当前版本与源 hash 命中硬编码注册表时，按已知目标执行 `apply`（已应用则返回 `already-applied`）。
3. 当前版本命中 `discovered-targets.json` 且源 hash 匹配时，复用已发现的锚点，构建候选补丁并在临时目录运行 `node --check` 通过后再应用。
4. 版本或源 hash 未知时，从当前 `server.js` 自动发现锚点：
   - 插入锚点：`var DefaultResourceLoader=class` 或 `class DefaultResourceLoader`，必须唯一。
   - 调用锚点：`extensionPaths=this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions)`，允许空白差异，必须恰好 2 处。
5. 候选补丁先写入临时目录的 `server.js`，用 `process.execPath --check` 校验语法；校验失败不会修改目标文件。
6. 校验通过后，将版本、源 hash、目标相对路径与锚点原子写入状态目录的 `discovered-targets.json`（按版本号键控），再复用 `apply` 的锁、backup、state 与原子替换流程应用补丁。
7. 任何发现、校验或应用失败都不会修改目标文件，会原子写入 `upgrade-report.json` 并返回退出码 `8`（非零安全跳过）。启动器应仅在 `ensure` 返回 `0` 时继续启动 StepCode，或忽略非零继续启动但记录报告。

`upgrade-report.json` 路径：`<state-dir>/upgrade-report.json`，原子写入。字段包括：

- `timestamp`：ISO 时间
- `action`：固定 `ensure`
- `status`：`applied` / `already-applied` / `skipped`
- `stepcodeVersion`、`targetPath`、`targetSha256`、`patchId`
- `discovery`：发现模式（`registry` / `discovered` / `adaptive` / `already-applied` / `none`）与锚点详情
- `validation`：`ran`、`ok`、命令、退出码、stdout/stderr、错误
- `applied`：是否已应用
- `error`：成功为 `null`，失败为原因

启动器示例（PowerShell）：

```powershell
node .\stepcode-hook-patch.mjs ensure --install-dir "D:\software\StepCode"
if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 8) {
  # 0: 已应用/无需应用；8: 已安全跳过，目标未修改
}
```

## 目标注册表

当前只注册一个目标：

| StepCode 版本 | 目标相对路径 | 源 SHA-256 |
| --- | --- | --- |
| `1.1.2` | `resources/server/node_modules/@step-harness/web/dist/server.js` | `db0401f1f0d463ce02afd6dba1e89f7820720bd1e86d72778f29f7cdd9328752` |

版本读取顺序：

1. 如果存在 `resources/app/package.json`，读取其中的 `version`
2. 否则解析 `resources/app.asar` 内的 `package.json`

解析 `app.asar` 时按 asar header 布局读取 JSON 长度，并将数据起始偏移按 4 字节对齐（同时兼容 header 自带 padding 的情况）。因此 header JSON 长度不是 4 的倍数时也能正确读取 `package.json`。

## 补丁内容（plan A）

`patchId` 为 `stepcode-plugin-hook-paths-v1`，marker 为：

```js
/* stepcode-hook-patch:stepcode-plugin-hook-paths-v1 */
```

补丁只做三件事：

1. 在 `var DefaultResourceLoader=class` 之前插入 helper `__stepcodePluginHookPaths(basePaths)` 和 marker。
2. 将两处完全匹配的
   `extensionPaths=this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions)`
   替换为
   `extensionPaths=await __stepcodePluginHookPaths(this.noExtensions?cliEnabledExtensions:this.mergePaths(cliEnabledExtensions,enabledExtensions))`
3. Helper 的行为：
   - 调用 `listInstalledStepPlugins()`
   - 跳过 `enabled === false` 的插件
   - 对每个启用插件调用 `readStepPluginManifest(plugin.rootPath)`
   - 有 manifest 错误时记录 warning 并跳过
   - 没有 `manifest.entry` 时静默跳过
   - 在 helper 内部动态 `await import("node:fs/promises")` 与 `await import("node:path")`
   - 用动态导入的 path 模块解析入口，并在 helper 内部本地实现路径包含判断，防止越界
   - 用 `fs/promises` 的 `access` 校验入口存在
   - 校验入口存在；存在时去重后追加到基础路径数组
   - 无效入口或单个插件异常只输出 `[stepcode-hook-patch] ...` warning，不抛出；外层异常也只 warning，最终仍返回基础路径数组

### 兼容性说明

helper 不再依赖 StepCode bundle 内部的 `path7`、`fs3`、`existsSync25` 等别名，只依赖宿主作用域中的 `listInstalledStepPlugins` 与 `readStepPluginManifest`。文件系统与路径模块在 helper 内动态导入，路径包含判断在 helper 内本地实现，因此升级 StepCode 后更不容易因打包别名变化而失效。

为兼容旧版工具已经打上的补丁，`status` / `check` / `apply` / `rollback` / `ensure` 在校验已应用目标时同时接受旧 helper 生成的 patched hash；回滚后再次 `apply` 会写入新版 helper。

## 校验规则

写入前（`apply` / `rollback` 都会先做只读 preflight）逐项校验：

- 安装目录存在
- 版本在目标注册表中
- 目标文件可读，SHA-256 为注册的源 hash，或等于 state 记录的 `patchedSha256`
- 源文件：marker 恰好 0 个、插入锚点恰好 1 个、调用锚点恰好 2 个、替换后调用恰好 0 个、helper 定义恰好 0 个
- 已打补丁文件：marker 恰好 1 个、插入锚点恰好 1 个、原调用锚点恰好 0 个、替换后调用恰好 2 个、helper 定义恰好 1 个
- 若已有 state：字段结构、`patchId`、版本、目标路径、源 hash、backup 路径都必须匹配
- 若已有 backup：必须是文件且 hash 等于源 hash
- 已打补丁且 state 匹配时：backup 必须能重新生成与当前目标和 state 完全一致的 patched hash

任何一项不满足都会在写入前失败；不会覆盖未知文件。

## 状态目录与文件

默认状态目录：`%USERPROFILE%\.stepcode\patch-backups\stepcode-hooks\`。

包含：

- `state.json`：补丁状态，字段固定为
  - `patchId`
  - `stepcodeVersion`
  - `targetPath`
  - `sourceSha256`
  - `patchedSha256`
  - `backupPath`
  - `appliedAt`
- `patch.lock`：运行期锁文件，JSON 记录 `patchId`、`pid`、`createdAt`、`token`
- `server.js.<version>.<sourceHash>.bak`：原始 `server.js` 备份
- `discovered-targets.json`：`ensure` 自适应发现的版本目标元数据，按版本号键控，包含 `targetRelativePath`、`sourceSha256`、`anchors`（`insertAnchor`、`callAnchorPattern`、`callAnchorCount`）与 `discoveredAt`；原子写入
- `upgrade-report.json`：`ensure` 每次运行的结果报告（成功、已应用或安全跳过）；原子写入

### 回滚后的 state

回滚不会删除 `state.json` 或备份文件，而是把 state 更新为：

```json
{
  "patchedSha256": null,
  "appliedAt": null
}
```

其余字段保留。之后可以再次 `apply`；再次 `apply` 会重新写入新的 `appliedAt` 和 `patchedSha256`。对已回滚状态再次 `rollback` 会返回退出码 6。

## 锁与并发

- `apply` / `rollback` 在写入前获取 `patch.lock`，使用 `wx` 独占创建并写入 JSON。
- 锁存在且未过期、持有进程仍存活时，立即以退出码 5 失败。
- 锁满足任一条件视为 stale：JSON 无效、超过 10 分钟、持有 PID 已不存在。
- 清理 stale 锁前会重新读取并确认内容未变化；随后原子创建新锁。
- 锁释放时会核对 `token`，不会误删其他进程的锁。
- `check` / `status` / `apply --dry-run` 只检查锁状态，不创建锁；活跃锁会导致退出码 5，stale 锁只在报告中标记，不做清理。

## 事务顺序

### apply

1. 只读 preflight 校验版本、目标 hash、锚点/marker、state、backup、锁
2. 获取 `patch.lock`
3. 拿锁后再次 preflight，避免并发变化
4. 将原始字节写入状态目录临时文件，校验 hash，原子 rename 为 backup，再校验 backup hash
5. 将 patched 字节写入目标同目录临时文件，校验 hash，原子 rename 覆盖目标，再校验目标 hash
6. 原子写入 `state.json` 并回读校验
7. 任一步失败：
   - 若目标已被替换，用已验证的 backup 原子恢复目标并校验源 hash
   - 若 state 已触碰，恢复之前存在的 state，或删除本次新建的 state
   - 保留原始错误退出码；恢复失败则以退出码 5 报告组合错误
8. `finally` 中释放锁

### rollback

1. 只读 preflight：state 必须存在且匹配当前版本/目标/源 hash；`patchedSha256` 非 null；当前目标 hash 必须等于 `patchedSha256`；patched 锚点/marker 完整；backup 存在、hash 正确且能重建当前 patched hash
2. 获取 `patch.lock`
3. 拿锁后再次 preflight
4. 用 backup 原子恢复目标，校验源 hash
5. 原子更新 state（`patchedSha256` / `appliedAt` 置 null）
6. 若目标已恢复但 state 更新失败，会尝试把目标恢复为 patched 状态并恢复原 state，然后以退出码 5 失败
7. `finally` 中释放锁

## 测试

```powershell
node --test tests/patch.test.mjs
```

测试使用小型 fixture `server.js`（包含两个调用锚点、插入点，以及可执行的 stub `listInstalledStepPlugins` / `readStepPluginManifest` / `isPathContained` / `DefaultResourceLoader`），通过导出 API `runCli(argv, { registry, env, stdout, stderr })` 注入 fixture 目标注册表。

覆盖场景：

- 目标注册表 pin `1.1.2` 路径与 hash
- `apply` 内容、backup、state 字段、幂等 `check`
- 幂等 `apply`
- `rollback`、源 hash 校验、state 更新、再次 `apply`
- 版本不匹配（退出码 2）
- 目标 hash 不匹配（退出码 3）
- 锚点缺失、锚点重复、marker 已存在（退出码 4）
- 目标被修改后 `rollback` 拒绝（退出码 6）
- stale lock 清理、活跃 lock 快速失败、dry-run 不清理 stale lock
- `apply --dry-run` 不落盘
- 模拟版本更新 / server 更新 / 目标被手动还原导致的 stale state
- state 或 backup 损坏（退出码 5）
- `app.asar` 非 4 字节对齐 header 的版本解析
- 执行 patched fixture，验证 helper 追加有效入口、跳过 disabled、对越界/缺失/坏 manifest 只 warning 不抛错
- 默认状态目录基于 `USERPROFILE`
- 拒绝 `--force`、缺少 `--install-dir`
- `ensure` 已知目标应用、已应用幂等无操作
- `ensure` 未知版本自动发现锚点、临时目录 `node --check`、应用并写入报告与 `discovered-targets.json`
- `ensure` 允许空白差异的调用锚点与裸 `class DefaultResourceLoader` 插入锚点
- `ensure` 缺失/重复锚点安全跳过、目标不变、写入跳过报告
- `ensure` 注入 node-check 校验失败时安全跳过并写入报告
- 自适应发现的目标可被 `status` / `check` 识别，并可 `apply` / `rollback`

## 已知边界与风险

- 硬编码注册表仅固定 StepCode `1.1.2` 与对应 `server.js` 源 hash；未知版本/哈希由 `ensure` 自适应发现，但 `status` / `check` / `apply` / `rollback` 依赖 `discovered-targets.json` 才能识别未知版本目标。
- `state.json` 或 backup 丢失/损坏时不会自动修复或猜测，工具选择失败退出；需要人工用备份或重装恢复。
- 若 `apply` 在目标替换成功后、state 写入前被强杀，会留下“目标已 patched 但 state 缺失/旧”的状态；下次运行会按 state mismatch / hash mismatch 失败，需要人工用 backup 恢复。工具不在无匹配 state 时自动认领 patched 目标。
- 回滚后的 `state.json` 使用 `null` 字段而不是删除文件；依赖 state 文件存在性的外部脚本需要按本说明判断 `patchedSha256 === null`。
- 锁的 stale 判断包含 PID 存活检测与 10 分钟超时；在 PID 被系统复用的极端情况下，旧锁可能被误判为活跃直到超时，或新锁持有进程超过 10 分钟时被其他进程视为 stale。正常 apply/rollback 耗时远小于该阈值。
- 补丁 helper 依赖 bundle 顶层的 `listInstalledStepPlugins` 与 `readStepPluginManifest`；其余文件系统/路径能力在 helper 内动态导入并本地实现。升级后仍需验证这两个符号仍存在且行为一致。
- `ensure` 对未知版本/哈希只做锚点与语法校验，不保证运行时语义完全一致；若新版本改动了 hook 调用上下文（例如调用点不再是 async 上下文），需要人工复核。
- 本工具不处理 Electron 代码签名或安装器校验；修改 `server.js` 后若应用有完整性校验，需要另行评估。

## License

本项目使用 [MIT License](LICENSE)。
