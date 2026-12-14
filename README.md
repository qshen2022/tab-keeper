# tab-keeper

[中文](README.zh.md)

A Chrome extension for people with too many tabs.

<img src="docs/panel.png" alt="The tab-keeper side panel with tabs sorted into named groups" width="300" align="right">

- **Groups tabs by what you are doing**, such as one trip or one project, not by website. Uses your own ChatGPT plan. No API key.
- **Brings all windows into one** and folds the groups. When you switch tabs, only the group you are in stays open, and folded groups show how many tabs they have. You can turn both off in Settings.
- **Closes duplicates**, saving them first. Two Gmail messages never count as the same page.
- **Searches** open and saved tabs together.
- **Saves before closing.** Save a group, close it, and open it again later.

Group names are in English unless you choose another language in Settings. Under Advanced you can change what tabs are grouped by and how big groups are, or write your own rules, such as "keep each client separate".

One click on **Group** does all of this, and one undo puts it all back, including the windows. Apart from duplicates, nothing is closed until you confirm it. Without ChatGPT, everything except grouping by task still works.

## Install

Chrome 126 or later.

1. Add tab-keeper from the [Chrome Web Store](https://chromewebstore.google.com/detail/tab-keeper/mdklnpdkciekgaadhebdjmgnhndkfghc).
2. Click the tab-keeper icon, or press Cmd+Shift+K (Ctrl+Shift+K on Windows). If another extension already uses that shortcut, choose a different one in `chrome://extensions/shortcuts`.
3. To group by what you are doing, install [the helper](#the-helper) and sign in with ChatGPT. Everything else works without it.

## The helper

When you sign in with ChatGPT, OpenAI sends the sign-in to a program on your computer, and sign-in details must not be stored in a browser. So grouping by task needs a small helper, on macOS or Windows.

On a Mac, run this in Terminal:

```sh
curl -fsSL https://github.com/qshen2022/tab-keeper/releases/latest/download/install.sh | sh
```

On Windows, run this in PowerShell:

```powershell
irm https://github.com/qshen2022/tab-keeper/releases/latest/download/install.ps1 | iex
```

**What it does.** It downloads [Node.js](https://nodejs.org) from nodejs.org and the helper from this repository's releases, checks both, and puts them in one folder: `~/Library/Application Support/tab-keeper`, or `%LOCALAPPDATA%\tab-keeper` on Windows. Then it tells Chrome where the helper is, with one file on a Mac or one registry entry on Windows. No admin rights needed. The helper runs only while tab-keeper uses it, and only tab-keeper may start it. You can read the scripts first: [install.sh](scripts/release/install.sh), [install.ps1](scripts/release/install.ps1).

**To update it,** run the same command again.

**To remove it,** which also signs you out:

```sh
curl -fsSL https://github.com/qshen2022/tab-keeper/releases/latest/download/install.sh | sh -s -- --remove
```

```powershell
& ([scriptblock]::Create((irm https://github.com/qshen2022/tab-keeper/releases/latest/download/install.ps1))) -Remove
```

## Privacy

Grouping by task sends tab titles, website names and group names to OpenAI. Full addresses and page contents are never sent. You can leave out websites in Settings. See [PRIVACY.md](PRIVACY.md).

## Limits

- The archive keeps titles, addresses and groups. It does not keep page contents, half-filled forms or scroll position.
- Removing the extension deletes the archive. Export it first.
- Projects that look alike are sometimes mixed. You can split a group, undo, or write a rule. We have only measured this with made-up tabs; real tabs are messier.
- Grouping by task needs macOS or Windows.

## Development

To run your own copy instead of the one in the store, get the code. You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22.18 or later:

```sh
git clone https://github.com/qshen2022/tab-keeper.git
cd tab-keeper
npm install
npm run build
```

Then open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and pick `dist/extension`. Use one copy at a time.

```sh
npm run setup    # install what is needed, build, and install the helper from this folder
npm test         # logic, sign-in and API calls, against a fake OpenAI
npm run e2e      # real Chrome with a throwaway profile and made-up tabs
npm run e2e -- --installed-chrome   # the same in your own Chrome app, still with a throwaway profile
npm run check    # types
npm run remove   # sign out and remove the helper
npm run release  # make the release files and the Chrome Web Store package
```

The first end-to-end run may need `npx playwright install chromium`.

`src/extension` is the extension, `src/host` the helper, and `src/shared` the messages and checks both use.

### How grouping works

1. The extension sends tab titles and website names to the helper, which asks OpenAI. The exact instructions are in [`src/host/prompt.ts`](src/host/prompt.ts).
2. The model gets no tools, because titles are written by strangers. Its answer must match a fixed format, and both the helper and the extension check it.
3. Only then do tabs move. If anything fails, the groups and windows stay as they were.

The helper accepts five requests: status, sign in, sign out, list models and group tabs. It stops when each one is done.

Not affiliated with or endorsed by OpenAI. The ChatGPT logo on the sign-in button belongs to OpenAI. Everything else is [MIT](LICENSE).
