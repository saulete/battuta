# Contributing

Thank you for wanting to help. Before opening a change, open an issue and tell us what you want to
do; that way the approach is decided before any code is written.

## Getting started

- **Contributor licence agreement (CLA):** before your first contribution is merged, CLA Assistant
  will ask you in the PR to accept the [CLA](CLA.md); only the first time, and again if its text
  changes. It asks for your full name and whether you are of legal age and contribute on behalf of
  your employer. You remain the owner of your code. The CLA gives the project's owner permission to
  distribute it under the project's licence and also under other licences, including non-free
  licences. We say it plainly so that nobody is surprised. If your code belongs to your employer,
  you need their permission to contribute it. What is recorded, who keeps it and your rights are in
  the CLA's «Privacy» section; questions about the CLA, to battuta@battuta.dev.
- **Code of conduct:** the project follows the [code of conduct](CODE_OF_CONDUCT.md) (Contributor
  Covenant 2.1). Reports go to battuta@battuta.dev.
- **Requirements:** Node 24 or later. `npm install` and `npm run check`.
- **Code in English:** file names, functions, variables, types, routes, comments and commit
  messages. Interface texts go in `src/shared/i18n/messages/es/` and `messages/en/`, one chunk per
  theme. Each top-level space lives in one chunk, in both languages: a text of Tareas is added to
  `messages/{es,en}/tasks.json` and nowhere else. The key rules, not the file: a text of another
  theme (`files.*` in a session screen) is read from the chunk its space lives in, and a change
  never moves a space to another chunk.

## Branches, pull requests and checks

- **Branches and pull requests:** nothing is pushed straight to `main`. Each change goes in its own
  branch and comes in through a pull request with its checks green: short, with its why and with
  what was checked. One feature or one phase, one pull request. Small fixes in one area (texts,
  fragile tests, details of a screen) gather in one branch and go in one pull request per batch, at
  the end of the day or with 4 or 5 fixes, not one per fix. Documentation only, its own pull request,
  with no code check. Something urgent (broken, or exposing data), its own pull request, without
  waiting for a batch.
- **The quick check before a push:** `.githooks/pre-push` runs `scripts/check.ts --pre-push`, a
  minute or two: secrets, licences, types, the messages of the commits the branch adds (the rules of
  «Writing on GitHub»), and the tests it runs: the ones that always run
  (`test/architecture.test.ts`, `test/boundaries.test.ts`, `test/check-design.test.ts` and
  `test/doc-references.test.ts`), and those of what changed since the branch left `origin/main`,
  committed or not: the test files that changed, those that import a changed file themselves, those
  that read the changed part of the tree from the disk, and those that run a changed script or hook
  as a process (`scripts/quick-tests.ts`). With more than 25 test files to run, it runs the changed piece's own
  tests if they fit (`PIECE_TESTS`); without `origin/main`, or when those do not fit either, only
  the ones that always run, and says so; it also names the changed files no test imports. It takes
  no turn in the queue and records nothing. `BATTUTA_CHECK_FULL=1 git push` runs the whole
  `npm run check` instead, and `npm run check` runs it by hand.
- **The checks each change needs, and the whole check once a day:** a pull request carries the quick
  check, the tests of what it touches and, on screen, the accessibility case of that screen; it does
  not wait for the whole check. The whole check (10 to 25 minutes) runs once a day on `main` by a
  routine (`npm run check:daily`; the routine's command is `node scripts/daily/daily-check.ts`, a
  file alone in its folder, so its approved code is that file and the manifests, not all of
  `scripts/`), and a failure it finds is fixed the next day in its own pull request. While building, run only the tests of what you touch (`node scripts/test.ts --only …`);
  the accessibility check (axe) only for what changes on screen, in one style, and in every style
  and mode only when a colour or a token changes. A test the change did not touch that fails on the
  load or the machine is said with its cause, run alone again and fixed apart: never the whole check
  again for it. After a small fix that follows a green whole check, the quick check and the tests of
  what the fix touches are enough.
