# MarkDown Preview Translate

在 VS Code 内置 Markdown 预览中实时显示双语对照，不修改原文件。

![预览效果](media/preview.png)

## 快速使用

需要 VS Code 1.95+，并在受信任的工作区中使用。

1. 在扩展商店安装 `Roland.markdown-preview-translate`。
2. 打开任意 Markdown 预览即自动翻译（默认 Google Translate，目标语言 `zh-CN`，开箱即用）。
3. 常用控制：
   - 预览右上角：<img src="media/eye-red.png" width="16" height="16" alt="停用" /> / <img src="media/eye-blue.png" width="16" height="16" alt="启用" /> 切换当前窗口开关，`…` 菜单可重试未完成段落。
   - 进度通知：点击取消可暂停并保留已完成译文。

## 配置

### 1. 通过状态栏（推荐）

打开 Markdown 文件或预览时，右下角状态栏会显示当前目标语言与运行状态（翻译中 / 暂停 / 已停用 / 当前来源）：

- **点击状态栏**：切换目标语言，按「当前 / 常用 / 全部」分组，支持按英文名或语言代码（如 `zh-CN`、`ja`、`en`）搜索；AI 模式下额外提供 **Custom language...** 自定义输入。
- **悬停状态栏**：查看完整目标语言、当前服务与 AI 模型，并一键操作：
  - **Language / Source**：切换语言或来源（`Google Translate` / `AI Provider`；切到 AI 且配置未完成时自动打开设置页，已配好则直接切换）。
  - **Enable / Disable / Retry**：开关当前窗口自动翻译或补译未完成段落。
  - **AI Settings**：直接跳转到插件用户设置。

### 2. 通过用户设置（JSON）

所有配置项均保存在用户级设置（`Preferences: Open User Settings (JSON)`），默认值如下：

```json
{
  "translationReview.automatic": true,
  "translationReview.source": "google",
  "translationReview.targetLanguage": "zh-CN",
  "translationReview.endpoint": "https://api.openai.com/v1/chat/completions",
  "translationReview.model": "gpt-6-luna",
  "translationReview.apiKey": ""
}
```

- **翻译源**：`google`（默认，免费非官方接口，可能限流）或 `ai`（兼容非流式 OpenAI Chat Completions；远程须用 HTTPS，本地回环支持 HTTP）。失败时不自动切换来源。
- **启动开关**：`automatic` 仅决定窗口启动时的默认状态（修改后需重载窗口）；工具栏开关仅作用于当前会话。
- **范围与缓存**：保留排版与链接，跳过代码块、行内代码、图片、含行内公式的段落及已是目标语言的文本；译文仅存内存，关闭文档或重载后释放。
- **隐私与密钥**：开启后正文与可见 Front Matter 会发送至所选服务；`apiKey` 明文存于用户设置，更换接口前请先停用并清空旧密钥。

[更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.txt)
