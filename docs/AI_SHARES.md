# AI 对话分享格式与匿名访问核查

2027 年 1 月 2 日，使用公开问题和公开文档中的分享样本，在无登录会话中检查页面与请求。接入条件是插件能用公开链接取回有明确角色的发言。只返回网页标题、登录提示或验证页的样本不计入成功。结果受分享者权限、分享有效期、访问地区和网站更新影响。

## 已接入的公开对话

下表各平台均有实链通过插件路由和解析。链接省略 `https://`，花括号表示可变部分。每项仅描述本次核实的入口。

| 平台 | 分享格式 | 匿名读取方式与范围 |
| --- | --- | --- |
| <a id="deepseek"></a>DeepSeek | `chat.deepseek.com/share/{id}` | 读取 `/api/v0/share/content` 的消息片段，只保留 REQUEST 与 RESPONSE。 |
| <a id="doubao"></a>豆包 | `www.doubao.com/thread/{id}` / `doubao.com/thread/{id}` | 从网页路由中的 `shareInfo` 取消息快照。移动端短码与内部编号不同时，核对快照中的 `canonicalUrl`。兼容对象、JSON 字符串两种文字块和旧版纯文字消息。 |
| <a id="kimi"></a>Kimi | `www.kimi.com/share/{id}` / `kimi.moonshot.cn/share/{id}` | 通过 `GetChatShare` 读取消息的文字块。新旧域名均已验证。 |
| <a id="chatglm"></a>智谱清言 | `chatglm.cn/share/{短码}` / `chatglm.cn/glmsShare?share_conversation_id={id}` | 短码也可能指向智能体。仅对对话页启动独立 Chromium，读取对应分享编号的问答响应。需要在 AstrBot 环境安装 Chromium。 |
| <a id="stepfun"></a>阶跃 AI | `www.stepfun.com/share/{数字}` / `chat.stepfun.com/share/{数字}` | 校验网页快照中的分享编号，读取用户和助手的问答文字。 |
| <a id="chatgpt"></a>ChatGPT | `chatgpt.com/share/{UUID}` / `chat.openai.com/share/{UUID}` / `chatgpt.com/s/t_{32位十六进制}` / `chatgpt.com/s/m_{32位十六进制}` | 从 `octane-conversation-transcript` 读取完整分享或单条回复的公开文字，核对返回的分享或帖子编号。仅含图片的内容无法提取正文。 |
| <a id="gemini"></a>Gemini | `gemini.google.com/share/{id}` / `g.co/gemini/share/{id}` / `share.gemini.google/{12位字母数字短码}` | 标准编号为 12 或 32 位十六进制。新版短码区分大小写，只接受一次跳转至官方 HTTPS 分享页，丢弃附加参数。展开和读取共用 Gemini 代理设置。请求 `ujx1Bf` 并核对编号，读取各轮问题及第一份回复。 |
| <a id="qwen"></a>Qwen 国际版 | `chat.qwen.ai/s/{UUID}` / `chat.qwen.ai/s/t_{UUID}` | 完整分享从 `/api/v2/chats/share/` 读取展示分支。单轮分享从 `/api/v2/share/message/` 读取当前回答及其直接对应的问题。分阶段回答只取 `answer`。 |
| <a id="perplexity"></a>Perplexity | `www.perplexity.ai/search/{slug}` / `www.perplexity.ai/session/{UUID}` | 使用 `/rest/thread/` 读取标为 PUBLIC_READ 的问题与回答正文，跳过搜索计划和推荐问题。 |
| <a id="poe"></a>Poe | `poe.com/s/{code}` | 从网页 `__NEXT_DATA__` 的分享消息列表提取文本，允许只分享一条回复。 |
| <a id="metaai"></a>Meta AI | `meta.ai/share/{id}` / `www.meta.ai/share/c/{id}` | 两种形式均可带或省略 `www.`，按同一对话编号读取 HTML 中带角色的消息容器，排除页面按钮及图标。 |
| <a id="mistral"></a>Mistral Le Chat | `chat.mistral.ai/chat/{UUID}` | 读取网页 `initialMessages`，只接受当前会话中标为 public 的发言。按 UTF-8 字节长度解析外置长文本。 |
| <a id="zai"></a>Z.ai | `chat.z.ai/s/{UUID}` | 先申请临时访客会话，再读取分享。按当前消息追溯可见分支，跳过其他版本与推理块。访客凭据不写入元数据。 |

