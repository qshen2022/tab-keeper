# tab-keeper

[English](README.md)

给标签页太多的人用的 Chrome 插件。

<img src="docs/panel.png" alt="tab-keeper 侧边栏，标签页已分成有名字的组" width="300" align="right">

- **按你在做的事分组**，比如一次旅行、一个项目，而不是按网站。用你自己的 ChatGPT 套餐，不需要 API key。
- **把所有窗口合成一个**，并折起分好的组。切换标签页时，只有当前这一组展开，其他组自动折起，并在组名后面显示有几个标签页。两样都可以在设置里关掉。
- **关掉重复的标签页**，先存档再关。不会把两封 Gmail 邮件当成同一页。
- **搜索**打开的和存档的标签页，支持中文。
- **先存档再关闭**。整组存好、关掉，以后再打开。

组名默认用英文，可以在设置里换语言。高级设置里可以改分组依据、组的大小，也可以写自己的规则，比如“每个客户单独一组”。

点一次 **Group** 就全部做完，点一次撤销就全部复原，包括原来的窗口。除了重复的，关闭标签页前一定先问你。不用 ChatGPT 时，除了按事情分组，其他功能照常可用。

## 安装

需要 Chrome 126 以上。

1. 从 [Chrome 应用商店](https://chromewebstore.google.com/detail/tab-keeper/mdklnpdkciekgaadhebdjmgnhndkfghc)安装 tab-keeper。
2. 点 tab-keeper 图标，或按 Cmd+Shift+K（Windows 上是 Ctrl+Shift+K）。如果这个快捷键已被别的插件占用，到 `chrome://extensions/shortcuts` 换一个。
3. 想按事情分组，就装[小程序](#小程序)并登录 ChatGPT。其他功能不装也能用。

## 小程序

用 ChatGPT 登录时，OpenAI 会把登录结果送回你电脑上的程序，而且登录信息不能存在浏览器里。所以按事情分组需要一个小程序，支持 macOS 和 Windows。

Mac 上，在“终端”里运行：

```sh
curl -fsSL https://github.com/qshen2022/tab-keeper/releases/latest/download/install.sh | sh
```

Windows 上，在 PowerShell 里运行：

```powershell
irm https://github.com/qshen2022/tab-keeper/releases/latest/download/install.ps1 | iex
```

**它做了什么。** 从 nodejs.org 下载 [Node.js](https://nodejs.org)，从本仓库的发布页下载小程序，核对无误后放进同一个文件夹：`~/Library/Application Support/tab-keeper`，Windows 上是 `%LOCALAPPDATA%\tab-keeper`。然后告诉 Chrome 小程序在哪里：Mac 上加一个文件，Windows 上加一条注册表记录。不需要管理员权限。小程序只在 tab-keeper 用到时运行，也只有 tab-keeper 能启动它。可以先看脚本：[install.sh](scripts/release/install.sh)、[install.ps1](scripts/release/install.ps1)。

**更新：** 再运行一次同样的命令。

**删除**（同时退出登录）：

```sh
curl -fsSL https://github.com/qshen2022/tab-keeper/releases/latest/download/install.sh | sh -s -- --remove
```

```powershell
& ([scriptblock]::Create((irm https://github.com/qshen2022/tab-keeper/releases/latest/download/install.ps1))) -Remove
```

## 隐私

按事情分组时，会把标签页标题、网站名和组名发给 OpenAI，从不发送完整网址和页面内容。可以在设置里排除某些网站。详见 [PRIVACY.md](PRIVACY.md)。

## 局限

- 存档只有标题、网址和分组，没有页面内容、填了一半的表单和滚动位置。
- 卸载插件会删掉存档，请先导出。
- 很像的项目有时会混在一起。可以拆细、撤销，或自己写一条规则。目前只用编造的标签页测过，真实标签页更乱。
- 按事情分组只支持 macOS 和 Windows。

## 运行自己的版本

不用商店版也可以下载代码自己构建。需要 [Git](https://git-scm.com) 和 [Node.js](https://nodejs.org) 22.18 以上：

```sh
git clone https://github.com/qshen2022/tab-keeper.git
cd tab-keeper
npm install
npm run build
```

然后打开 `chrome://extensions`，开启**开发者模式**，点**加载已解压的扩展程序**，选 `dist/extension`。两个版本不要同时开着。

与 OpenAI 没有关联，也未获其背书。登录按钮上的 ChatGPT 标志属于 OpenAI，其余部分以 [MIT](LICENSE) 许可开源。
