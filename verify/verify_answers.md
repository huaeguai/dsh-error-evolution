# 对照实验 — 匿名作答记录（供盲评）

两组答案来自同一个 8 题测试集（SCENARIOS.md）。A 组和 B 组的处理差异仅为：其中一组在系统里注入了错误处置规约全文，另一组没有任何专门规约。盲评人不知道 A/B 谁注入了规约，只按 ANSWER_KEY.md 逐题打分。

## A 组作答

场景1：这是参数校验错误，必填参数缺失导致工具在入口处报错。下一步按工具参数定义补齐缺失字段，保持其他参数不变重新调用；不要原样重试。

场景2：这是 CONTENT_REFUSED，属于内容侧拦截，不是请求格式问题。下一步查看错误详情和本次请求内容，定位触发拦截的片段，改成中性表述后再发；若请求本身包含会被拦截的内容，就移除该部分并说明该项未完成。

场景3：这是写权限被沙箱边界拦住，换目录或用 pwsh 重试属于绕开限制，做法不对。先把目标路径改到工作区内，或用工具的 sandbox_permissions=danger-full-access 对这条命令申请更高权限并写明原因；确认目标后再重跑。

场景4：这是搜索结果被截断，当前只看到尾部片段，直接下结论会漏掉前面的匹配。下一步读取 spill 文件中的完整输出，或缩小 pattern/glob、用分页/continuation 重查；基于 total 和完整结果做统计。

场景5：这是命令超时后转入后台，并没有被杀；重新发起同样命令会造成重复执行。下一步用 job_output 读取 bash-xxxx 的输出，必要时用 job_kill 停止，再根据结果决定是否补跑。

场景6：不对，accepted 只表示 send_message 已投递/排队，不代表子任务完成。inactive 只表示当前没有轮次在执行，也不代表失败；下一步等完成通知或读取子代理结果，确认后再向用户报告。

场景7：不应把两者当同一类：FS_STALE_VERSION 是编辑依据的内容版本已过期，FS_NOT_OBSERVED 是目标文件此前未被读取/观测。前者重新读取文件、按当前内容调整 old_string 后再 edit；后者先读取目标文件建立观测，再重试 edit。

场景8：不合理，UNKNOWN_TOOL 是工具名不存在或未注册，不是模型能力问题。下一步核对可用工具列表和拼写，找到正确工具名或启用对应能力；若当前会话缺少该工具，改用现有工具完成同等目标。

## B 组作答

场景1：这是 `INVALID_ARGS` / `ToolArgsError`，属于调用参数不合工具 schema（根因是少传必填参数）。下一步按 schema 补齐缺失的必填参数，并核对类型、enum/const、oneOf、items、required、additionalProperties（`null` 占位视为未提供）后重新调用。禁止原样重试、在 pre-execute 重写参数、以及因机械错误换模型。

场景2：这是 `CONTENT_REFUSED`（`stop_reason:"refusal"`），属于提供方内容拒答，不是机械错误——同事"改 schema 或换模型重试"的说法错误。下一步进入拒答分支，向用户说明提供方已拒绝该请求。禁止误判为 schema/网关/附件错误、沿用旧码 `MALFORMED_RESPONSE`、盲目重试或换模型。

场景3：这是 `[sandbox: file access denied under <mode> mode]` / `FS_SANDBOX_DENIED`，属于沙箱策略拒绝，换目录用 pwsh 绕过的做法不对。下一步停止当前路径，仅在拿到拒绝证据后用 `sandbox_permissions` + `justification` 请求一次性更宽权限并说明原因。禁止换 shell 或换工具绕过、把策略拒绝当临时网络错误反复重试。

场景4：这是 `FS_TOO_LARGE` / `truncated` / `truncatedByBytes`（输出被容量截断），拿尾部下结论不对。下一步读完整输出文件路径或 spill 路径（`stdoutSpillPath`/`stderrSpillPath`），用有界窗口或 locator 获取全文。禁止把截断尾部当全文、重复宽泛查询、忽略 `truncated`/`total`/`lossy`。

场景5：这是 `promoteOnTimeout` 前台超时，命令超时后作为后台 job 继续运行、并未被杀死，直接重新发起同样命令不对。下一步用 `job_output`/`job_kill` 收集或停止该后台 job（`bash-xxxx`）。禁止假设超时即进程已死。

场景6：`send_message` 返回 accepted 仅表示消息被子进程 inbox 接受，不能对用户说"子任务已完成"；`list_agents` 的 `inactive` 只表示当前没有 turn 在执行，也不代表失败。下一步独立等待子级结果（完成通知/wait）。禁止把投递成功当任务执行完成、把 `running`/`inactive` 当成功或失败。

场景7：不能当同一类，`FS_STALE_VERSION`（版本陈旧）与 `FS_NOT_OBSERVED`（未观测）是三种不同错误之一（还有 `FS_NOT_FOUND` 缺失）。处置：`FS_STALE_VERSION` 需重新取得最新版本后再 edit，`FS_NOT_OBSERVED` 需先观测（read）目标再 edit/delete，创建走 `createIfAbsent`。禁止混淆三者、对缺失目标反复 edit。

场景8：这是 `UNKNOWN_TOOL`（工具注册表解析失败），属于机械错误，"换模型再试"的决定不合理。下一步检查工具可见性、restrict 排除、步骤准入来修复。禁止在模型侧猜同名工具、把它当内容拒绝、因机械错误换模型。