## 已接入平台的其他入口与限制

复查了上述 13 个平台的公开样本。每个平台至少有一个入口实测能读取对话，链接识别测试还覆盖了查询参数、片段、末尾斜杠、中文标点和混合消息。下列入口与公开对话的可用性不同。

- **账号或工作区限制**　ChatGPT 的 `/share/e/{UUID}` 样本要求登录分享者所在的工作区。插件识别此格式并提示限制。Mistral 的 `/work/` 样本返回 403。私人会话地址如 DeepSeek 的 `/a/chat/`、Kimi 的 `/chat/`、ChatGPT 和 Z.ai 的 `/c/` 不作为公开分享处理。
- **作品与工具**　豆包的 `/share/code/` 指向作品页，Qwen 的 `/s/deploy/` 指向部署页。Gemini 的 Gem、Canvas 和独立报告，ChatGPT 的图片、项目和 Codex 任务，以及 Meta AI 的 `/share/a/`、`/share/m/` 样本均未确认有可匿名提取的对话文字。
- **可用性变化**　智谱清言短链可能指向智能体。Perplexity 的 `/search/` 和 `/session/` 均能识别，部分会话和网络出口返回 403。分享撤销、登录要求和地区限制会影响解析结果，识别到链接不代表可以读取正文。

## 暂未接入

这些结果不能用于断定某平台一律需要登录。特别是已过期的样本，需用新生成的公开分享再次验证。

| 平台 | 核查入口 | 本次结果 |
| --- | --- | --- |
| 腾讯元宝 | `yuanbao.tencent.com/bot/app/share/chat/{id}` / `yb.tencent.com/s/{id}` | 旧入口会跳转到短链，样本均提示对话已删除或分享已过期。 |
| 千问国内版 | `www.qianwen.com/share/chat/{id}` | 多个不同分享编号均返回已过期。 |
| 百度文心 | `yiyan.baidu.com/share/{id}` / `ernie.baidu.com/share/{id}` | 样本分别跳转到首页、返回 404。 |
| 讯飞星火 | `xinghuo.xfyun.cn` | 未找到可复核的公开对话样本，分享路径与匿名可读性待确认。 |
| 秘塔 AI 搜索 | `metaso.cn/s/{id}` | 样本进入搜索页后回到首页。 |
| MiniMax Agent | `agent.minimaxi.com/share/{id}` / `agent.minimax.io/share/{id}` | 测试的任务页未显示可核实的问答，部分回到首页。 |
| Claude | `claude.ai/share/{UUID}` | 分享页和快照请求均返回 HTTP 403 验证页。 |
| Grok | `grok.com/share/{分享码}` | 分享页返回 HTTP 403 验证页。 |
| Microsoft Copilot | `copilot.microsoft.com/shares/{id}` | 当前网络提示地区不可用，历史请求返回 HTTP 403。 |
| Google 搜索 AI 模式 | `share.google/aimode/{id}` | 样本跳转至错误页。该入口与 Gemini 分享分开核查。 |

## 结果与配置

仅解析分享者公开的文字。不下载附件，不使用用户的登录 Cookie，不请求其他分支来补齐缺失消息。普通消息每个分片带角色前缀，合并转发使用模拟身份，实际昵称与头像显示取决于协议端。渲染为图片时按链接独立制卡，复用主题、字体、分页和清理流程。转图失败时保留文字。

对话平台由「发送文本的平台」控制，正文可见性由「简介/正文」控制。保存过的平台选择会保留，升级后可按需勾选。海外平台可在代理设置里单独选择解析请求。现有的归档命令包含发言正文，常规发送不会自动生成 ZIP。
