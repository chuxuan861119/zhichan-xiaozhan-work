# 小栈 AI 助手：DeepSeek Harness 文档运行时

开发和验收使用隔离库与合成测试专利。Node 24.14.1，先按项目规则准备 Electron 和 CAD 离线资源，再在仓库根目录执行：

```powershell
npm ci --prefix tools/harness-p0 --ignore-scripts
npm test --prefix tools/harness-p0
node node_modules/vitest/vitest.mjs run --config tools/harness-p0/vitest.config.mts
$previewRoot = Join-Path $env:TEMP ("work-harness-" + [guid]::NewGuid().ToString("N"))
$env:PATENT_WORKBENCH_LIBRARY_ROOT = Join-Path $previewRoot "library"
$env:ZHICHAN_XIAOZHAN_WORK_LIBRARY_ROOT = $env:PATENT_WORKBENCH_LIBRARY_ROOT
npm run build:design-editor
node node_modules/electron-vite/bin/electron-vite.js dev -- "--user-data-dir=$previewRoot\profile"
```

官方 DeepSeek 的新对话默认通过 Harness 自动判断提问、草拟或修订。仅对话、附加参考材料、只读视图和无法确定编辑范围时不授予写权限。编辑模式开放修订工具，并不要求回答必须改写正文。历史记录中保留 /harness-auto、/harness、/harness-edit 路由，展示和复制时移除。AI 纠错独立。开发与正式构建均生成 out/harness；Windows、macOS 打包复用随附的 CLI Node 运行时，缺少 worker 或许可清单时阻止打包。

修订示例：选中一句话，输入“把选中文字改得更简洁，保留原有技术含义”。无需先接受，可继续说“再短点”。助手读到的是最新拟稿，不含拟删文字。主进程核对范围、原文与版本，编辑器核对当前状态，仅合并相交的修订。全部接受保留最新稿；全部撤回恢复尚未接受的原文。

撤回本轮时，当前编辑器会优先还原上一版待审稿（最多保留最近 32 个重叠批次，且相应段落未再改变）。重开文档或段落已变化时只按尚存标记审阅，弹窗说明撤回目标。中间版本不另存入专利文件。改回原文后若已无差异则自动消除对应标记，可用编辑器撤销回到前一版。

「+」可管理本专利约定、参考材料、术语、核对。约定显式保存到本机，清空保存后停用，不追溯删除历史。参考材料仅用于提问：本地提取 DOCX、文本 PDF 或 UTF-8 TXT，最多 12 MB、20000 字符，PDF 最多 100 页。核对并授权后发送文字，可能随对话历史继续使用；不发送原文件或图片，不支持扫描件 OCR。术语统一在本地对三份文字文档精确匹配，预览数量并确认后才会生成一批标记。遇到复杂格式或已有标记可能需要单独处理。「查引文」只显示在三份文字文档中能唯一匹配的引号内文字。

由受限 Node 子进程运行官方 AgentLoop、工具调度、会话投影与压缩。每批按需重建子进程，调用 createFromData(mode: restore) 继续原生事件日志；历史工具读取不授权本轮写入。日志仅留于当前对话内存，不发给界面、不写入历史和备份，单个检查点达到 90 万字符时不再传回。重启、更换模型或凭据、约定或上传预算变化、执行本地精确替换等情况下，下一轮从工作台历史重新导入。冷启动长历史仍可能调用工作台摘要服务。主进程负责联网开关、凭据、授权、上传限制和文档校验。思考过程不展示、不持久化。

按需查阅本专利文本。修订只允许当前可编辑文档或更窄的明确范围。read → propose_edits → confirm_edits，允许重提，缺少本轮读取时要求补读；暂存后仅给文字时提供一次额外复核机会。任何未确认提案、取消、冲突或批次失败都不写入。长范围按每批最多 16 块或约 3000 字拆分，单个长段仍受读取上限限制。最多 32 批、500 个指定块；每批至多 20 次模型请求与 96 次查阅，整轮共用 128 次请求和 10 分钟上限，仍受用户上传预算约束。明确的精确替换走本地校验，无需模型。多次调用可能分别计费。

仅提供专利专用工具，不提供系统 shell、通用文件访问或 ACP 外部连接。子进程权限限制不等同系统级安全沙箱。实际验收范围见 docs/superpowers/plans/2026-12-12-harness-primary.md。
