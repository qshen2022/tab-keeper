# Privacy / 隐私

tab-keeper has no server, no analytics and no ads. Its authors receive nothing.

**What is sent, and to whom.** Only to OpenAI, and only when you group or split tabs, or after you turn on automatic placing:

- when you group: titles and website names of the tabs in all your windows, except pinned tabs, tabs in groups you made yourself, and websites you left out;
- when you split a group: the same for the tabs in that group;
- when new tabs are placed automatically: the same for ungrouped tabs, plus the names of the groups tab-keeper made and the titles and website names of up to eight tabs from each.
- in each case: the grouping rules you wrote in Settings, if any.

Grouping by website sends nothing.

For pages served by your own computer (`localhost`), the port number is sent too.

Titles can be private, such as email subjects. Websites you leave out in Settings are never sent. Full addresses, page contents, files, Chrome's own pages, pinned tabs and incognito tabs are never sent.

OpenAI handles this under [its own terms](https://openai.com/policies/terms-of-use/). On personal ChatGPT accounts it may use content to improve its models unless you turn that off in ChatGPT's settings.

**What stays on your computer.** Saved tabs, settings, and the addresses of tabs you took out of a group are in Chrome's storage for this extension. Your ChatGPT email and sign-in tokens are in `~/Library/Application Support/tab-keeper/sign-in.json` (on Windows, `%LOCALAPPDATA%\tab-keeper\sign-in.json`), where other ordinary user accounts cannot read it. The extension never sees the tokens.

**Deleting it.** Delete saved tabs in the Saved view. Removing the extension deletes everything it stored. [Removing the helper](README.md#the-helper) signs you out and deletes the sign-in file. You can also disconnect tab-keeper in ChatGPT's settings.

**Limits on use.** Tab titles and website names are used only to group your tabs. They are not sold, not used for ads, and not read by the authors, who never receive them. The use of information received from Chrome APIs follows the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements.

**Questions.** Open an issue at https://github.com/qshen2022/tab-keeper/issues

---

tab-keeper 没有服务器、统计或广告，作者收不到任何数据。

**发什么、发给谁。** 只发给 OpenAI，而且只在你点分组或拆细时，或你开启自动安置之后：

- 分组时：所有窗口里标签页的标题和网站名。固定的、在你自己建的组里的，以及你排除的网站除外；
- 拆细时：那一组标签页的标题和网站名；
- 自动安置时：未分组标签页的标题和网站名，加上 tab-keeper 建的组的名字，以及每组最多八个标签页的标题和网站名。
- 以上每种情况：你在设置里写的分组规则（如果有）。

按网站分组不发送任何内容。

你自己电脑上的网页（`localhost`）还会带上端口号。

标题可能含隐私，比如邮件主题。你在设置里排除的网站永远不会发出去。完整网址、页面内容、本机文件、Chrome 自己的页面、固定的标签页和无痕窗口都不会发送。

OpenAI 按[它的条款](https://openai.com/policies/terms-of-use/)处理这些内容。个人 ChatGPT 账号的内容可能被用来改进模型，你可以在 ChatGPT 设置里关闭。

**留在你电脑上的。** 存档、设置，以及你从组里拿出来的标签页网址，存在 Chrome 给这个插件的空间里。ChatGPT 邮箱和登录令牌存在 `~/Library/Application Support/tab-keeper/sign-in.json`（Windows 上是 `%LOCALAPPDATA%\tab-keeper\sign-in.json`），其他普通账户读不到，插件看不到令牌。

**怎么删除。** 在"存档"里删除单个或整组。卸载插件会删掉它存的全部内容。[删除小程序](README.zh.md#小程序)会退出登录并删掉登录文件。也可以在 ChatGPT 设置里断开 tab-keeper。

**用途限制。** 标签页标题和网站名只用来给你的标签页分组，不出售、不用于广告，作者也收不到、看不到。对从 Chrome 接口得到的信息的使用，遵守 [Chrome 应用商店用户数据政策](https://developer.chrome.com/docs/webstore/program-policies/policies)，包括其中的 Limited Use 要求。

**有问题：** 在 https://github.com/qshen2022/tab-keeper/issues 提出。
