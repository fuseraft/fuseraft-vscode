# fuseraft for VS Code

[![Star fuseraft-cli on GitHub](https://img.shields.io/github/stars/fuseraft/fuseraft-cli?style=social&label=Star%20fuseraft-cli)](https://github.com/fuseraft/fuseraft-cli)

![fuseraft banner](media/fuseraft-banner.png)

An open-source coding agent for VS Code that works with any model, built on [fuseraft](https://github.com/fuseraft/fuseraft-cli). It reads and edits your code, runs commands with your approval, and remembers what it learns across chats.

[⭐ Star on GitHub](https://github.com/fuseraft/fuseraft-cli) · [Docs](https://fuseraft.ai/fuseraft-cli/) · [Report an issue](https://github.com/fuseraft/fuseraft-vscode/issues)

![fuseraft in VS Code: the agent's edit to invoice.py open as a diff on the left, and the chat on the right waiting for approval with Allow, Always and Deny](docs/images/chat.png)

## Getting started

1. **Install this extension.**
2. **Install the fuseraft CLI.** The extension runs on it. If it isn't on your `PATH`, a notification offers to install it: **Install** runs the official installer in a terminal (`curl … | bash` on Linux and macOS, PowerShell on Windows), then **Check again** picks it up. If it's installed somewhere else, use **Set Binary Path**.
3. **Pick a provider.** Once the CLI is found, the setup wizard opens. Choose a provider (Anthropic, OpenAI, xAI, Google, Mistral, DeepSeek, Ollama, or a custom endpoint), enter your API key, pick a model, and **Test** the connection. **Save** stores the key in your OS keychain, not in a file, and fuseraft CLI 1.17.0 or later keeps each provider's key for that provider's server only. Run **fuseraft: Configure fuseraft** to change any of it later.
4. **Start chatting.** Click **fuseraft** in the status bar, or **+** in the Chats view of the fuseraft sidebar.

![The setup screen: fuseraft CLI 1.60.0 installed, Anthropic selected, an API key field with a Get a key link, and claude-sonnet-5-5 picked from the model list](docs/images/setup.png)

## The chat panel

It works like the CLI's full-screen REPL.

**Following a turn**
- The model's thinking streams in dimmed under `∴` and folds to one line when it moves on.
- Each tool call is a line that counts up while it runs and turns ✓ or ✗ with how long it took; a sub-agent's calls are nested under it. Changed files show as `✎ path +added -removed`, and clicking one opens it.
- Click a tool line for its arguments and output, or press **Ctrl+O** to page through recent tool output, thinking and shell output in full.
- The status line shows the model, the turn, how full the context is (yellow as auto-compaction nears), the tokens the session has used and how many came from the provider's cache, whether approvals are on (`hitl`) or off (`yolo`), how many tools the model has, and a timer.

**Starting a chat**
- A new chat offers places to start from what's open: explaining the file you're in, reviewing your uncommitted changes, or continuing your last chat in this workspace. Clicking one fills in the prompt for you to edit; **Continue** resumes that chat in the same panel.
- Below them, a line shows where the agent may work (the folder it's sandboxed to, or a warning when `repl.yolo` turns the sandbox off), and whether `repl.sandbox` runs its shell commands in a container.

![A new chat beside invoice.py offering Explain billing/invoice.py, Review my uncommitted changes (2 files changed) and Continue "Fix invoice rounding bug with Decimal", above "Sandboxed to billing"](docs/images/start.png)

**Working with your code**
- Select code and press **Ctrl+Shift+Alt+A** (**Cmd+Shift+Alt+A** on macOS), or right-click and choose **fuseraft: Add to Chat**. The selected code goes into your message, so the agent doesn't have to read the file. With nothing selected, the whole file is attached.
- On an error or warning, open the quick fixes (the light bulb, or **Ctrl+.**) and choose **Fix with fuseraft**. The problem goes in the prompt and the code around it is attached, ready to send.
- Right-click files or folders in the Explorer, or an editor tab, and choose **fuseraft: Add File to Chat**. You can also hold **Shift** and drop them on the panel.
- The file you're working in shows as a chip above the prompt and is named with each message, along with any lines you've selected, so you can ask about "this function" without attaching anything. Click the chip to turn this off or on.
- File paths in replies, like `src/app.ts:42`, are links that open the file at that line.
- Code blocks in replies can be inserted at your cursor (replacing the selection), opened in a new editor, or copied.
- **Ctrl+Shift+Alt+F** (**Cmd+Shift+Alt+F**) opens the chat. Press it in the chat to go back to your file.
- Open as many chats as you like, each in its own tab with its own conversation: **New Chat** (**+** in a chat's title bar or the Chats view) opens another beside the ones you have. Add to Chat, Fix with fuseraft and the sidebar's commands go to the chat you used last.
- Chats that are open when VS Code closes or reloads are resumed when it comes back.

![Lines 23-26 of invoice.py selected and added to the chat as an invoice.py:23-26 chip, next to two attached screenshots shown as thumbnails, with a question typed in the prompt](docs/images/attachments.png)

**Talking to it**
- Type while it works. **Send** holds a message as a chip above the prompt until the work is done. The chip's send arrow (or Ctrl+Enter instead of Enter) hands it to the model at its next call without stopping anything: after its current tool calls, or as the next turn of a `/goal` run starts. its pencil takes it back into the prompt, and **✕** drops it. `/title` and `/hitl on|off` apply at once, even between the turns of a `/goal` run; other `/commands`, `!commands` and `$skills` wait as a chip. Stopping the turn drops the chips.
- Completions for `/commands`, `$skills` and `@paths`. An `@path` attaches the file (git-ignored files and `.env` aren't offered). A skill added during the chat, in the project or your skills folder, is offered from the next message on (CLI 1.50.0 or later).
- Paste a screenshot, or attach images with the paperclip. Each image shows a thumbnail above the prompt; click it to see the image full size. A paste longer than 10 lines or 2,000 characters shows as `[pasted #1 · 40 lines]` and is sent in full (Ctrl+O shows it).
- **↑/↓** walk your history, **Ctrl+R** searches it.
- **Ctrl+G** opens the draft in an editor tab beside the panel; each save puts it back in the prompt.
- `!git status` runs a command yourself: unsandboxed, streamed into the panel, never shown to the model.
- Switch models from the header without losing the conversation.
- When the model keeps a to-do list, it's pinned above the prompt as a checklist, and folds to its count once it's all done (CLI 1.50.0 or later).

**Staying in control**
- With HITL on (the default), shell commands, file writes and other changes ask first, above the prompt; file writes open a real diff. Answer with **y**/**n**, or Esc to deny.
- Click `hitl` in the status line to let tool calls run without asking; it turns to `yolo`. Click it again to have them ask first. This works mid-turn too, and the chat stays sandboxed to its folder either way.
- Click the tools count in the status line to choose what the model can use: a switch for each category (Shell, Git, an MCP server, …) and, inside it, for each tool, so you can keep Git but turn off `git_commit`. Optional tools such as Http turn on here too. **Save as default** makes new chats start the same way; **Reset** goes back to the defaults.

  ![The tools menu over a chat: the orders MCP server expanded, with lookup_order on and list_tickets switched off, and 45 of 98 tools on](docs/images/tools.png)
- **Stop** or **Ctrl+C** interrupts a turn; press again to kill commands it's stuck on.
- You get a notification when a reply finishes or an approval or question is waiting while you're elsewhere.
- The **fuseraft** item in the status bar follows the chat you used last, or one that's waiting on you, with **(+1)** and so on for the other open chats: the model and how full its context is, a spinner while it works, and a highlighted **approval needed** or **question for you** when it's waiting on you. Click it to go to the chat.

**Keys:** **Enter** sends, **Shift+Enter** or **Alt+Enter** adds a line, **PgUp/PgDn** scroll, **Alt+↑/↓** jump between the messages you sent, **Ctrl+End** follows new output again, **Ctrl+F** searches the conversation, **F2** renames the chat. `/copy` puts the last reply on the clipboard.

## The sidebar

**Chats:** your chats in this workspace, newest first; the open ones are marked **open**. Click one to go to its tab, or to resume it in a new tab if it isn't open; its last few turns are replayed. Each chat is named from its first prompt and reply once the reply arrives (`fuseraft settings set repl.autoTitle false` turns that off). Rename one with **F2**, the right-click menu, or `/title <name>` in the chat; an empty name goes back to the generated one. **Export to Markdown…** on the right-click menu saves a chat to read or share: your messages, and each reply with every tool call it made, its arguments and the start of what it returned (a fuseraft CLI too old to export gives the tools' names only).

**Memory:** what the agent has remembered from your chats, grouped by type. Click an entry to open it; right-click to delete one or all.

**Skills:** reusable instructions the agent can load when it needs them. Click one to open its `SKILL.md`; **+** adds one, right-click removes it.

**MCP Servers:** the MCP servers every new chat connects, with each one's URL or command. **+** runs `/mcp add` in the chat, which asks for the details. Each server's buttons and right-click menu run the chat's own `/mcp` commands for it: **Reconnect**, **Remove**, **Log In** and **Log Out** for an OAuth server, and **Show Server Log** for one that runs as a command. A server listed as *provided by the launcher* comes from `FUSERAFT_MCP_SERVERS` in the environment VS Code was started with. It can be reconnected here, but not removed.

![The fuseraft sidebar: two chats, two memories (money_math and test_command), two skills (release-notes and sql-review), and two MCP servers, orders and linear, which is off](docs/images/sidebar.png)

Chats, memories, skills and MCP servers live in the fuseraft home directory, `~/.fuseraft` by default.

Bots are managed in [fuseraft web](https://fuseraft.ai/fuseraft-web/guides/bots/), or with `fuseraft bot` in a terminal.

## Commands

| Command | Description |
|---------|-------------|
| `fuseraft: Open Chat` | Show the chat that's waiting on you or the one you used last, or start one |
| `fuseraft: New Chat` | Open a new chat in a tab of its own, beside the open ones |
| `fuseraft: Resume Chat` | Pick any saved chat and resume it |
| `fuseraft: Add to Chat` | Add the editor's selection (or its file) to the message you're writing |
| `fuseraft: Refresh Chats` / `Refresh Memory` / `Refresh Skills` / `Refresh MCP Servers` | Reload a sidebar view |
| `fuseraft: Delete Memory` / `Delete All Memories` | Delete one memory entry, or all of them |
| `fuseraft: Add Skill` / `Remove Skill` | Add a skill from a folder or a git repository (CLI 1.50.0 or later), or remove one |
| `fuseraft: Add MCP Server` / `Remove MCP Server` | Add an MCP server through the chat, or remove a saved one |
| `fuseraft: Configure fuseraft` | Change your provider, model or API key |
| `fuseraft: Settings` | Edit the CLI's settings: sampling, memory and sub-agent models, chat limits, timeouts, the tools new chats start with, and more (CLI 1.23.0+) |
| `fuseraft: Install CLI` / `Update CLI` | Install the CLI, or update it to the latest release, in a terminal |
| `fuseraft: Remove CLI` | Delete the CLI the extension runs (after asking), so you can install the latest one. Useful when it's at a custom path that **Update CLI** can't replace. Your chats, settings and keys are kept. Also a **Remove** link in **Configure fuseraft** |
| `fuseraft: Uninstall fuseraft…` | Remove the CLI, or the CLI and all its data (chats, settings, memory, skills, saved API keys and MCP sign-ins), then optionally this extension. Runs `fuseraft uninstall` in a terminal, which lists everything first and asks before removing anything. Also in the **Chats** view's **…** menu |
| `fuseraft: Set Binary Path` | Point at a fuseraft binary that isn't on your `PATH` |
| `fuseraft: Set Home Directory` | Use a fuseraft home other than `~/.fuseraft` |

Rename Chat, Export to Markdown and Delete Chat are on a chat's right-click menu; Fix with fuseraft is a quick fix on errors and warnings. Multi-agent orchestration (`fuseraft run`) lives in the CLI; run it from a terminal.

## Settings

| Setting | Default | Description |
|---------|---------|-------------|
| `fuseraft.binaryPath` | `fuseraft` | Path to the fuseraft binary |
| `fuseraft.homeDir` | _(blank)_ | fuseraft home directory (`~/.fuseraft` when blank); same as the CLI's `FUSERAFT_HOME` |
| `fuseraft.notifications` | `true` | Notify when a reply finishes, or an approval or question waits, while you're away from the panel |
| `fuseraft.includeActiveFile` | `true` | Name the file you're working in (and your selected lines) with each message |

Everything else (model, sampling, chat limits, MCP servers, the tools new chats start with) is the CLI's own configuration, shared with `fuseraft` in a terminal. **fuseraft: Settings** edits it in a panel. The list of sections at the left jumps to one and shows how many settings each holds; search and **Changed only** narrow both the page and the list. In a narrow panel, the list is a dropdown beside the search.

![fuseraft settings: the sections listed at the left with their counts, Model and provider highlighted, beside the search field and the provider settings](docs/images/settings.png)

## Requirements

- VS Code 1.85 or later
- The fuseraft CLI (the extension can install it). Use a current release: an older CLI still works, but the panel shows less (no thinking, tool lines, status line, mid-turn messages or generated titles).

## Support fuseraft

fuseraft is free, open source and built in the open. This extension is a window onto the [fuseraft CLI](https://github.com/fuseraft/fuseraft-cli), where the agent itself lives. If it's useful to you, **[a ⭐ on fuseraft-cli](https://github.com/fuseraft/fuseraft-cli)** is the easiest way to help other people find it. Bug reports and ideas are welcome on [this repo](https://github.com/fuseraft/fuseraft-vscode/issues) or [the CLI's](https://github.com/fuseraft/fuseraft-cli/issues).

## Development

```bash
npm install && npm run compile
```

Press `F5` to launch an Extension Development Host. To package: `npx vsce package`.

## License

MIT
