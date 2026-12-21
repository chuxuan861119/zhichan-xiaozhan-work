# 开源许可证与第三方声明索引

项目源码采用 [GPL-3.0-only](../../LICENSE)。2.3.0 依赖版本见[锁文件](../../package-lock.json)，随包运行的修图组件保留原许可。

完整汇总：[THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt)。其中保留原始许可、版权和 NOTICE；界面中的组件说明是摘要。

- [产品署名](PRODUCT_ATTRIBUTIONS.txt)；[选区光标 xbitmaps](xbitmaps/LICENSE.txt)。
- [npm 许可材料](npm/)：React、Tiptap/ProseMirror、Lucide、DOCX、PDF.js、DOMPurify 及其生产依赖，逐项版本与文本见完整汇总。
- [DeepSeek Harness 依赖](../../tools/harness-p0/package-lock.json)按独立锁文件安装，构建时核验打包组件的 MIT 许可证并生成 harness/THIRD_PARTY_NOTICES.txt。
- [Klecks（MIT）](klecks/LICENSE.txt)：[上游来源与适配记录](../../vendor/klecks/UPSTREAM.md)。构建时许可随修图页面一起放入应用。
- [draw.io](drawio/)：LICENSE、NOTICE、内嵌依赖原始许可与版本来源。
- [Ketcher / Indigo](ketcher/)：原始 LICENSE、NOTICE；WASM 来源及哈希见完整汇总。
- [Sharp / libvips](sharp-libvips/)：许可证、对应源码及动态库替换说明。
- [思源宋体](source-han-serif/)：OFL、版权和字体来源说明。
- [IPC 数据中心](../ipc-data-center/licenses/)：Tailwind CSS MIT、Font Awesome 4.7 CSS MIT 与字体 SIL OFL 1.1。
- [CAD 转换器](../drawing-converter/)：reader/licenses 中的 ACadSharp、CSUtilities、.NET 声明，以及 licenses 或 python 目录中的 Python 组件许可。具体版本以该目录 manifest.json 为准。
- [CAD 编辑与 DWG/DXF 导出](../cadcraft/NOTICE.txt)：Cadcraft 按 MIT 选项使用，原始署名及依赖许可证位于 `cadcraft/licenses/`；DWG 编解码使用未修改的 acadrust 0.6.3（MPL-2.0），完整对应源码可在 https://zcxzz.cn/open-source/ 免费获取，版本化下载地址和校验值见安装目录的 OPEN_SOURCE_DOWNLOADS.txt；源码权利不受应用条款限制。原始许可与 NOTICE 随应用保留。
- [鸿蒙 CAD 材料](harmony-cad/)：Pyodide、CPython 及源码获取说明，仅相关运行时使用；实际打包清单与汇总以目标平台为准。

Electron / Chromium：[Electron MIT](electron/LICENSE.txt)、[Chromium 完整声明](electron/LICENSES.chromium.html.gz)（解压后以浏览器打开原始 HTML）；版本、来源和原始文件哈希见 electron/provenance.json。Windows Agent CLI 独立 Node.js 的许可在 cli/runtime/LICENSE.txt。

系统已有字体只引用本机文件，不随应用重新分发。许可证约束和例外以原始文本为准。