- **One whole check at a time:** `npm run check` (`scripts/check.ts`) builds the web page first
  (`build:web`) and then runs the four steps. Only one full run goes at a time per repository on the
  computer, counting all its worktrees and clones, in order of arrival, so it may wait for another
  run: start it in the background, with a limit of 2 hours. `npm run check:queue` shows who is
  running and who is waiting. A run keeps the turn for 60 minutes at most
  (`BATTUTA_CHECK_TURN_MAX_MIN`). With a rebase, a merge, a cherry-pick, a revert or a `git am` half
  done, or with unresolved conflict markers, the check refuses in one line. If `npm run check` passed
  whole and green, with no arguments, on a clean tree, the pre-push hook does not run its check on
  that same tree for 24 hours and says so; `BATTUTA_CHECK_FORCE=1 git push` runs it anyway. That
  result is kept in `battuta/check-pass.json`, inside the worktree's git folder, and only
  `scripts/check.ts` writes it: writing it by hand is the same as `--no-verify`. How the queue works
  (where it lives, how a place cut short is kept) is in the comments of `scripts/check.ts` and
  `scripts/check-lib.ts`.
- **The CI:** when the CI runs, every pull request runs the `quick` job, required to merge: the
  whole check on Linux with Node 24. When it does not run, the daily whole check on `main` takes its
  place. The whole matrix (macOS, Linux and Windows with Node 24, Linux with Node 26, each split in
  six parts) runs every night on `main`, by hand (Actions › ci › Run workflow) and on a pull request
  with the `full-ci` label. It never starts by itself on a pull request, so the quick checks do not
  wait for runners; a merge to `main` runs nothing more. Put the label on a pull request that
  changes code that depends on the system when it should not wait for the night: the scope job
  (`scripts/ci-scope.ts`) names those files (under `src/system/`, `scripts/`, `.githooks/` or
  `.github/workflows/`, `src/launcher.ts`, `src/container-*`, `package.json`, `package-lock.json`
  or `.node-version`, or a code file that mentions `process.platform`, `platform()`, `os.EOL`,
  `path.win32` or `path.posix`). The `quick` job runs
  in parts at once: types, secrets and licences in one machine, the suite split in six
  (`BATTUTA_TEST_SHARD`, balanced by each test file's time, see «Tests»), the suite's inventory
  (`inventory`), and a last job, `quick`, green when all of them are. A pull request of
  documentation only (`docs/` and Markdown files) passes `quick` without a code check.
- **Asking GitHub:** sessions and tools look at the state of the CI at most every 5 minutes, never
  in a loop: the API's limit is shared by everyone who uses the account, and it has run out before.
- **Dependabot:** it proposes the npm and Actions updates grouped, once a week
  (`.github/dependabot.yml`); its pull requests are reviewed together once a week, with the quick
  check and the tests of what they touch (and the CI, when it runs).
- **Versions:** a patch version (0.5.x today) when a batch deserves it (weekly, say, or after an
  important fix); its notes are read sentence by sentence against the code before publishing
  ([docs/releasing.md](docs/releasing.md)).
- **Shots and measurements for a design change:** `node scripts/design-shots.ts --out <folder>` starts
  the test Battuta (the one the axe tests use) and saves every main screen in the three skins, light
  and dark, at 1280×860 and 390×844, with a `measures.json` per capture; `--skins warm`,
  `--light-only` and `--routes …` shorten the pass. It needs a built page (`npm run build:web`) and
  Chrome, and leaves the captures in the `--out` folder, which is required; the test instance keeps
  the machine's git author and the other Battutas out of the screens.

## Tests

- **Tests first:** a change of behaviour comes with its test. The whole check, `npm run check` (the
  web build, types, tests, secrets and licences), runs once a day on `main`, and in GitHub's CI when
  the CI runs (see «The CI»). `npm install` turns on two hooks: before each commit it looks for
  secrets, and before each push it runs the quick check.
- **Tests that do not depend on the machine:** a test that compares an interface text fixes the
  language (`LANG` in the environment `createApp` receives); it does not rely on the system's
  language. Nor does it depend on how fast the computer is: to check that something happened it waits
  for it to happen (`until` from `test/until.ts`) instead of sleeping a fixed time, and the product's
  time limits are tested with a clock the test moves by hand.
- **Fragile tests:** a test that fails depending on the load or the machine is fixed by waiting for
  the real condition (`until` from `test/until.ts`), never by raising its times or skipping it.
- **No test waits without a limit:** besides each test's limit (`--test-timeout`), a test file still
  alive after 10 minutes (`BATTUTA_TEST_FILE_MAX_MS`) is stopped and fails, saying which file it is
  and what kept it alive (`test/watchdog.ts`), even if its tests had passed. If the test step of
  `npm run check` writes nothing for 15 minutes (`BATTUTA_CHECK_SILENT_MIN`), it is stopped and the
  check fails. Both count time with the computer awake: a sleeping computer does not trigger them.
  The file limit always comes before the silence limit; if the variables invert them, a warning is
  given and the defaults are used.
- **How many files at once:** `npm test` (`scripts/test.ts`) runs the whole suite and Node decides
  how many files at once. `BATTUTA_TEST_CONCURRENCY` changes it (from 1 to 24; any other value counts
  as unset). With the computer free, more files at once is somewhat faster; with other tasks running,
  some tests that measure real time fail, which is why it is not the default.
- **The suite's times and inventory:** the CI splits the suite in six parts of about the same time,
  from each test file's time kept in `.ci/test-durations.json` (`scripts/test-shards.ts`; a new
  file with no time yet counts as the median and starts first). Each part keeps a record of its run
  (`BATTUTA_TEST_RECORD`), and the `inventory` job checks them together against
  `.ci/test-inventory.json`: a test it has that is gone (deleted, renamed, or its file no
  longer loads) or a new skip or todo is red. A test taken out on purpose leaves the inventory in
  the same change, so the review sees it go. Both files come from the CI's `test-baselines`
  artifact (`gh run download <run> -n test-baselines -D .ci/`): the inventory when tests are
  added, the times when the parts drift apart. `node scripts/test-baselines.ts parts` says how the
  parts come out today.
