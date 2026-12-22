# MarkDown Preview Translate

在 VS Code 内置 Markdown 预览里对照阅读原文和译文。短标题和表格内容并排显示，长段落的译文放在原文下方。原文件保持不变。

![双语预览示例，标题和表格左右对照，正文上下对照，行内代码与链接保留](media/preview.png)

## 第一次使用

需要 VS Code 1.95 或更高版本，并在受信任的工作区中使用。

**默认开启自动翻译，使用 Google Translate，无需密钥。** 打开预览前，先确认文档可以发给 Google 或你选择的其他服务。扩展会处理整篇文档中符合条件的文字，包括屏幕外的段落和可见的 Front Matter 表格。AI 服务可能收费。

1. 在扩展视图搜索 `Roland.markdown-preview-translate` 并安装。也可以运行 `Extensions: Install from VSIX...` 安装本地 `.vsix`。
2. 打开 Markdown 源文件。首次使用可直接用 Google 翻译。需要切换服务时，运行 `MarkDown Preview Translate: Select Translation Source`。
3. 点击状态栏中的语言名，按英文名称搜索目标语言。默认为简体中文 `Chinese (Simplified)`。
4. 运行 `Markdown: Open Preview`，或使用内置的 `Markdown Preview` 编辑器。并排打开时，点击预览使其获得焦点。

| 翻译来源 | 使用前的配置 | 文本发送到哪里 |
| --- | --- | --- |
| Google Translate（默认） | 无需密钥，从内置列表选择目标语言 | Google 的非官方在线翻译接口，可能限流或暂停服务 |
| AI Provider | 填写完整的 Chat Completions 地址、模型和所需的密钥 | 你配置的服务，默认是 OpenAI |

已在用户设置中指定的翻译源优先于默认值。悬停在状态栏的语言名上，可以查看自动翻译状态和当前服务。点击 **Change translation source** 可以切换服务。请求失败时，扩展不会自行切换服务。

## 控制翻译和重试

| 想做什么 | 操作 | 结果 |
| --- | --- | --- |
| 暂停当前任务 | 点击进度通知的取消按钮 | 保留已完成的译文，当前版本等待手动重试 |
| 补译失败或取消的部分 | 聚焦对应预览，打开标题栏的 `…` 菜单，选择 **Retry Unfinished Translations** | 只请求当前文档尚未完成的段落 |
| 只看原文 | 点击预览右上角的红色眼睛 | 关闭当前窗口的自动翻译，取消请求并清空窗口内所有译文 |
| 重新开始 | 点击蓝色眼睛 | 恢复自动翻译，重新处理当前预览 |
| 每次启动都先看原文 | 在用户设置中关闭 `translationReview.automatic`，然后运行 `Developer: Reload Window` | 此后仍可用眼睛按钮临时开启 |

命令面板中也可以搜索 `MarkDown Preview Translate`，选择 **Enable Automatic Translation**、**Disable Automatic Translation** 或 **Retry Unfinished Translations**。眼睛按钮只影响本次窗口会话。

切到另一个 Markdown 预览时，扩展会停止上一份文档的未完成请求。返回时会继续因切换而中断的任务。点击预览中的链接后，动态预览可能短暂打开源文件标签，以确认实际路径，避免同名文件串译。

## 用户设置与 AI 服务

以下是全部默认值，可在 `Preferences: Open User Settings (JSON)` 中修改。使用 AI 时，将 `translationReview.source` 改为 `"ai"`，再运行 `MarkDown Preview Translate: Configure AI Provider` 配置接口、模型和密钥。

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

