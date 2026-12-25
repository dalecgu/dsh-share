# dsh-share

简体中文 | [English](./README.en.md)

DSH 对话分享插件，把选中的对话导出为 Markdown、独立 HTML 或图片。

多选交互参考 DeepSeek 网页端的选择模式。

![dsh-share 多轮问答选择](./assets/readme/share-selection.webp)

## 功能

- 从右上角进入问答选择模式，默认全选
- 每轮的分享按钮也会进入选择模式，并只预选当前问答
- 提问和回答各有独立勾选框，可分别选择或取消；直接点击内容只切换该侧选择，支持不连续选择
- 选中时勾选框显示对勾，被选中的提问或回答单独带浅色底色；最右侧的 X 按钮退出选择
- 勾选框固定在每轮问题与回答的起点，长内容滚动时不会跑到内容中部
- 点击底部操作栏右侧的 Markdown、HTML 或图片按钮，直接导出对应格式，导出成功后自动退出选择
- 下载文件使用 `dsh-对话标题` 命名，标题中的非法字符会被清理，过长标题截短，无标题时使用日期时间
- HTML 是由当前页面同一份 DOM 与同一套宿主样式表生成的保真归档页：保留哈希类名、级联顺序、主题属性和内联变量，字体、图标与图片内嵌为 data URI，可离线阅读；不包含宿主脚本与可执行节点。资源内嵌失败显示可见占位并计数提示
- 图片由 Host 侧真实 Chromium 渲染同一份归档页并截图，与 HTML 共用同一套样式；无需浏览器授权或共享选择器，可设分辨率
- 整段导出前逐页向上补载完整历史，并展开折叠中段、补全代码高亮后才采集；单轮入口不补载
- Markdown 从会话日志原文生成，保留 Markdown、代码块、表格和工具调用摘要，不做样式还原
- 默认勾选“不展示过程”，只保留提问和最终回答；需要时可在操作栏取消勾选

性能：日常聊天仅保留分享按钮等轻量开销；选择处理与导出只在使用分享功能时启动。

## 快速安装

使用 DSH CLI 把插件加入 Web Profile，然后重启 `dsh web`：

```sh
dsh plugin --profile web add dsh-share
```

## 其他安装方式

安装指定的 GitHub 版本：

```sh
dsh plugin --profile web add github:hellodigua/dsh-share#vX.Y.Z
```

安装本地源码：

```sh
dsh plugin --profile web add /absolute/path/to/dsh-share
```

修改源码后，先运行 `corepack pnpm build`，再使用 `dsh plugin --profile web add --force /absolute/path/to/dsh-share` 刷新插件。

## 开发

项目不依赖本机 DSH checkout 即可安装依赖、运行测试和构建：

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
```

也可以用一条命令执行完整检查：

```sh
corepack pnpm verify
```

`lib/` 是 DSH 直接加载的交付物，需要和源码一起提交。修改 `src/` 后，请重新构建并确认 `lib/` 已同步更新。

发布前使用 `corepack pnpm release:check` 校验 npm 包边界，GitHub → npm 的自动化约定见 [RELEASING.md](https://github.com/hellodigua/dsh-share/blob/main/RELEASING.md)。

## 兼容性

开发基线为 `@deepseek-ai/dsh 0.4.0-alpha.1`，兼容范围由 `engines.dsh: ^0.4.0-alpha.1` 声明，运行时依赖范围为 `^0.4.0-alpha.1`。分享入口使用官方 `conversation.chat.assistant-actions` 和 `conversation.session.header.utilities` 插槽，不扫描或修改按钮栏 DOM。多选模式通过 `data-chat-flow-kind` 等稳定的 `data-*` 属性添加选择框；导出产物复用宿主的 CSS Module 类名与运行时样式表，因此与当前构建绑定，DSH 调整对话结构后可能需要同步适配。

## 已知限制

- 字体、图标和图片内嵌有预算（单资源 8MB、总量 32MB、最多 100 项、整体 30 秒），超限或读取失败会显示可见占位，不会静默跳过。
- 图片导出需要 Host 侧有可用的 Chromium 与其运行库（默认探测 `~/.cache/ms-playwright` 与 `~/.dsh/tools/chromium-libs`，可在 `cordis.patch.yml` 里用 Config 覆盖）；渲染缺失或超时都显式报错。
- 图片与导出的 HTML 在同一台 Host 上由同一引擎渲染，因此两者一致；正文系统字体栈会受 Host 字体环境影响，与用户屏幕那一帧不承诺逐像素一致。
- 超长会话受 Chromium 单边约 32768 设备像素限制，超过时显式失败并提示改用归档页 HTML。
- 归档页复用宿主字体栈，跨机器打开时字形与字宽不可能与用户屏幕逐像素一致。
- 补载的新轮次不会自动加入已手动调整的选择集；会话服务不可用时仅导出当前已加载范围。
- 代码高亮一旦被采集触发，宿主视图不会收回（内容不变，属于单向升级）。

## License

项目使用 [MIT](LICENSE) 许可证。浏览器 bundle 内联依赖的许可证见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。

## 友情链接

已加入 [dshfind.com](https://dshfind.com) DSH 插件超市。
