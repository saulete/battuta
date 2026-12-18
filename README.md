# Battuta

**English** · [Español](README.es.md)

Battuta runs on your computer or on a server and lets you launch, follow and answer the sessions of
your AI assistants (Claude Code or OpenCode) across all your projects, from one place in the
browser, on the computer or the phone. Neither assistant is required: you use the ones you have
ready.

![A tour of Battuta: Your turn, the “/” menu in a session's chat, Files, Automate, Deliverables and Recipes](docs/images/tour.en.gif)

> Battuta is an independent tool. It is not affiliated with, endorsed by or sponsored by Anthropic
> or by the OpenCode project. Claude and Claude Code are trademarks of Anthropic; other names
> belong to their respective owners.

## Who it is for

- **People who use an AI coding assistant on several projects.** Run many sessions at once and see
  which one is waiting for you, without juggling terminal windows. This is the **Development**
  profile: terminal, git and worktrees sit next to the chat.
- **People who do not use a terminal or git.** Ask for a report, a spreadsheet or a letter, and get
  a Word or Excel file back. This is the **Office** profile: files, recipes and deliverables, with
  the technical parts switched off.

You pick a profile the first time and can turn each part on or off later in Settings › Modules.

## What it does

**Your turn** gathers what every session is waiting for: a permission, a question, a plan to
approve, or a proposal (a new session, a routine, a skill or a recipe). Answer or open it there
and the session goes on.

![Your turn, with permissions, questions and plans from several sessions](docs/images/your-turn.en.png)

**Each session has its own chat**, with its queue, its permissions, its cost and the files it
wrote.

![A session's chat with a question waiting and the session's context on the side](docs/images/session-chat.en.png)

**Office work without a terminal.** Sessions hand over charts, PDFs, Word and Excel files, which
stay in Deliverables. Recipes are tasks explained once that anyone can launch with a short form;
Battuta ships with several, such as meeting minutes, replying to an email or translating a
document.

![A session that handed over a chart and a PDF, in the light theme](docs/images/office-deliverable.en.png)

![The Recipes page with the meeting minutes form](docs/images/office-recipe.en.png)

Also:

- **Running:** what is working right now, in every project, with a button to stop the turn (in the
  sidebar, the “N working” line under Your turn).
- **Files:** a file tree, an editor and a viewer for PDF, images, CSV, Markdown, Word, Excel and
  PowerPoint, plus a version history for each file.
- **Search:** inside conversations and inside your projects' documents.
- **Routines:** jobs that run on a schedule (with AI or as a script), with their calendar and their
  runs.
- **Skills** (under “Automate”, with Recipes and Routines): your skills, agents and commands, in open formats, exported and imported as zip.
- **Terminal, git and worktrees:** for programmers, in the same place as the chat.
- **Assistants and providers:** Claude Code and OpenCode (in beta), each switched on or off in
  Settings › Assistants and providers (on a server, OpenCode only if whoever runs it allows it),
  with the providers that serve each one: OpenRouter, DeepSeek, Kimi, Z.ai and
  Ollama Cloud serve both; a local Ollama, Claude Code; OpenCode Go, OpenAI, Google Gemini, Groq,
  Mistral and xAI, OpenCode. OpenCode's free models stay off until you turn them on.
- **Instructions:** a project's `AGENTS.md` and `CLAUDE.md`, the rules the assistants read, from
  the project's menu.
- **Spanish and English** interface, light and dark themes.

## Install

### Requirements

- **Node 24 or later.**
- **An AI assistant, at least one:**
  - **Claude Code**, at least the version Battuta asks for (Status says which), with a way in:
    an API key, a compatible provider or an account.
  - **OpenCode** (in beta), which Battuta downloads when you switch it on in Settings, with a
    provider or its free models.

  With neither ready, the first start offers, where it is allowed (on a server, whoever runs it
  decides), **Try without an account or a key**: OpenCode with its free models, in one step, after
  saying what is sent and to whom. Each person uses their own
  assistants and is responsible for complying with the terms of their plan or provider.
- **git**, for the projects that use it. Optional: `gh` (clone from your GitHub repositories).
  The built-in terminal needs `node-pty`, which `npm install` builds
  when your system allows it. Without them those parts stay off, and the Status page says so.

Battuta is tested on macOS and Linux, and on a server in a container. Windows is in beta: Battuta
starts there, but its git features (Version control, fetch and push) do not work there yet.

### Steps

```sh
git clone https://github.com/saulete/battuta.git
cd battuta
npm install
npm start
```

`npm start` opens the page in your browser, already signed in, and prints the address it listens
on: `http://127.0.0.1:8790` by default. To start it without opening the browser (over SSH or on a
machine with no screen), run `BATTUTA_NO_BROWSER=1 npm start`: it prints the address instead.

The first time, Battuta picks up the projects and skills you already use with Claude Code, if
any, and walks you through a short welcome. Then press **New session**, pick a folder and write.

- `npm run open`, in the Battuta folder, opens the page again without stopping Battuta.
- To stop Battuta, press Ctrl+C in its terminal or run `npx battuta stop` in the Battuta folder (the
  way to do it on Windows).
- If port 8790 is taken, change it in Settings or start with another one: `BATTUTA_PORT=8791 npm
  start` on macOS and Linux, `$env:BATTUTA_PORT=8791; npm start` in Windows PowerShell.

A macOS installer that needs no terminal is in progress.

### On a server

The [`Dockerfile`](Dockerfile) runs Battuta in a container with a persistent volume at `/data`;
everything is then done from the browser, behind HTTPS. How to build it, run it, put it behind HTTPS
and update it: [En un servidor](docs/guide.md#en-un-servidor) in the guide (in Spanish).

## Privacy

Battuta runs on your computer and listens only on `127.0.0.1` by default. There are no accounts and no
Battuta cloud. What it keeps stays on your disk, in its own data folder (`~/.battuta`). It reads
your Claude Code folder (`~/.claude`) and writes there only when you delete a session (to its
trash) or rename one; it never opens Claude Code's `settings.json` or `.credentials.json`. Provider
keys are never stored in plain text: they go to the system's secret store (the macOS keychain,
libsecret on Linux, DPAPI on Windows) or, where there is none (a container, a Linux without Secret
Service), encrypted in Battuta's data folder. What you write to a session goes to the model provider
you use. With OpenCode's free models, what you write and the files the session reads go to OpenCode
and the providers behind those models; some keep it or use it to improve their models.

## Status

Battuta is in development. What is described here works today. There may be changes between
versions.

## Documentation

The documentation is in Spanish for now:

- [Guide](docs/guide.md): installation, first session, files, routines, recipes and common
  problems.
- [Specification](docs/spec.md): what Battuta is, its rules, its architecture and each area.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a change. In short: open an issue first,
code in English, interface texts in `src/shared/i18n/`, tests first, and the CI green on the pull
request (`npm run check` runs the same checks here).

## Security

Please do not report security problems in a public issue. See [SECURITY.md](SECURITY.md).

## License

GNU AGPL 3.0 only, with an additional permission to combine it with the Claude Agent SDK and
Claude Code. See [LICENSE](LICENSE) and [NOTICE](NOTICE). Contributors accept the [CLA](CLA.md)
before their first contribution is merged (see [CONTRIBUTING](CONTRIBUTING.md)).