- **模型**仅在选择 AI 时生效。默认使用 [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna)。升级会保留手动指定的模型。使用 OpenAI 时，可重置 `translationReview.model` 以采用新默认值。使用其他服务时，请填写该服务支持的模型 ID。
- **接口**必须兼容非流式 Chat Completions，并能按提示返回包含每个段落 ID 和译文的 JSON。地址要写到具体接口，不能包含凭据、查询参数或片段。扩展不跟随重定向。
- **本地服务**可使用 `http://localhost`、`http://127.0.0.1` 或 `http://[::1]`，其他地址需要 HTTPS。使用远程工作区时，回环地址指向扩展宿主所在的机器。
- **密钥**以明文保存在用户设置中，可能随 Settings Sync 同步。请勿分享或提交含密钥的设置。更换接口前先停用自动翻译并清空旧密钥。默认 OpenAI 服务缺少密钥时会先提示配置，不发送正文。免密服务可留空。Google 不使用 AI 密钥。
- **语言**可以用 `MarkDown Preview Translate: Select Target Language` 选择。AI 还支持 **Custom language**。切到 Google 后若自定义语言无法识别，请从列表重新选择。

所有选项均在用户级设置中生效。修改来源、目标语言、接口、模型或密钥会清空缓存，自动翻译开启时重新处理当前预览。只有启动开关需要重载窗口。

## 翻译范围和缓存

- 标题、段落、列表、表格和原生 Front Matter 表格的文本可参与翻译。强调、删除线、链接文字和换行会保留，链接仍指向原目标。
- 代码块、行内代码内容、图片和图表留在本地。含行内数学公式的段落整体跳过。AI 会看到用于还原排版和行内代码的占位标记。Google 只接收拆分后的文字片段。
- 扩展先在本地识别语言，跳过可信度高且已是目标语言的文字，并区分简体和繁体中文。短标题会参考整篇文档的语言。判断不明确时仍可能发送翻译请求。仅空白不同的译文不会重复显示。
- 译文只缓存在当前窗口的内存中。编辑后，正文和格式都没变、且在前后两个版本中都能唯一匹配的段落可以沿用译文。重复段落、链接目标或行内代码发生变化时可能重新请求。关闭源文档或重载窗口会释放对应缓存。

## 常见问题

| 现象 | 处理方法 |
| --- | --- |
| 看不到眼睛按钮 | 确认工作区受信任，当前焦点在 VS Code 内置 Markdown 预览，且未打开差异对比视图。 |
| 预览只有原文 | 检查状态栏提示和翻译来源。目标语言相同、译文与原文一致或没有可翻译文字时，预览只显示原文。 |
| 提示没有权限或返回 401、403 | 使用 AI 时点击 **Configure AI Provider**，核对接口、模型权限和密钥。Google 拒绝访问时请稍后重试。 |
| 提示限流、连接失败或超时 | 检查网络、服务配额和接口地址。单次请求超时为 90 秒。服务恢复后使用 **Retry Unfinished Translations**。 |
| 提示响应格式、段落 ID 或格式标记错误 | 确认模型能返回完整 JSON，保留所有 ID 和占位标记。输出被截断时可调整服务的输出上限。 |

取消请求不能保证远端停止处理或计费。从旧版 **Translation Review** 或 **MarkDown Translate** 升级时，先禁用旧扩展。原有接口、模型和语言设置可继续使用。旧版 SecretStorage 中的密钥不会被读取或迁移，需要在用户设置中重新填写。

## 本地开发

建议使用与 GitHub Actions 一致的 Node.js 22。开发工具 `@vscode/vsce` 需要 Node.js 22 或更高版本。

```sh
npm ci
npm run check
```

`npm run check` 依次执行类型检查、生产构建和测试。测试使用本地 HTTP 服务或模拟响应，不需要真实密钥。扩展入口测试从 `package.json` 的 `main` 加载构建产物，使用模拟的 VS Code 接口验证预览切换、缓存和取消。

按 `F5` 启动扩展开发宿主。可以用两份同名 Markdown 文件验证链接跳转，编辑其中一段检查旧译文是否消失，再取消并重试任务。`npm run watch` 可持续构建，`npm run package` 在本地生成 VSIX。

发布工作流由 `v*` 标签触发。它会校验标签与 `package.json` 版本一致，完成类型检查、构建和测试，再通过 OIDC 发布到 Marketplace。

[更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE) · [第三方许可](THIRD_PARTY_NOTICES.txt)
