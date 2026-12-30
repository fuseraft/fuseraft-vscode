# Changelog

## 0.27.0 — 2026-12-30

### New
- Open several chats at once, each in its own tab with its own conversation. **New Chat**, or **+** in a chat tab's title bar, opens another beside the ones you have instead of replacing the open chat.
  - The Chats list marks open chats. Choosing one goes to its tab, or resumes it in a new tab; a chat never runs in two tabs at once.
  - **Add to Chat**, **Fix with fuseraft**, the MCP actions and **F2** go to the chat you used last. **Open Chat** and the status bar go to a chat waiting on your approval or answer first, and the status bar shows **(+1)** and so on for the others.
  - Notifications name their chat when more than one is open.
  - Every open chat comes back after VS Code reloads or restarts its extensions, not just the last one.
- **fuseraft: Settings** lists its sections: down the left in a wide panel, each with how many settings it holds, and as a dropdown beside the search in a narrow one. Choosing a section jumps to it, the section you're reading is highlighted, and search and **Changed only** narrow the list along with the page.

### Changed
- The Settings panel shows its file as `~/.fuseraft/settings.json` instead of the full path, as VS Code shows paths under your home folder.
- The README's Settings screenshot shows the panel from the top.

## 0.26.0 — 2026-12-29

### New
- Attached images show a thumbnail in their chip above the prompt: pasted screenshots, and image files added with the paperclip, dropped on the chat or sent with **Add File to Chat**. Click a thumbnail to see the image full size; Escape or a click closes it. Only files attached in that chat are previewed, up to 10 MB.
- The README has screenshots of each part of the extension: the chat, starting a chat, attachments, the tools menu, the sidebar, setup and Settings.

### Fixed
- In a narrow chat panel, the status line lost the model name and cut off its end. The shortcut hints now give way first, then the token count, and the model name shortens last.
- In a narrow chat panel, the approval bar squeezed what it was asking about (a commit message, say) into a thin column. Its buttons now move below the details when they don't fit.
- The setup screen suggested models that are retired or outdated for every provider, such as `gpt-4o`, `gemini-2.0-flash` and `deepseek-chat`. It now suggests each provider's current models, and the Mistral and DeepSeek choices no longer name Codestral and "reasoner".
- The extension package is about half the size: the README's screenshots are no longer bundled in it.

## 0.25.0 — 2026-12-24

### New
- The chat's status line shows what the chat has cost at list prices, next to the tokens, as the terminal does. It needs fuseraft CLI 1.54.0, which sends the cost; with an older CLI, or a model without a price, nothing is shown.
- Slash-command completion knows fuseraft CLI 1.54.0's new commands, `/diff`, `/review`, `/init`, `/cost`, `/style`, `/tasks` and `/apply`, and the older ones it was missing: `/approvals`, `/copy`, `/dock`, `/replay`, `/run`, `/sandbox`, `/skills`, `/theme` and `/title`. `/style` and `/tasks` complete their options too.

### Recommended CLI
- fuseraft CLI 1.54.0. Everything else works with an older CLI.

## 0.24.0 — 2026-12-21

### New
- In the **MCP** view, saved servers have **Turn On** and **Turn Off**. With a chat open, the chat connects or stops the server at once; otherwise new chats pick up the change. A server that's off is shown as *off*.
- The **Settings** panel has Goals, Instructions, Shell commands and MCP servers sections, for the settings fuseraft CLI 1.52.0 adds: `/goal` limits, which instruction files are read, which environment variables shell commands get, and each saved MCP server's on/off switch, tool lists and timeouts.

### Fixed
- **Delete Chat** left the chat's event log on disk, with every message and tool result in it. It now deletes the log, the chat's tool output and any images no other chat uses.

### Recommended CLI
- fuseraft CLI 1.52.0. With an older CLI, **Delete Chat** deletes only the saved chat as before, and MCP servers can be turned on or off only from an open chat.