- **A Battuta for testing, by hand:** start it apart from the one in use, with its own data folder
  (`BATTUTA_HOME` in a temporary folder), in the background (`--background`, without opening the
  browser) and with `BATTUTA_SECRETS=env`, so that it neither reads nor writes the keys in the
  person's keychain (on macOS, reading them from another process opens a system prompt). With its own
  `BATTUTA_HOME`, Mi Espacio, the example project and «Clonar» go next to that folder, never to the
  home folder; to isolate it completely, give it its own `HOME` and `CLAUDE_CONFIG_DIR` too. Before
  launching runs with a real engine, `claude auth status` in that same environment says whether there
  is a session.

## Code rules

- **No secrets:** no key in the repository, in the examples or in the tests.
- **Generic:** no projects, names, paths or habits of a particular person.
- **Each assistant behind its translator:** outside `src/engine/`, the tool names of Claude Code (or
  of another assistant) and the fields of a tool's input are not read; decisions are made on the
  neutral view (`toolCall`, with ACP v1's names where ACP has them) and by asking the capability
  table (`can(...)`), never the assistant's name. `test/boundaries.test.ts` watches over it; the
  files that still read them are listed there with their count (`STILL_READS`), which only goes
  down.
- **Battuta does it, not one assistant:** what Battuta offers (a worktree, a place to work, a
  permission, a file, a schedule…) Battuta does itself, the same way for every assistant, with its
  own folders and names. An assistant's own feature (Claude Code's `--worktree`, its folders, its
  naming) is never how a Battuta feature works, nor the convention new code copies. When one
  assistant cannot do something, Battuta does it for all; it is not hidden for the others nor left
  to the one that can. An exception needs a reason written next to it. No code decides by an
  assistant's name either: `test/boundaries.test.ts` lists each file that still does, with its
  count (`STILL_NAMES`), and the list only goes down. What adding an assistant takes, and what
  watches each piece, is in `docs/spec.md`, «Qué rellenar para añadir un asistente».
- **Claude Code's configuration is not touched:** Battuta respects it; it does not write
  `settings.json`, `.credentials.json` or the configuration of other engines.

## Architecture

The shape to copy is the mail module (`src/core/mail/`): small pieces with one job each, behind one
door.

- **A feature with three files or more has its own folder** under `core/` (`core/mail/`), with one
  facade. Outside the folder only the facade is imported, and at most its error types (the routes
  turn them into answers). Where the facade is the folder's `index.ts`,
  `test/boundaries.test.ts` watches it.
- **Layers inside the folder:** clients of the outside world (a protocol, an API) import nothing of
  Battuta; pure rules live in files of their own; the facade coordinates and holds no rules of its
  own. There are no runtime import cycles, and `test/boundaries.test.ts` watches for them.
- **The common pieces, never a feature's own:** records go to the data store
  (`core/data-store.ts`), permissions through `core/access.ts`, secrets through `system/`, and the
  feature obeys its module switch. Code in `core/` does not read `process.env`, the home folder or
  global state: it receives them, like `fetch`, from `src/wiring.ts`; `test/boundaries.test.ts`
  watches that nothing in `core/` reads `process.env`. The time a test has to move (an expiry, a
  deadline, a schedule) is received as a `now` function; the time elapsed for a timeout may read the
  clock directly.
