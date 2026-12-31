# 项目开发约定

<!-- shared-development:start -->
## 开发与验证

- 默认在指定的本地开发机修改源码。未经明确指定，不将其他主机作为开发目录；远程环境仅按授权用于部署或联调。
- 主开发目录（`projects`）不运行测试、构建验证、复现脚本或不可信代码。在独立测试工作区（`workspaces`）创建测试 worktree，只同步待测代码，不复制开发环境的凭据或数据。若当前已在本次任务的独立测试 worktree，直接使用它。
- worktree 不是沙箱。执行不可信代码须额外隔离宿主文件系统，不挂载主开发目录、敏感目录或 Docker socket。不要继承含密钥的环境变量或复用已登录的开发实例。
- 按项目实际配置选择覆盖改动及调用方的最小验证范围。交付时说明改动、执行的检查、结果和未验证项；错误信息先脱敏。
- 不原样输出接口认证头拼接代码（如 `Authorization`、`headers[...]` 赋值）、前端压缩 bundle 的请求拦截器片段、Bearer Token 或私钥内容；查看网络/认证相关代码时先用本机 `redact-auth`（若已安装）或脚本脱敏过滤，避免凭据泄露及上游内容过滤误拦截。

## 测试凭据：先排除，再写入

测试使用或生成的真实凭据不得进入 `projects` 或 Git 对象库，临时文件和已忽略文件也不例外。即使注册资料是假的，服务签发的有效令牌、Cookie 和会话仍是真实凭据。默认使用假凭据；向真实服务注册、登录或使用真实凭据前，须说明用途和风险并取得明确授权。

1. 在测试 worktree 根目录准备仅当前用户可访问的 `.test-private/`（权限 `0700`）。将 `/.test-private/` 加入 `git rev-parse --git-path info/exclude` 指向的本地排除文件，保留已有规则，不改项目 `.gitignore`。同一仓库的 worktree 共享该文件。
2. 写入前确认 `git ls-files -- .test-private/` 无输出，且 `git check-ignore -v -- .test-private/session.json` 命中预期排除规则。确认目录不是软链接，也没有挂载或其他路径指回主开发目录。无法确认时停止，不发起认证请求。
3. 将测试进程的 `HOME`、配置、缓存、浏览器用户目录、会话、数据库及日志指向该私有目录。不得在命令行、终端输出、日志、截图、测试样例或交接记录中暴露凭据。
4. 同步、打包、上传和回传均须显式排除 `.test-private/`。不得整目录回拷，不得对含凭据的文件执行 `git add`、`git stash` 或提交。逐项审查差异，只回传确认无敏感数据的源码、测试和脱敏样例。
5. 无论成功或失败，都要停止本次测试进程，清理本次临时数据。确认成果已保留后，再清理不需要的测试 worktree，不删除他人的文件或改动。
<!-- shared-development:end -->

## 项目专属约定

- 本项目只有 Orca 侧栏插件，不提供 Web 页面、本地服务、转发器或网关写操作。`orca-plugin.json` 声明入口与权限；无需编译打包，也不添加运行时 npm 依赖。
- `src/worker.ts` 管理凭据和请求串行化，`src/gateway.ts` 负责固定路径 GET、超时、缓存和退避，`src/dashboard.ts` 负责筛选、脱敏与候选计算。`src/protocol.ts` 定义进程间协议，`src/panel.tsx` 使用 Orca HTML frame，`src/routes.js` 和对应声明负责图与排序。
- 沿用 TypeScript、两空格缩进、单引号、无分号风格。面板只接收脱敏快照，HTML 中的动态文本须转义。只将节点 ID 用于排序持久化；不要把快照、账号名或凭据写到普通存储。禁止跟随重定向、输出上游响应或记录请求详情。
- 在测试工作区运行 `npm ci --ignore-scripts`、`orca plugin types .`、`orca plugin validate .`、`orca plugin test .`、`orca plugin check .`、`npx --no-install tsc --noEmit -p .`。使用本地桩与假数据；HTML 面板还需验证实际渲染，不以静态检查代替。
- 仅经明确授权发布和安装。发布前检查文件清单、敏感字段与依赖许可，确认清单版本和 `vX.Y.Z` 标签一致；不提交生成类型、依赖目录、截图或本机配置。不得擅自修改用户网络、网关或其他插件。