## 0.23.1 — 2026-12-19

### Fixed
- In the to-do checklist, a finished step's ✓ was crossed out with its text, and the mark for the step in progress could be tiny in some fonts. The marks are now drawn the same in every font, and only the text is struck through.

## 0.23.0 — 2026-12-19

### New
- When the model keeps a to-do list, it's pinned above the prompt as a checklist that updates as it works, and folds to its count once everything is done.
- **Add Skill** can install a skill from a git repository: give the URL, and optionally the skill's folder in the repository and a branch or tag.
- A skill added while a chat is open, in the project or your skills folder, is offered by `$` completion from your next message on. The chat says so with a line such as *Skills: new triage*.

### Fixed
- One-line notices from the CLI were never shown in the panel.
- `$` completion offered only skills in the global skills folder, not the project's `.fuseraft/skills` or `.agents/skills`, nor `~/.agents/skills`.

### Recommended CLI
- fuseraft CLI 1.50.0. Older CLIs send no to-do lists or skill notices, and can't install a skill from git.

## 0.22.0 — 2026-12-16

### Fixed
- **New Chat** could open a second setup page, still showing Anthropic, after you'd saved your provider in the first. Setup opens once, and an open setup page shows the provider you saved elsewhere.
- **Update CLI** on Windows failed with a CLI older than 1.9.0 (*Release asset '…win-x64.tar.gz' not found*): those can't update themselves. It runs the installer for them instead, then uses the new CLI.
- After picking a `$skill` or `/command` in the prompt, what you typed landed beside the caret instead of at it. The highlighted name was drawn wider than the text under it.
- A chat could stop responding if the CLI wrote enough to its error output. That output is now in the **fuseraft** output channel, and a chat whose CLI stops before it starts shows why.
- **Update CLI**, **Delete Memory**, **Add Skill** and **Remove Skill** failed when the CLI's path had a space in it, and **Uninstall** could fail in PowerShell. Commands are written for the terminal's shell.
- A CLI that was slow to answer was taken for one too old to change settings here.

### Recommended CLI
- fuseraft CLI 1.48.0. Its `fuseraft update` no longer gives up on a slow download after 100 seconds, and a chat that can't resume its session says so in the panel.

