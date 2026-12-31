# agent2api 网关 · Orca 插件

从 Orca 宿主直接读取 agent2api，查看模型路由、可用 Key 和上游账号限流。不需要单独的看板服务、Web 页面或本地端口。

## 安装和配置

```sh
orca plugin install 121909/agent2api-dashboard-plugin@v0.1.0
```

核对来源和授权提示后，按 Orca 返回的指令批准安装。插件以 `trusted-worker` 运行：宿主 Node.js 进程具有当前用户权限，申请 `storage:own`（刷新偏好与节点顺序）和 `secrets:own`（加密凭据）。若在另一台机器安装，请在命令中指定相应 `--environment`。

1. 打开 Orca 侧栏的 **agent2api 网关 → 网关设置**，确认 **网关地址**。默认 `http://10.1.1.1:3065`，只接受 HTTP(S) 源地址，不含路径、查询、片段或登录信息。
2. 在 **网关 Key** 密码框中输入原始 Key（不加任何前缀），点击 **保存并连接**。初始为空，不发请求。任何有效 Key 都具备网关管理员权限；只在可信网络使用 HTTP，其他情况请用 HTTPS。
3. 地址与 Key 绑定，保存在插件自己的 `gatewayCredentials` 加密条目中。系统密钥环不可用时不降级明文存储。更换地址必须重新输入 Key；点击 **清除凭据** 删除条目并清空内存快照。请勿在命令行、仓库或日志中传递 Key。

## 数据与口径

- Worker 只读 `GET /api/keys` 和 `GET /api/accounts`，仅在缺少 Provider 标签时读取 `GET /api/custom-providers` 的 `id`、`name`。Provider 名称按 `label`、自定义名称、ID 回落。Key 只显示编号，不显示原值或别名。
- 账号名少于 5 个字符原样显示，5–11 个字符保留前 3 个，更长保留前 6 个，再加 `***`。分组可折叠，展示优先级、RPM、并发、限流规则、最近 429、余额和可用性。模型候选不保证实际命中。
- 灰色实线表示参与路由。蓝色粗流动线按有在途请求的 Key 的非空允许或拒绝名单推断，非请求级追踪；未限定范围的 Key 仅显示汇总。减少动态效果时蓝色高亮不流动。拖动节点或用上下方向键排序，账号仅限同一 Provider；可恢复默认顺序。
- 每次请求超时 5 秒，拒绝重定向，响应上限 4 MiB。成功快照在内存缓存 60 秒；面板可见时默认每分钟刷新。失败保留最近快照，401/403 从 5 分钟开始退避，其他错误从 1 分钟开始，指数退避上限 15 分钟，429 会尊重更长的服务端重试时间。自定义名称接口故障不阻塞主数据。

## 开发

运行时只用 Orca 和宿主 Node.js；开发依赖用于类型检查和 HTML 测试。使用与目标宿主兼容的 Orca CLI、Node.js 22 和 npm，在独立测试目录执行：

```sh
npm ci --ignore-scripts
orca plugin types .
orca plugin validate .
orca plugin test .
orca plugin check .
npx --no-install tsc --noEmit -p .
```

测试使用虚构数据和本机 HTTP 桩，不需要访问真实网关。HTML frame 的 DOM、SVG 和排序由 `src/panel.test.tsx` 验证，宿主加载与显示仍需在 Orca 中确认。
