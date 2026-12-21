# Code signing policy

知产小栈 Work 的 Windows 开源发行采用 [GPL-3.0-only](../LICENSE)。个人、企业和其他机构均可免费使用，包括商业用途。

## 签名状态

项目正在准备申请 [SignPath Foundation](https://signpath.org/) 的免费代码签名服务。当前发行提供源码，未获得基金会签名。签名启用后，发行说明会列明签名服务、证书发布者和适用的安装包。此前从官网下载的安装包不在申请范围内。

## 构建和审批

- 提交、代码审查及签名审批由仓库维护者 [@chuxuan861119](https://github.com/chuxuan861119) 负责。外部贡献须由维护者审查。
- 申请签名的文件须由[公开构建流程](../.github/workflows/windows-oss.yml)从可追溯的源码提交生成。维护者核对版本、提交、构建记录和文件摘要后，逐次手动批准签名。
- 构建产物在签名完成前均按未签名文件处理。

## 隐私

[隐私政策](privacy-policy.md)说明本地数据、可选 AI 服务及统计设置。公开构建默认关闭官网统计和官方更新源。使用 DeepSeek 前请查看其[隐私政策](https://cdn.deepseek.com/policies/zh-CN/deepseek-privacy-policy.html)。