- **Types the page and the server share live in `shared/`.**
- **An app takes nothing of the core but its kit** (its own folder, wherever it is installed;
  docs/spec.md, «Aplicaciones»): its own files, Node's own modules, types from
  `src/core/apps/index.ts` (`import type`), and in its page and its templates' views the two page
  doors and preact. It keeps its own files with `node:fs` itself, the one place outside `src/system/`
  that may: an installed app has no other way. What it needs of the core's helpers it copies, or the
  kit grows a general door for it. `test/boundaries.test.ts` watches it on the test apps
  (`test/fixtures/apps/`); an app's own repository runs the same check on its folder.
- **A feature's behaviour is tested through its door** (the facade), so that the tests survive a
  refactor; a pure piece (a rule, a parser) may also be tested on its own. Outside services are
  played by local fake servers (`test/support/`) and time by a clock the test moves.
- **Size: 600 lines of code per file at most** (`.ts` and `.tsx` under `src/`, `web/src/` and
  `scripts/`; comments and blank lines do not count; tests, type declarations (`.d.ts`) and the i18n
  JSON are outside the rule). From 400, a file is looked at when it is touched: it is split if it
  has more than one reason to change, and stays if it is one coherent thing (a protocol client, for
  example). A file already above 600 is frozen at its exact size, with no margin: to add more, take
  out at least as much first (an inline route of `src/wiring/http/` to `src/server/routes/`, for
  example). When a frozen file shrinks, its number goes down to the new size in the same change and
  does not go back up; if it falls below 600, it leaves the list in that same change. Two pull
  requests that shrink the same frozen file can each write their own ceiling and leave `main` red
  with no git conflict: before merging the second, bring it up to date with `main` and run
  `test/architecture.test.ts` again. `test/architecture.test.ts` watches it, and the quick check
  before a push always runs it.
- **Debt is paid where it is touched, within limits.** A file that is touched is not left worse. A
  small fix in the part being touched goes in a commit of its own, never mixed with a change of
  behaviour; a big one is written down in an issue and goes in its own pull request,
  at a moment when no open branch touches that file. Debt that is found is never left unrecorded.
- **Comments say why:** the reasons, the invariants and the limits the code does not show; not what
  the code already says, nor history (that is in git and in the pull request). A workaround says what
  forces it and when it can go. When a function is touched, its comments are cleaned to these rules
  in a commit of its own, only in the part touched (a sweep of a whole file collides with every open
  branch on it); in doubt, a comment stays. Since comments do not count for the size limit, a comment
  that explains why is never deleted to make room.

## Design scheme

The page has one design scheme: the tokens of `web/src/design/tokens.css` and the pieces of
`web/src/design/`, all shown in `#/design` in the three skins (Warm, Corp, Terra), light and dark.
What each piece is and how it looks, the principles a review measures a screen against, and the
inventory of what is left to migrate are in `docs/design/` (`pieces.md`, `principles.md`,
`inventory.md`, in Spanish like the rest of `docs/`).

- **Three kinds of screen.** Every screen is a *list and detail* (`MasterDetail`: Te toca,
  Sesiones, Entregables, Automatizar; Te toca and Sesiones still use `ListColumn`), a *page*
  (Tareas, Proyectos, Uso, Buscar, Ajustes; its piece is `Page`, so far used by Tareas) or a
  *reading sheet* (`PaperSheet`: a document on the desk). A new screen is one of the three; it does
  not invent a fourth. What is left to move is in `docs/design/inventory.md`.
- **One scale.** Text sizes, radii and page widths come from the tokens. A skin changes only colour,
  typeface and base radius (`--brand-*`); sizes and widths are the same in every skin. The scale is
  closed (what each token is for: `docs/design/pieces.md`). Text: `--s-text-label` (11 px),
  `--s-text-meta` (12, grey data), `--s-text-ui` (13, the interface), `--s-text-heading` (15),
  `--s-text-col-title` (16) and `--s-text-page-title` (22); for reading, `--s-text-doc` (14.5) and
  `--s-text-reading` (16.5); a field on a touch screen, `--s-text-touch-field` (16). Radii:
  `--s-radius-sm`, `--s-radius-md` and `--s-radius-lg`, derived from `--brand-radius`, and
  `--s-radius-round`. Widths: `--s-page-wide` (1120 px) and `--s-page-narrow` (760), centred, and
  `--s-page-aside` (260), a page's side column;
  `--s-inbox-w`, `--s-nav-col-w`, `--s-chat-measure`, `--s-measure`, `--s-measure-doc`,
  `--s-dialog-w` and `--s-dialog-wide`. `--s-text-group`, `--s-text-title`, `--s-text-title-lg`, `--s-text-bar-title`,
  `--s-sheet-radius` and `--s-indicator-radius` are leaving the scale: no new code reads them (the
  brake counts each read as `retired`; `tokens.css` says, next to each, what replaces it).
