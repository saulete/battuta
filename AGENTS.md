# Battuta

Battuta runs on a computer or a server and lets people launch, watch and talk to the sessions of
their AI assistants (Claude Code and OpenCode; neither is required) from the browser or the phone.
Read `CONTRIBUTING.md` before changing anything: code in English, interface texts in
`src/shared/i18n/messages/es/` and `messages/en/`, by theme, tests first, the checks green on the
pull request.

## Before you decide or change anything

Go through CONTRIBUTING, «Before you decide or change anything», every time: desktop on three
systems, server (container with a volume, browser only) and mobile; several people (the multi-user
layer is built outside this repository on the extension contract: never assume one person per
machine); the profiles with and without development tools (`development`, `office`) and modules;
with and without git, worktrees; each assistant (Claude Code, OpenCode, or none ready) and the
providers that serve it; Spanish and English; existing data and migrations; security and privacy;
scale and cost; restarts; accessibility; tests and docs. Say in the issue or PR what happens for
each point that applies. If the user does not mention one of them, raise it yourself.

**What is needed today, nothing just in case** (CONTRIBUTING, «Before you decide or change
anything»): no setting, option or layer for a case nobody has; the list above is never cut for it.

**Battuta is agnostic of the assistant, always.** What Battuta offers it does itself, the same way
for every assistant, with its own folders and names (CONTRIBUTING, «Battuta does it, not one
assistant»). Never build a feature on one assistant's own mechanism (Claude Code's `--worktree`,
`.claude/` folders, its naming), never copy it as the convention for new code, and never hide
something from the other assistants because only one can do it: make Battuta do it for all. Before
a plan is approved, check it for this and say how it holds.

**Architecture: small pieces behind one door.** New code follows CONTRIBUTING, «Architecture»,
with the mail module (`src/core/mail/`) as the shape to copy: a feature of three files or more gets
its own folder and one facade; a file has at most 600 lines of code, and a file already above that
does not grow; debt and comments are cleaned in the part being touched, each in a commit of its
own, never mixed with a change of behaviour. Before a plan is approved, check it for this too.

**Design scheme: tokens and pieces, never loose values.** Screens follow CONTRIBUTING, «Design
scheme»: three kinds of screen, the scale of `web/src/design/tokens.css` and the pieces shown in
`#/design`. `scripts/check-design.ts` refuses a size, colour, radius or page width written by hand,
or an old class, beyond today's count. What the scheme lacks: the closest that exists, and an issue
with the «Esquema de diseño» template.

## Before you hand in code

Three failures keep coming back in review; the detail is in CONTRIBUTING, «Before you hand in code».

- **Edge cases:** list them before the code and give each a test (the checklist above, plus data
  relations, another tab or an old page, empty and filtered states, focus under an open menu); the
  pull request says which ones it covered. **Fix now only what really hurts**: the usual path,
  permissions, security, data that can be lost. Any other edge case is marked as such in the pull
  request and left as a task or debt issue, without more measuring or review rounds.
- **Browser tests:** click the exact element, never a region's centre; before reloading or
  navigating, wait for the real condition on the server too, not only on screen.
- **Reuse:** before writing a helper, a guard, a style or a saving rule, find the one that exists.

## Before you write about Battuta

Documents, presentations or answers about what Battuta is or does take their facts from today's
code, not from memory or old copies:

- `git fetch` first and read `origin/main` (`git show origin/main:<file>`): a local checkout may be
  behind.
- Read, in this order: `README.md`, `docs/guide.md` (how it is used), `docs/spec.md` (how it works).
  The version is the one in `package.json`; whether it is published, the repository's tags.
- Do not take facts from session memory, scratch folders, earlier documents or copies of these
  documents kept outside this repository: they may be days old. If a source contradicts the code,
  the code wins; say so.
- When a document turns out to be out of date, read the sources again and rewrite it; do not patch
  it phrase by phrase.

## Before you write anything that goes to GitHub

Issues, pull requests, comments, commit messages and release notes are public. Follow
CONTRIBUTING, «Writing on GitHub»:

- Neutral and impersonal; decisions stated as facts of the project, never who decided them.
- No personal names, emails, machine paths, tokens.
- Links only to files and issues of this repository; no internal documents or private repos.
- Nothing about commercial plans, pricing, billing or private infrastructure.
- No AI model named as reviewer or author.

A PreToolUse hook (`.claude/settings.json` → `scripts/check-public-text.ts --hook`) refuses a
`git commit`, `git tag`, `gh api` or writing `gh issue|pr|release` command whose text breaks these
rules. When it does, rewrite the text; do not work around the hook.

## Workflow

Branches, pull requests, checks and tests follow CONTRIBUTING («Branches, pull requests and
checks», «Tests»). What a session does on top of that:

- Never commit to `main`. Ask before committing, pushing or posting to GitHub unless told to go
  ahead.
- One feature or one phase, one pull request; small fixes in one area go in one batch (at the end of
  the day, or with 4 or 5 fixes), never one per fix; documentation only, its own pull request;
  something urgent, its own pull request without waiting.
- **Each change: the checks it needs, not the whole one.** The quick check of `.githooks/pre-push`,
  the tests of what it touches (`node scripts/test.ts --only …`) and, for a change on screen, the
  axe case of that screen in one style (every style, light and dark, only when a colour or a token
  changes). The pull request is opened, reviewed and merged on them. After a small fix that follows
  a green whole check, the same. Documentation only: no check.
- Never `--no-verify`, and never write `battuta/check-pass.json` by hand: only `scripts/check.ts`
  writes it.
- **The whole check runs once a day, on `main`** (`npm run check:daily`, 10 to 25 minutes). Run it
  here (`npm run check`, or `BATTUTA_CHECK_FULL=1 git push`) only when it is worth it, in the
  background: one runs at a time per repository on this computer, so it may wait for another
  session's. A failure it finds is fixed the next day in its own pull request, before the rest of
  the day's work is merged. Before publishing a version, it passes on the commit that is published.
- A test the change did not touch that fails on the load or the machine: say so with its cause, run
  it alone again and fix it apart by waiting for the real condition (`test/until.ts`); never raise
  its times, skip it or run the whole check again for it.
- When the CI runs, look at its state at most every 5 minutes, never in a loop: the GitHub API's
  limit is shared and has run out before.

## How a change reaches a running Battuta

Battuta in this repository is not released or versioned for this checkout: a checkout with git
follows `main` (`src/core/self-update.ts`). To publish a change: a branch per change, merged through
a pull request, pushed to `origin/main`; no release or signature is made. A running checkout then
offers the update in Ajustes («N cambios nuevos en main» + «Actualizar»): it moves forward, runs
`npm ci` if the dependencies changed and rebuilds the page. If only the page changed, that is all
and the tabs offer to reload; if the server changed, it waits until Battuta is free (or «Reiniciar
ya») and restarts. A step that fails goes back to the previous commit. From another branch it offers
«Volver a main»; in a container it is off. The version in `package.json` is not bumped between
changes, so it stays as it is. The signed-release path (`src/core/release-check.ts`, with the keys
in `src/system/release-keys.ts`, empty today) is only for the packaged app and the container, never
for this checkout.
