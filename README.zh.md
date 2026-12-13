# tab-keeper

[English](README.md)

给标签页太多的人用的 Chrome 插件。

<img src="docs/panel.png" alt="tab-keeper 侧边栏，标签页已分成有名字的组" width="300" align="right">

- **按你在做的事分组**，比如一次旅行、一个项目，而不是按网站。用你自己的 ChatGPT 套餐，不需要 API key。
- **把所有窗口合成一个**，并折起分好的组。
- **关掉重复的标签页**，先存档再关。不会把两封 Gmail 邮件当成同一页。
- **搜索**打开的和存档的标签页，支持中文。
- **先存档再关闭**。整组存好、关掉，以后再打开。

组名默认用英文，可以在设置里换语言。高级设置里可以改分组依据、组的大小，也可以写自己的规则，比如“每个客户单独一组”。

点一次 **Group** 就全部做完，点一次撤销就全部复原，包括原来的窗口。除了重复的，关闭标签页前一定先问你。不用 ChatGPT 时，除了按事情分组，其他功能照常可用。

## 安装（macOS 或 Windows，Chrome 126 以上）

需要 [Node.js](https://nodejs.org) 22.18 以上和 [Git](https://git-scm.com)。在终端（Windows 上用“命令提示符”）里运行：

```sh
git clone https://github.com/qshen2022/tab-keeper.git
cd tab-keeper
npm run setup
```

然后打开 `chrome://extensions`，开启**开发者模式**，点**加载已解压的扩展程序**，选 `dist/extension`。点 tab-keeper 图标或按 Cmd+Shift+K（Windows 上是 Ctrl+Shift+K）打开。如果这个快捷键已被别的插件占用，到 `chrome://extensions/shortcuts` 换一个。

`npm run setup` 会在 `~/Library/Application Support/tab-keeper` （Windows 上是 `%LOCALAPPDATA%\tab-keeper`）放一个小程序，并告诉 Chrome 它在哪里：Mac 上加一个文件，Windows 上加一条注册表记录。不需要管理员权限。`npm run remove` 会退出登录并全部删掉。

更新时运行 `git pull`，再运行一次 `npm run setup`。

为什么需要小程序：OpenAI 的登录结果要送回你电脑上的程序，而且登录信息不能存在浏览器里。

## 隐私

按事情分组时，会把标签页标题、网站名和组名发给 OpenAI，从不发送完整网址和页面内容。可以在设置里排除某些网站。详见 [PRIVACY.md](PRIVACY.md)。

## 局限

- 存档只有标题、网址和分组，没有页面内容、填了一半的表单和滚动位置。
- 卸载插件会删掉存档，请先导出。
- 很像的项目有时会混在一起。可以拆细、撤销，或自己写一条规则。目前只用编造的标签页测过，真实标签页更乱。
- 目前只支持 macOS 和 Windows。

与 OpenAI 没有关联，也未获其背书。[MIT](LICENSE)。