- **The brake.** `scripts/check-design.ts` counts, in every `.css` and `.tsx` under `web/` except
  the two token files and the print view (`print.css`, paper in points, black on white whatever the
  skin: a scale of its own), the font sizes, colours, radii and page widths (600 px or more) written
  by hand, and the old classes the scheme replaces: the old button (`btn`, `btn-primary`,
  `btn-ghost`, `btn-danger`, `btn-sm`, `btn-icon`, `btn-named`, `btnlink`, `xbtn`: `Button` or
  `IconButton`), tabs built by hand (`role="tab"` outside `web/src/design/`, `segbtn`: `PageTabs`,
  `WorkTabs`, `SegmentedControl` or `ClosableTabs`), the old chip (`chip`: `StatusBadge`), the old
  field family (`input`, `field`, `*-field`, `switch`: `Field`, `Input`, `Select`, `TextArea`,
  `Checkbox` or `Switch`), empty notices (`empty`: `EmptyNotice`) and pages (`page`, `screen-head`,
  `screen-title`: `Page`). Besides the classes, it counts every `<input>`, `<select>` and
  `<textarea>` written by hand in a `.tsx` outside `web/src/design/`, whatever its class (kind
  `control`: only the pieces draw them), except `type="hidden"`, `type="file"` (no piece picks
  files), `type="radio"` (no radio piece yet) and `type="range"` (no slider piece; one would be a
  proposal). The `type` is read only as a whole attribute (not `data-type`, nor inside another
  value); one given by an expression counts. It reads the text, so it cannot see a control whose
  tag is chosen at run time (`<Tag>` with a variable) or made with `h('input')` or
  `createElement`. A family whose piece exists is listed in `OLD_CLASSES` with every class at once,
  and `npm run check:design -- --adopt <kind>` writes today's counts of that kind to the
  baseline and prints their total. `PENDING` is empty since step 2: the next family without a piece
  is listed there and `--report` counts it until its piece arrives, then it moves to `OLD_CLASSES`
  with its count. The baseline keeps the list of kinds it watches (`kinds`), even one down to zero
  in every file, and `--adopt` refuses any kind on it, so it can never raise a number. The total it
  prints is compared with the one `--report` gives on `main` (the review checks it): more means the
  change adds old classes of that family. It also keeps the tokens and pieces not yet shown in
  `#/design` (a piece is a component `primitives.tsx` or `Icon.tsx` exports): a new token or piece
  is shown there in the change that brings it. A `var(…)` counts as a token only when the token
  files define its name: `var(--made-up, 12.5px)`, or a local `--x: 12.5px` read as `var(--x)`,
  counts as written by hand. Known gaps, heuristics rather than a parser: styles written in a `.ts`
  file are not read (only its imports), nor named colours in a TSX style (`color: 'white'`), page
  widths set with `flex-basis` or `grid-template-columns`, or old classes passed through a helper
  outside `class`; and an anchor such as `href="#add"` counts as a colour.
- **One door, with three side doors.** Outside `web/src/design/`, the design system is imported only
  through `primitives.tsx`, the facade of the pieces. Three other files keep a door of their own,
  each for one job: `Icon.tsx` (the icon set and its `IconName`, the only door for icons),
  `layout.ts` (the numbers the shell sizes its columns with) and
  `DesignScreen.tsx` (the gallery screen the router opens). Each piece's file, `floating.ts`,
  `tone.ts` and the rest are behind the doors, so they can change shape without touching a screen;
  what a screen needs from them is exported by the facade. The brake counts an import from behind
  the doors (`import`, `export … from`, `import type`, `import()`), in `.ts` files too. The one
  there today, the old menu's (`components/Menu.tsx`, which places itself with `floating.ts`), is in
  the baseline until that menu becomes a piece.