### Removed
- The **Bots** view and its commands (**New Bot**, **Chat with Bot**, **Wake Bot…**, **Run Bot Triggers** and the rest). Manage bots in [fuseraft web](https://fuseraft.ai/fuseraft-web/guides/bots/), which also runs their triggers, or with `fuseraft bot` in a terminal. A bot chat tab left open from an earlier version is closed when the window reloads.

## 0.20.0 — 2026-12-07

### Bots
- A crew line at the top of the Bots view says which machine runs the project's shared bots, with **Run the Crew Here** and **Hand Off the Crew**. See [Crews across machines](https://fuseraft.ai/fuseraft-cli/bots/#crews-across-machines).
- Personal bots say so in their summary.
- The bot hover and the **Enable Bot…** review list the bot's `approvals.ask` rules (a person approves every time), with who may approve each, and its `approvals.deny` rules (refused outright).

### Recommended CLI
- fuseraft CLI 1.41.0. With 1.40.0 there's no crew line and no ask, deny or approver lists.

## 0.19.0 — 2026-12-06

### Bots
- A **Bots** view in the sidebar lists the workspace's [bots](https://fuseraft.ai/fuseraft-cli/bots/): what each is doing (awake, in a chat, paused), how its last wake went, and how many things it's waiting on you for. Hover for its goal, triggers, tools, approvals and budget.
- Expand a bot to answer its inbox: **Approve Once**, **Approve Always** (adds the rule the CLI suggests), **Deny…** with a reason, or **Answer…** a question. Each offers to wake the bot so it hears the answer now.
- **Chat with Bot** opens the chat panel as the bot, in its own session, with you there to approve. The tab says `bot · <name>`, and a window reload keeps it a bot chat.
- **Wake Bot…** runs one wake with an optional message and shows the outcome when it's done; **Show Bot Log** opens its recent wakes and reports. Also **Send Bot a Message…**, **Open Bot Notes**, **Open Bot File**, **Pause**/**Resume** and **Remove Bot…**.
- **New Bot** asks for its name, purpose, goal, tools and what wakes it, then opens its file. **Run Bot Triggers** starts `fuseraft bot tick --watch` in a terminal.
- A bot you didn't create here, or whose model, tools, approvals, triggers, workspace or budget changed, shows as **not enabled** or **changed: enable again**, and nothing wakes it. **Enable Bot…** shows what it may do and enables it once you confirm.
- The hover shows tokens used today against the bot's budget. A bot's conversation is kept out of **Chats**, where resuming it would run it without its bot.
- A bot's inbox, notes and runs are in your fuseraft home, so enable it on one machine only. See [One ticker per bot](https://fuseraft.ai/fuseraft-cli/bots/#one-ticker-per-bot).

### Recommended CLI
- fuseraft CLI 1.40.0, for bots. With an older CLI, the Bots view says to update.

## 0.18.0 — 2026-12-06

### Approvals
- An approval offers **Always** and **Never** when the CLI does, with what each would cover (`commands using git (saved for this directory)`); the keys are `a` and `v`. "Never" blocks that kind of call from then on, without asking, even with approvals off. `/approvals` lists both.
- With an approval policy set (`/hitl smart`, `/hitl policy <rule>`, or the `repl.approvalPolicy` setting), calls the policy allows run without asking, and an approval shows why the policy asked.

### Shell in a container
- When `repl.sandbox` is `container`, the line under the new-chat starters says the agent's shell commands run in a container. See [Shell in a Container](https://fuseraft.ai/fuseraft-cli/shell-container/).

### Recommended CLI
- fuseraft CLI 1.39.0, for Always, Never, the policy's reason and the shell container. With an older CLI, approvals offer Allow and Deny only, as before.

## 0.17.0 — 2026-12-02

### Export
- **Export to Markdown…** now saves the same transcript the CLI's `/save` writes: your messages, and each reply with every tool call it made, its arguments, whether it succeeded, and the start of what it returned. Text the chat panel sent with a message (the open file, referenced files, selected code) is shown after it, labelled. The CLI writes it (`fuseraft sessions --export`), so exports from VS Code, the CLI and fuseraft-web read the same.

### Recommended CLI
- fuseraft CLI 1.37.0, for the export above. With an older CLI, **Export to Markdown…** saves the panel's own summary as before: your messages and replies, with the names of the tools used.

## 0.16.0 — 2026-11-22

### Uninstall
- **fuseraft: Uninstall fuseraft…**, in the Command Palette and the **Chats** view's **…** menu, removes the fuseraft CLI, or the CLI and all its data: chats, settings, memory, skills, and the API keys and MCP sign-ins it saved in your OS keychain. It closes the open chat, then runs `fuseraft uninstall` in a terminal, which lists everything first and asks before removing anything. Project `.fuseraft/` folders are always kept. Once it's done, it offers to uninstall this extension too.

### Recommended CLI
- Uninstall needs fuseraft CLI 1.32.0. With an older CLI, the command offers to update it first.

## 0.15.0 — 2026-11-20

### Security
- Images in replies are no longer loaded. A reply that named a remote image made the chat panel fetch it straight away, and the image's address could carry whatever the model had been steered into putting there, for example by instructions hidden in a file it read. Images now show as an **Image:** link that you can choose to open, and the chat panel's page only loads the extension's own files.

### Settings
- **Context budget**, when empty, now says it follows the model's input limit: from CLI 1.29.0 the budget comes from the model's provider rather than an estimate from its name.

### Recommended CLI
- fuseraft CLI 1.29.0, for the context budget above and `fuseraft log cache`. Run **fuseraft: Update CLI** to get it.

## 0.14.0 — 2026-11-15

### Tools
- Click the tools count in the chat's status line to choose what the model can use: a switch for each category (Shell, Git, an MCP server, …) and, inside it, for each tool, so you can keep Git but turn off `git_commit`. Optional tools such as Http turn on here too. **Save as default** makes new chats start the same way, and **Reset** goes back. Under safe mode, Shell, Git and Http are locked with a badge.
- **fuseraft: Settings** has a **Tools** section with the same switches for the tools new chats start with.

### Chats
- `/clear` starts a new chat: the panel shows the new-chat screen, and **Continue** on it reopens the chat you just left, which stays in the Chats list. It used to empty the panel's history in place, and the old conversation was lost on the next save.
- A chat compacted before it got a title is listed by the first thing you asked, not by "[Compacted context from previous session] # Handoff: …". **Export to Markdown** puts the summary under *Earlier in this chat (summarized)* instead of under *You*.

### Recommended CLI
- These need fuseraft CLI 1.27.0. Run **fuseraft: Update CLI** to get it.

## 0.13.0 — 2026-11-14

### Chats
- The chat's status line shows whether approvals are on (`hitl`) or off (`yolo`), and clicking it switches them, mid-turn too. With approvals off, tool calls run without asking. The chat stays sandboxed to its folder unless `repl.yolo` is on.

### Setup
- **fuseraft: Remove CLI** (also in the Chats view's **…** menu, and a **Remove** link in **Configure fuseraft**) deletes the CLI the extension runs, after asking, so you can install the latest release. A CLI at a custom `fuseraft.binaryPath` couldn't be replaced by **Update CLI**; now it can be removed and reinstalled in a couple of clicks. A custom `binaryPath` is cleared, and your chats, settings and keys are kept.

### Recommended CLI
- fuseraft CLI 1.26.0 fixes Claude replies that make several tool calls at once: all but the last were dropped, so an agent could "forget" a patch it had just made. Run **fuseraft: Update CLI** to get it.

## 0.12.0 — 2026-11-12

### MCP Servers
- A new **MCP Servers** view in the fuseraft sidebar lists the servers every new chat connects. **+** adds one with `/mcp add` in the chat. Each server's buttons and right-click menu reconnect it, remove it, log in to or out of an OAuth server, or show a command server's log. Servers that the program which launched VS Code provides in `FUSERAFT_MCP_SERVERS` are marked *provided by the launcher*. The view needs fuseraft CLI 1.24.0 or later to remove a saved server that didn't connect, and to show or reconnect launcher-provided servers.

## 0.11.0 — 2026-11-09

### Setup
- After **Install CLI**, fuseraft notices the new CLI on its own, even when its first launch is slow (as with a virus scan of a new download), so the Chats menu switches to **Update CLI** and **Configure fuseraft** shows it installed without clicking **Check again**. The install also has up to 10 minutes to download, up from 2.
- Choosing **Install** on the "fuseraft CLI not found" message no longer brings that message straight back while the install runs.

### Settings
- **fuseraft: Settings** (also in the Chats view's **…** menu) edits the CLI's own settings: temperature and the other sampling defaults, the memory and sub-agent models, chat limits, timeouts, telemetry and the rest of `fuseraft settings`, grouped and searchable, with each one's description, default and allowed range. A change is checked and saved by the CLI as you leave the field, and the panel reloads when the file changes elsewhere. Needs fuseraft CLI 1.23.0 or later.

## 0.10.0 — 2026-11-08

### Chats
- When the fuseraft CLI isn't installed, the Chats view's **…** menu offers **Install CLI** in place of **Update CLI**, which can't run without it. It switches back once the CLI is found.

### Chat
- With fuseraft CLI 1.22.0 or later, `/mcp add` asks for the server's name, command, URL and other details in the panel's question bar instead of ending the chat.

## 0.9.1 — 2026-11-06

### Chat
- **Open REPL** is now **Open Chat**, and the panel, the resume picker and messages say "chat" instead of "REPL", as the Chats view already does. The command ID (`fuseraft.repl`) is unchanged, so keybindings keep working.

## 0.9.0 — 2026-11-05

### Chat
- While fuseraft works, **Send** holds a message as a chip above the prompt until the work is done. The chip's send arrow (or Ctrl+Enter) hands it to the model at its next call, after its current tool calls or as the next turn of a `/goal` run starts, without stopping anything; its pencil takes it back into the prompt.
- The panel no longer treats the end of each `/goal` turn as the end of the run, so `/hitl on|off` and `/title` apply at once for the whole run instead of being sent as ordinary input.

## 0.8.2 — 2026-11-04

### New chat
- The logo, starters and sandbox note sit centered in the panel instead of pressed against the prompt under empty space.
- Starter cards (Continue, Explain, Review) stay at most 560px wide, so a wide panel no longer stretches them edge to edge.

## 0.8.1 — 2026-11-04

### Chat
- The chat column is wider in a wide panel: messages and the prompt now go up to 960px instead of 680px.

## 0.8.0 — 2026-11-04

### Setup
- Redesigned setup screen: numbered steps (CLI, provider, API key, model), provider tiles instead of a dropdown, and a footer with Test and Save that stays in view.
- The API key comes before the model, since loading the model list needs it. Show/Hide, a **Get a key** link for each provider, and a note instead of a key field for Ollama.
- The model list refreshes from the provider with one button and says where its models came from.
- A missing CLI locks the other steps behind a single **Install the CLI** button.

### Fixes
- Test and Load models no longer send a saved key to a different provider or server than the one it was saved for. With fuseraft CLI 1.17.0 or later, a key is looked up for the server you're testing.
- A model list loaded for one provider no longer shows up under another after the screen refreshes.
- A refused connection says why ("Nothing answered at http://localhost:11434/v1. Is the server running?") instead of showing an empty error.
- The CLI version shows as `1.16.0` instead of the full build string.

## 0.7.0 — 2026-11-02

### First run
- With no model configured, New Chat, Open REPL, Add to Chat and the status bar button open setup instead of a chat you can't type in.
- If the CLI exits before the chat is ready (missing API key, CLI not installed), the panel shows the error and an **Open Setup** button.
- Test Connection works without a model: it lists the provider's models and fills the model dropdown.

### Starting a chat
- One prompt, docked at the bottom from the start, with attachments always available.
- An empty chat offers starters based on what's open: **Explain `<file>`**, **Review my uncommitted changes**, and **Continue "<title>"** to resume the last chat in place.
- A line under the starters says where the agent may work, or warns when `repl.yolo` turns the sandbox off.
- The conversation and prompt share a centered column, so lines no longer stretch across a wide panel.

### New
- **Fix with fuseraft**: a quick fix (light bulb or Ctrl+.) on errors and warnings that puts the problem and the surrounding code in the prompt.
- The status bar item follows the chat: model and context use when idle, a spinner while working, and a highlighted "approval needed" or "question for you".
- **Export to Markdown** on a chat's right-click menu in the Chats view.

### Fixes
- Google model listing never worked; Ollama's default `/v1` endpoint listed from the wrong path.
- Loading models no longer wipes an endpoint you just typed.
- Test Connection uses the saved API key when the key field is blank.
- Reply blocks are no longer each boxed inside the reply; the trailing dash after each reply is gone.

## 0.6.0 — 2026-11-02

### Working with your code
- **Add to Chat** (Ctrl+Shift+Alt+A, or the editor's right-click menu) puts the selected code in the message, or attaches the file when nothing is selected.
- **Add File to Chat** on the Explorer and editor tab menus; Shift+drop onto the panel.
- The active file shows as a chip above the prompt and is sent with each message, with its selected lines (`fuseraft.includeActiveFile`; click the chip to toggle).
- File paths in replies open at their line; code blocks can be inserted at the cursor or opened in a new editor.
- Ctrl+Shift+Alt+F opens the chat, and from the chat goes back to your file.

### Keeping the chat
- A chat open when the window reloads or VS Code restarts is resumed in its tab.
- A chat tab left behind by an extension host restart is replaced by one that resumes the same chat.

### Fixes
- Opening a chat from the editor could leave the prompt disabled.
- /commands and $skills sent with attached context were treated as plain prompts.
- Replayed turns, input history and the Chats view showed the attached context.

## 0.5.2 — 2026-10-31
- Published to [Open VSX](https://open-vsx.org/extension/fuseraft/fuseraft) as well as the VS Code Marketplace.
- New banner and README introduction.

## 0.5.1 — 2026-10-30
- The Marketplace description now leads with model choice.

## 0.5.0 — 2026-10-30
- Docs: memories are saved with `/memory save` (or with `memory.autoSave` on), not automatically.

## 0.4.0 — 2026-10-30
- A tool line counts up while the call runs and shows how long it took.
- Alt+↑/↓ jump between your messages.
- ↑ on an empty prompt takes back the last queued message; stopping a turn drops what was queued.
- Large pastes fold into `[pasted #N · X lines]`, are sent in full, and can be viewed with Ctrl+O.
- Ctrl+G opens the draft in an editor tab; each save puts it back.
- The status line shows the session's tokens and the share of input served from cache.

## 0.3.0 — 2026-10-28
- **Rename Chat** (right-click or F2, in the Chats view or the panel); chats without a title show the CLI's generated one.
- `/title` and `/hitl on|off` run immediately instead of waiting for the reply to finish.
- A command sent mid-reply no longer ends up below the finished reply.
- The prompt keeps its text, caret and wrapping consistent; Up/Down only recall history from the first/last line.
- README rewritten around getting started.

## 0.2.0 — 2026-10-27
The extension is now a single chat experience; multi-agent orchestration stays in the CLI.
- The sidebar is now **Chats** (this workspace's saved sessions: click to resume, + for a new chat), **Memory** and **Skills**.
- Open REPL starts with the configured model; switch models from the panel header.
- Turns read like the terminal REPL: folding thinking, a ✓/✗ line per tool call, nested subagent calls, and inline approvals.
- Type while a turn runs: messages join the turn, commands wait as chips until the REPL is ready.
- Status line, Ctrl+O output viewer, ↑/↓ and Ctrl+R history, `@path` suggestions, `!` shell output, `/copy`, Ctrl+F find, and a notification when a reply or approval is waiting.

## 0.1.39 – 0.1.52 — 2026-09-06 to 2026-09-30
- Approval prompts for file, shell, git and HTTP tools, anchored above the prompt.
- `write_file` / `patch_file` approvals open as native VS Code diff tabs.
- Replies stream one block at a time, with a copy button on code blocks.
- Paste or attach images; answer `ask_user` questions in the panel.
- Resumed sessions replay their last turns.
- Per-turn token usage on hover; extra workspace folders passed to the CLI.
- Bold command highlighting and Tab completion, including `/mcp login|logout` and `/goal drop`.
- Fixed: provider setup no longer overwrites other settings in `~/.fuseraft/config`.

## 0.1.0 – 0.1.38 — 2026-05-09 to 2026-08-02
- REPL chat panel with live Markdown rendering, a stop button, a model dropdown and session resume.
- Provider setup screen with API keys in VS Code SecretStorage and the OS keychain, live model lists, and Ollama and self-hosted endpoints.
- Installs and updates the fuseraft CLI from the extension.
- Memory and Skills views; `FUSERAFT_HOME` support.
- Orchestration task panel, config wizard and session views (removed in 0.2.0).
