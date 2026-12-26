# 汇能智能 HSL 1.1 开发交接

目标：维持源码公开、个人免费非商业学习与仿真、组织及商业用途另行授权的模式；只处理许可文档和交付合规，不改变业务功能、版本快照或现场运行配置。

## 六仓统一预备分支

- [huineng-platform · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-platform/tree/license/hsl-1.1-review)
- [huineng-ops · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-ops/tree/license/hsl-1.1-review)
- [huineng-edge · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-edge/tree/license/hsl-1.1-review)
- [huineng-models · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-models/tree/license/hsl-1.1-review)
- [huineng-docs · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-docs/tree/license/hsl-1.1-review)
- [huineng-site · license/hsl-1.1-review](https://github.com/SAKUSKYS/huineng-site/tree/license/hsl-1.1-review)

各分支从当时 main 的精确提交派生，不直接修改主开发分支。先比较当前本地工作树和远端 HEAD；如已有后续开发提交，采用三方合并或 cherry-pick，仅同步审阅后的许可变更，保留已有工作和旧标签，不 force push、不覆盖本地未提交成果。官网可能独立于其他五仓推进，最终正式发布以同一六仓标签/提交映射为准。

## 文档与发布衔接

- 两份共享许可 1.1、贡献许可模板、贡献指南，以及每仓独立的根 LICENSE 拟议正式发布文本齐备；1.0 原文保留，现有授权不变。
- docs 仓另有 1.1 空白授权确认单、非商业版本授权声明；正式确认文件不得进入公开 Git。
- 使用 [正式切换清单](HSL-1.1-ADOPTION.md)。正式发布须明确采用新版、实际提交标签及适用对象，不能只替换文件名或回溯旧版许可。
- 实际导出及还原检查作为开发合并的一部分：兼容历史 1.0 版本，校验新版授权声明对应完整法律文本、跨仓一致性、第三方声明与真实构建内容。重点检查 scripts/export_server.py、workspace/restore.py、tests/test_export_server.py 和 workspace/test_restore.py。具体执行开发环境验证后才可宣称完整发布通过。
- 在样例发行包中检查许可证、MPL 对应源码提供方式、依赖版权与完整许可（含传递依赖）、三维模型来源和字体/图元等。只核对软件授权，勿因本次工作进行真实生产控制。
- 形成最终发布说明，列明六仓提交和对应许可版本；先由权利人确认及专业法律审阅，再统一启用 HSL 1.1。不得将草稿标记为已正式签署或已授权。