- **A ratchet, like the 600-line rule.** `scripts/check-design-baseline.json` keeps today's number
  per file and kind, and it only goes down. A file that adds one fails, saying where and which token
  or piece to use; a new file starts at zero. When a number goes down,
  `npm run check:design -- --lower` lowers it in the same change (it never raises one), so what was
  cleaned cannot come back. Two pull requests that touch the same file can each pass alone and leave
  `main` red together: both lower one kind to the same number and git merges them with no conflict
  (the tree has one fewer than the baseline), or one adds where the other lowered. So **every pull
  request that touches the baseline, or the styles of a file in it, is brought up to date with
  `main` and passes `test/check-design.test.ts` again before merging.** When the baseline does meet
  a conflict (the same line, or neighbouring lines of files next to each other), keep either side,
  remove the markers and run `npm run check:design -- --lower` on the merged tree: it takes the lower
  number either way. A file that is split or renamed carries
  its numbers by hand in the same change, never adding; the review checks that the sum does not
  grow. `test/check-design.test.ts` runs it, and the quick check before a push always runs that test.
- **What the scheme lacks: the closest that exists.** A change that needs something the scheme does
  not have uses the closest token or piece, finishes its work and opens an issue with the «Esquema de
  diseño» template: what, for which screen, why nothing existing serves, screenshots in the three
  skins. Never a loose value or a piece of its own meanwhile.
- **How the scheme grows.** Once a week, one pull request of the scheme gathers the accepted
  proposals: their tokens, their pieces in `#/design`, accessibility in every skin and mode, and
  screenshots before and after. A proposal is accepted when two screens ask for it or it is a new kind
  of content, nothing similar exists and it passes contrast; what is left unused is taken out. The
  review of a pull request may accept a new piece on the same criteria, shown in `#/design` in the
  three skins; it never changes the scale, which changes only in the weekly pull request.
- **Structure and look apart.** A pull request that moves a screen onto the pieces does not change
  how it looks, and one that changes the look does not move code; cleaning goes in commits of its own.

## Connectors

- **A key never goes in a command, a URL, a file or a log.** It lives in the secret store and
  reaches a local process as an environment variable or a remote server as a header; the catalogue
  field says where. An argument shaped like a key is refused (a heuristic, said as such).
- **A remote address is https, or http only on this machine.** A key or an account never travels
  over plain http to another machine, and an address with a user or a password in it is refused. A
  remote connector never reaches a private range (10/8, 172.16/12, 192.168/16, 169.254/16, IPv6 ULA
  and link-local, `.local`, `.internal`, their IPv4-mapped and NAT64 spellings, and the other
  reserved ranges in `src/shared/address.ts`): the address is checked as written, and again on every
  address its name resolves to when the socket opens (`src/system/safe-net/`). The
  `allowPrivateNetworks` setting, off by default, allows private networks, link-local included, for
  a connector on the person's own network; a cloud's metadata addresses are refused always. With
  several people the administrator decides. Never follow a cross-origin redirect, never log a
  request or response body, and send every account request through the same address check.
- **A connector Battuta brings is pinned.** Its closed tree (package versions and integrity, lock
  version 3) lives in `src/mcp/npm-lock.ts`, is installed under `Paths` with the checks of a release,
  and starts with Battuta's `process.execPath` on the installed file. No npm, npx or `.cmd` at run
  time. A new catalogue version is offered and waits for the person: the stored version and integrity
  are what runs, and replacing renames the old folder aside first.
- **«Enclosed» is asked for and proven.** A local connector's setting starts on in the catalogue
  where the system covers it, off in the person's own, and the view says why. The core wraps it
  itself (`sandbox-exec` on macOS, `bwrap` on Linux) or asks the launcher (`enclosed`, contract 6),
  which declares what it covers; a real test at start proves the wrapper, not that the binary
  exists. Reading and writing are limited, and the network can be cut, all or nothing (it stays on
  by default, `enclosedNetwork`): on macOS the home and data folders stay out except the connector's
  folder, its package and its Node. A project's connectors do not carry the
  setting.
- **Imported connectors are read, never written.** Only when the person asks: `~/.claude.json` (or
  the one in `CLAUDE_CONFIG_DIR`) and its `mcpServers`/`projects[*].mcpServers`, or the global
  `opencode.json`/`.jsonc` and a project's, and its `mcp`; never `.credentials.json`. The values go
  to the secret store, the preview hides them and the file is not touched. `battuta mcp` is for
  sessions only, when an engine gives the bridge's address and credential in the environment (none
  does yet); on standard output, only MCP.
