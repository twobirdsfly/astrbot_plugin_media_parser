# AI 对话分享格式与匿名访问核查

2027 年 1 月 2 日，使用公开问题和公开文档中的分享样本，在无登录会话中检查页面与请求。接入条件是插件能用公开链接取回有明确角色的发言。只返回网页标题、登录提示或验证页的样本不计入成功。结果受分享者权限、分享有效期、访问地区和网站更新影响。

## 已接入的公开对话

下表各平台均有实链通过插件路由和解析。链接省略 `https://`，花括号表示可变部分。每项仅描述本次核实的入口。

| 平台 | 分享格式 | 匿名读取方式与范围 |
| --- | --- | --- |
| <a id="deepseek"></a>DeepSeek | `chat.deepseek.com/share/{id}` | 读取 `/api/v0/share/content` 的消息片段，只保留 REQUEST 与 RESPONSE。 |
| <a id="doubao"></a>豆包 | `www.doubao.com/thread/{id}` | 从网页路由中的 `shareInfo` 取消息快照，按发言人类型还原顺序。兼容文本块与旧版纯文字内容。 |
| <a id="kimi"></a>Kimi | `www.kimi.com/share/{id}` / `kimi.moonshot.cn/share/{id}` | 通过 `GetChatShare` 读取消息的文字块。新旧域名均已验证。 |
| <a id="chatglm"></a>智谱清言 | `chatglm.cn/share/{短码}` / `chatglm.cn/glmsShare?share_conversation_id={id}` | 短码也可能指向智能体。仅对对话页启动独立 Chromium，读取对应分享编号的问答响应。需要在 AstrBot 环境安装 Chromium。 |
| <a id="stepfun"></a>阶跃 AI | `www.stepfun.com/share/{数字}` / `chat.stepfun.com/share/{数字}` | 校验网页快照中的分享编号，读取用户和助手的问答文字。 |
| <a id="chatgpt"></a>ChatGPT | `chatgpt.com/share/{UUID}` | 取网页 `octane-conversation-transcript` 中的发言与回复 Markdown。旧域名 `chat.openai.com` 按同编号转到现域名。 |
| <a id="gemini"></a>Gemini | `gemini.google.com/share/{id}` / `g.co/gemini/share/{id}` | 请求分享页使用的 `ujx1Bf`，核对编号，读取各轮问题及第一份回复。独立图片、Canvas 与研究报告附件不在范围内。 |
| <a id="qwen"></a>Qwen 国际版 | `chat.qwen.ai/s/{UUID}` | 读取 `/api/v2/chats/share/{UUID}` 展示分支的发言，分阶段回答只取 answer。排除部署链接。 |
| <a id="perplexity"></a>Perplexity | `www.perplexity.ai/search/{slug}` / `www.perplexity.ai/session/{UUID}` | 使用 `/rest/thread/` 读取标为 PUBLIC_READ 的问题与回答正文，跳过搜索计划和推荐问题。 |
| <a id="poe"></a>Poe | `poe.com/s/{code}` | 从网页 `__NEXT_DATA__` 的分享消息列表提取文本，允许只分享一条回复。 |
| <a id="metaai"></a>Meta AI | `meta.ai/share/{id}` | 读取 HTML 中带角色的消息容器，排除页面按钮及图标。单独分享的作品不在范围内。 |
| <a id="mistral"></a>Mistral Le Chat | `chat.mistral.ai/chat/{UUID}` | 读取网页 `initialMessages`，只接受当前会话中标为 public 的发言。按 UTF-8 字节长度解析外置长文本。 |
| <a id="zai"></a>Z.ai | `chat.z.ai/s/{UUID}` | 先申请临时访客会话，再读取分享。按当前消息追溯可见分支，跳过其他版本与推理块。访客凭据不写入元数据。 |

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
