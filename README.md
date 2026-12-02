# @makooo/dsh-session-notifier

Desktop notifications for DeepSeek Harness sessions: replies, turn completion, session end, approvals, questions, errors and subagent completion — with click-to-session, per-event switches, quiet hours, a privacy switch and a Web Audio tone per event type.

DSH 会话系统通知插件。监听会话事件并弹浏览器系统通知；最小化浏览器或切到其他网页时仍可收到。控制入口在**会话标题栏右上角**（排在主题切换器左侧），点开是可视化设置面板。

功能参考了 [`bitterSmilezzz/dsh-notify`](https://github.com/bitterSmilezzz/dsh-notify)（MIT）的成熟做法，按本插件「Host 判定 + Client 呈现」的结构重新实现。

## 安装

```sh
dsh plugin --profile web add @makooo/dsh-session-notifier
```

或在 **Plugins → Add plugin** 里填包名安装。安装后刷新页面即可，无需重启。首次使用点铃铛，把「系统通知」打开并允许浏览器通知权限。

## 功能

- **十类事件分别开关**：助手新回复、轮次完成、会话结束、需要确认、需要回答、会话出错、子代理完成（默认关）、转为空闲（默认关），另有提示音与正文详情两个行为开关，加上免打扰时段。
- **阻塞类通知不会被顶掉**：需要确认 / 需要回答带 `requireInteraction`，用独立 `tag`，留在通知中心等人处理；后续的信息类通知只顶掉同类。Windows 上关闭一条 toast 会把它从通知中心摘除，混用 tag 会让待办请求凭空消失。
- **只在看不见时打扰**：页面隐藏（最小化 / 切走）才弹；正在看当前会话时不打扰。阻塞类（确认 / 提问）始终送达。
- **免打扰时段**：可设起止时间（支持跨午夜），只静音信息类；**审批、提问、出错不受影响**。起止相同视为未配置，坏字符串按「未配置」处理（宁可多提醒）。
- **隐私开关**：关掉「正文显示详情」后，横幅只显示会话名，工作内容不进通知中心。
- **按事件分类的合成音效**：Web Notification 无法指定音色，所以用 Web Audio 自己合成——确认/提问上行双音、出错下行小三度、轮次完成单音轻响、会话结束双音下行。全部 ≤0.6s、同类 300ms 节流。
- **系统声一律静音**：`silent: true` 恒定。打开音效时只响合成音（不叠成双声），关闭音效时是真的静音——不会「关了还响」。
- **按会话聚合**：同会话的同类通知替换上一张卡，并行会话各自独立；Windows 浏览器上不发 `tag`（该组合带 tag 可能不送达），改由插件显式关闭上一张。
- **点击回到会话**：聚焦窗口并 `uiWorkspace.openSession()` 跳到对应会话；入口缺失时只聚焦，不报错。
- **中英文案跟随界面语言**：读官方 locale 设置，Host 只发结构化事实，文案由 Client 组装成当前语言。
- 面板底部有**「发送测试通知」**：立刻弹一条样例，确认权限/图标/声音。它故意忽略「仅页面隐藏时提醒」，并且和真实通知一样静音系统声，所以试听到的就是实际会听到的。

## 限制

- 依赖浏览器通知权限；首次点铃铛打开面板，把「系统通知」打开并允许权限。
- 浏览器必须保持运行；完全关闭浏览器后不会再收到通知。
- 通知署名是宿主 App（`DeepSeek Harness`），不是插件；在系统通知设置里关掉该来源会静默不弹。
- 多个客户端同时在线会各弹一次——去重是客户端本地的，跨客户端没有仲裁。
- SSE 通道与本机 DSH Web GUI 同源，跨机访问不适用。

## 配置

界面上的设置会持久化到 bundle 行的 `config`（走 `configEditor`）；也可以直接写 `cordis.patch.yml`。

**写入时序**：`configEditor.edit()` 会调和 profile patch，从而**热重载并重启本插件**。所以 Host 先回 HTTP 响应、再后台持久化——若在响应前 `await` 它，重启会拆掉正在等响应的那条路由，表现为「开关点了没反应」。面板同时在本地先行记录新值，不必等往返才更新。

| 字段 | 默认 | 含义 |
|---|---|---|
| `enabled` | `true` | 总开关（分项值保留） |
| `notifyAssistant` | `true` | 助手新消息完成 |
| `notifyTurn` | `true` | 轮次结束 |
| `notifySessionDone` | `true` | 会话结束（离开运行列表） |
| `notifyApproval` | `true` | 工具执行等待确认 |
| `notifyQuestion` | `true` | 会话等待回答 |
| `notifyError` | `true` | 会话出错 |
| `notifySubagent` | `false` | 子代理完成 |
| `notifyIdle` | `false` | 转为空闲 |
| `sound` | `true` | 合成提示音（关闭即完全静音） |
| `summary` | `true` | 正文显示详情；关闭后只显示会话名 |
| `quietHours` | `false` | 免打扰时段开关 |
| `quietStart` / `quietEnd` | `22:00` / `08:00` | 免打扰起止（支持跨午夜） |
| `notifyOnlyWhenHidden` | `true` | 只在页面隐藏时弹；`false` 则前台也弹 |
| `dedupeWindowMs` | `5000` | 同会话同类合并窗口（0–60000ms） |
| `maxBodyChars` | `96` | 正文最大码点数（20–400） |

> 旧字段名 `notifyTurnEnd` 仍可读，会自动映射到 `notifyTurn`。

## 接口

- `GET  /dsh-session-notifier/events` — SSE 通知流
- `GET  /dsh-session-notifier/config` — 读设置与取值范围
- `POST /dsh-session-notifier/config` — 写设置（白名单键，数值越界钳制，未知键 400）
- `GET  /dsh-session-notifier/ping` — 存活探测

## 仓库内其它文件

- `screenshots.json` — 市场详情页的截图声明（1–8 张，路径相对本文件）。**由市场从 GitHub 拉取，不进 npm 包**（`files` 白名单已排除）。
- `assets/README.md` — 要拍哪三张图、怎么拍、以及为什么缺图时宁可删掉这个声明。
- `scripts/validate-screenshots.mjs` — 按 registry 规则自查截图声明（数量、位图扩展名、不能跳出目录、不能第三方图床）：

  ```sh
  node scripts/validate-screenshots.mjs .
  ```