- **An account is one long secret** (refresh token, registered client and issuer), split into normal
  store entries; the access token lives in memory only. `tokens()` always carries the stored refresh,
  and sign-in, callback exchange and refresh share one lock. The callback is one fixed route with
  `access: 'callback'`, one-use state in memory for ten minutes, bound to the page session that
  started it; it is audited before the exchange, with the person. With several people the layer
  routes the callback to the core of that browser session; a core that does not know the state
  answers the same neutral page, and the page reads nothing of the query.

## Before you decide or change anything

Battuta runs in different places and different profiles use it. A proposal, an issue, a fix or a new
feature is gone through with this list before deciding it, and the issue or the PR says in one line
what happens for each point that applies («not applicable» if it does not):

1. **Where it runs:** desktop on macOS, Linux and Windows; server (a container with a persistent
   volume, with no file browser: everything is done from the browser); and the mobile view.
2. **Several people:** multi-user is built outside this repository, on the extension contract
   (`src/core/extension.ts`) and a tag of the core. Nothing assumes one person per machine without
   going through `Paths`; each person's data goes in their own folder; the contract is not broken
   without saying so.
3. **Who uses it:** the profile with development tools (`development` in the code) and the one
   without them (`office`, the Oficina profile: no git, no terminal, no idea what GitHub is). Which
   module the feature belongs to and what happens with the module turned off.
4. **Git:** with and without git; main project and worktrees (what lives in a worktree is deleted with
   it).
5. **Assistants and providers:** Claude Code, OpenCode and none ready; the providers of each (their
   models, catalogues and errors differ) and OpenCode's free models.
6. **Languages:** texts in Spanish and English; file and folder names that do not change with the
   language.
7. **Existing data:** what is in Battuta's data folder and in the projects keeps working; a migration
   only copies and never loses anything; what happens on updating and on going back.
8. **Security and privacy:** secrets (never copied or shown), third parties' data, nothing uploaded on
   its own to a personal cloud, nothing outside the project without a rule in the specification.
9. **Scale and cost:** many sessions at once, list limits, disk (on a server it is paid for) and the
   tokens of the user's plan.
10. **Restarts:** what happens if Battuta restarts or updates in the middle of a piece of work.
11. **Accessibility (WCAG 2.2 AA):** what is new is born accessible, in both themes and on mobile:
    - **Contrast:** text at 4.5:1 or more on its background; field borders, informative icons and the
      focus at 3:1 or more on `--surface`. Always with the colours in `tokens.css`.
    - **Visible focus** on everything that receives it; no `outline: none` without another mark.
    - **Everything by keyboard:** every action is reached with Tab and done with Enter or Space; a
      dialog keeps the focus inside and gives it back when it closes; single-key shortcuts can be
      turned off (Ajustes › Avanzado › Atajos).
    - **A name** on every icon-only button (`aria-label`) and on every field.
    - **Targets of 24 px** or more to press.
    - **Reduced motion:** with «reduce motion» on in the system, nothing pulses or slides.

    The axe tests (`test/a11y-axe-*.test.ts`: light, dark and phone over `screenGroups`, the three
    skins, and the profile without development tools over `noDevGroups`) run axe-core in
    `npm run check`. **Every new screen is added to the list axe-core checks** (`screenGroups` in
    `test/a11y-axe-support.ts`, and `noDevGroups` too if it changes in that profile), with something
    in it: the PR that brings it does so; `test/a11y-route-coverage.test.ts` fails on a route left
    out.
12. **Tests and documentation:** tests with the fake engine, independent of the machine's language;
    `docs/spec.md` and `docs/guide.md` up to date; the README if what Battuta is or what it takes to
    use it changes; and a line in the notes of the next version (`docs/releases/`) if the change is
    visible from outside. A sentence that stops being true is added to
    `test/docs-stale-phrases.test.ts`, so that it does not come back. The guides are checked too
    (`test/doc-references.test.ts`): a section cited as «CONTRIBUTING, «…»» and a path written in
    AGENTS.md or CONTRIBUTING.md exist, and AGENTS.md, which every session loads whole, stays within
    150 lines.

**What is needed today, nothing just in case.** A plan builds what someone needs now: no setting,
option, layer or piece for a case nobody has yet. The points of this list are not «just in case»:
they are needed today even when nobody names them. The rule is about what is added; it is not a
reason to take out what already works.

## Before you hand in code

Three failures came back again and again when reviewing changes that did what was asked. Each change
looks for them before it is handed in.

- **Edge cases, each with a test:** before writing code, list the change's edge cases and give each
  one a test. Start with the list in «Before you decide or change anything» (where it runs, several
  people, existing data, accessibility…), then what that list does not cover:
  - relations between data: a main task and its subtasks, stages, what was discarded;
  - another tab, or a page left open on an older version, that still reads and saves;
  - empty states, and states with a filter on (also a hidden filter, and one kept across a reload);
  - keyboard and focus, with a menu, a dialog or a popover open on top.

  The pull request says which cases it covered and with which test.

  **Only what really hurts is fixed now.** A case that hurts is one people will meet on the usual
  path, or one that touches permissions, security or data that can be lost: it is fixed in the
  change, with its test. Any other case (rare, needing several unlikely things at once, or only
  wording or polish) is marked as an edge case in the pull request and becomes a task or a debt
  issue; it does not hold the change back. No repeated measurements or review rounds for it.
- **Browser tests that do not depend on luck** (`test/e2e-*.test.ts`), besides «Tests that do not
  depend on the machine» and «Fragile tests»:
  - a click goes on the exact element, or focus is given through the DOM; never a click at the
    centre of a region, which lands on whatever is there (a row, a link);
  - before reloading or navigating, the test waits (`until`) for the real condition, on the server
    too: what was saved, read back through the API, not only what the screen shows.

  Whoever reviews asks of each test that reloads or navigates: what real thing does it wait for
  first?
- **Reuse what exists:** before writing a helper, a guard, a style or a rule for saving, look for
  one that exists and for how a similar feature solves it, and copy its shape. What gets written
  again most often:
  - `isTypingEvent` (the key was typed in a field) and `hasBlockingOverlay` (something covers the
    page), in `web/src/list-keys.ts`, for any keyboard shortcut; `lettersOn()`
    (`web/src/ui-prefs.ts`) for one-letter shortcuts, which the person can turn off;
  - `overlayOpen()` (`web/src/overlay.ts`), for «Esc does this when nothing else is open»;
  - `norm()` (`web/src/text-match.ts`), text without accents or capitals for searching;
  - `until()` (`test/until.ts`), to wait for a condition in a test;
  - the design scheme's pieces, shown in `#/design` («Design scheme»), instead of copied styles.

  Names are checked in the code before they are written down.

## Writing on GitHub

Issues, pull requests, comments, commit messages and release notes are public and are never fully
deleted: they are copied into forks, clones and archives. They are written for someone who arrives
at the repository with no context.

- **Neutral, professional tone.** Short, impersonal sentences. Decisions are told as facts of the
  project («Decision: …», «Out of scope: …»), not as who took them or when they were discussed.
- **Nothing personal.** No names of people (not even of whoever maintains the project), no emails,
  no paths from anyone's machine (`/Users/…`, `C:\Users\…`), no keys or tokens.
- **Only what the reader can open.** Links to files in this repository and to issues or PRs of this
  repository (`#N`). No internal documents, private repositories or conversations the reader cannot
  see. If an idea matters, it is explained in the text.
- **Only the product.** No commercial plans, prices, account billing or details of private
  infrastructure.
- **Tools do not sign.** An AI model can be a feature of the product; it is not cited as the reviewer
  or author of a decision. Commits, PRs, issues and comments carry no `Co-Authored-By` line naming
  an AI, no «Generated with…» line and no other signature of a tool; the public-text check refuses
  them.
- **Language:** issues and PRs in Spanish or English; commit messages in English, in the imperative,
  with the why in the body.

The templates in `.github/` give the structure of a bug, a proposal, a design proposal and a PR, and
point security reports to `SECURITY.md`. To check a text before publishing it: `node
scripts/check-public-text.ts file.md`. With Claude Code, the hook in `.claude/settings.json` does
that check on its own before each `git commit`, `git tag`, `gh api` and each `gh issue`, `gh pr` or
`gh release` that writes, and completes it with an optional private list, `.public-text-deny`, which
git ignores. The pre-push check reads the commit messages the same way, with any assistant.

The project's licence is the GNU AGPL 3.0, this version only, with an additional permission to
combine Battuta with the Claude SDK and with Claude Code (see `NOTICE`). By sending a contribution you
agree that it is distributed under that licence and with what the CLA allows.
