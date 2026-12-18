import { access as fsAccess, constants, readFile } from 'node:fs/promises';
import { isAbsolute, join, posix } from 'node:path';

/**
 * The packaged version (the macOS app) against a checkout started from the terminal.
 *
 * The mark is `packaged.json`, written by the build next to the code that runs (the folder above
 * `src/`), so a later version kept outside the app carries its own. Without it, Battuta is a
 * checkout and behaves as always. The app's two scripts set BATTUTA_APP to the bundle they are in:
 * the code never guesses the bundle from its own path, which may be a version folder elsewhere.
 */
export const PACKAGE_FILE = 'packaged.json';

export interface PackageInfo {
  version: string | null;
  commit: string | null;
  platform: string | null;
  arch: string | null;
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** Null: a checkout. A file that cannot be read as JSON still marks the packaged version. */
export async function readPackaged(root: string): Promise<PackageInfo | null> {
  let text: string;
  try { text = await readFile(join(root, PACKAGE_FILE), 'utf8'); } catch { return null; }
  let v: Record<string, unknown> = {};
  try { const p = JSON.parse(text) as unknown; if (p && typeof p === 'object') v = p as Record<string, unknown>; } catch { /* the mark is enough */ }
  return { version: str(v.version), commit: str(v.commit), platform: str(v.platform), arch: str(v.arch) };
}

/**
 * Where the app runs from. `read-only`: its volume cannot be written (the disk image, opened
 * without moving the app to Applications). `translocated`: macOS runs a freshly downloaded app from
 * a random temporary copy. Neither is a place to start with the session from. A writable folder is
 * fine wherever it is (an external disk is mounted under /Volumes too); a folder only another
 * person can write (their copy in Applications) is not read-only. `unknown`: no bundle path.
 */
export type AppPlace = 'ok' | 'read-only' | 'translocated' | 'unknown';

export async function appPlace(app: string | undefined | null, d: { access?: (p: string, mode: number) => Promise<void> } = {}): Promise<AppPlace> {
  if (!app || !isAbsolute(app)) return 'unknown';
  if (app.split('/').includes('AppTranslocation')) return 'translocated';
  try { await (d.access ?? fsAccess)(app, constants.W_OK); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EROFS') return 'read-only';
  }
  return 'ok';
}

/** The app's stable entry: the same path whatever version runs behind it. */
export const appEntry = (app: string): string => posix.join(app, 'Contents', 'Resources', 'bin', 'battuta');

export interface AppRun {
  app: string | null;
  entry: string | null;
  place: AppPlace;
}

/** Null for a checkout; for the app, its bundle (from BATTUTA_APP), its entry and where it runs from. */
export async function appRun(env: Record<string, string | undefined>, root: string, d: { access?: (p: string, mode: number) => Promise<void> } = {}): Promise<AppRun | null> {
  if (!(await readPackaged(root))) return null;
  const app = env.BATTUTA_APP && isAbsolute(env.BATTUTA_APP) ? env.BATTUTA_APP.replace(/\/+$/, '') : null;
  return { app, entry: app ? appEntry(app) : null, place: await appPlace(app, d) };
}

/**
 * How a copy of Battuta is laid out, the app's own (`Contents/Resources`) and each version
 * downloaded next to it: `node/bin/node`, `app/src/main.ts`, `app/src/launcher.ts`,
 * `app/packaged.json`, `VERSION` (the version, one line) and `LAYOUT` (this number, one line). The
 * scripts below are frozen inside every app already installed: a later layout is never run by them,
 * and a version that needs one asks for the installer instead.
 */
export const LAYOUT = 1;

/**
 * Where the versions downloaded by «Actualizar» live: per person, outside the app, so it works with
 * an app that is read-only or another person's. Inside: one folder per version, `current` (the
 * version that runs, one line) and, while a switch is under way, `pending` and `pending.beat`.
 */
export const versionsDirOf = (userHome: string): string => posix.join(userHome, 'Library', 'Application Support', 'Battuta', 'versions');

/**
 * The app's two scripts, written by the build. Both find the bundle from their own place (the
 * links to them followed) and hand it over in BATTUTA_APP; `exec` keeps the pid, so launchd still sees
 * its own job (isSupervised).
 *
 * - `Contents/Resources/bin/battuta`: the command line, and what the autostart job runs.
 * - `Contents/MacOS/Battuta`: the icon, which runs the launcher (src/launcher.ts).
 *
 * They are frozen inside every app already installed, so they rely on nothing of the caller: their
 * own tools come from /usr/bin and /bin (a GNU `stat` first on the PATH means something else), and
 * the caller's PATH is given back only to Battuta.
 *
 * Which copy they run: the version named by `versions/current` when it checks out and is newer
 * than the app's own, else the app's. It checks out when the folders, the version and the files it
 * runs belong to this person, are no links, nobody else can write them (nor an ACL lets them), its
 * VERSION and LAYOUT say what this script expects, and its node answers `--version`. A newer
 * installer therefore wins over an older download, and anything odd falls back to the app.
 *
 * While a switch is under way the helper keeps `versions/pending` («step from to pid») and touches
 * `pending.beat` every couple of seconds; it writes `current` before it says `switched`, both by
 * rename. `pending` is read first, and the version a switch tries is its `to`, never `current`. The
 * helper counts as alive only with its pid alive (not 0 or 1) and a beat between 2 s ahead and 15 s
 * old: after a power cut the pid may belong to another process. Then:
 * - `switched` with the helper alive: `to`, the helper's try;
 * - `copying`/`copied` with the helper alive: nothing starts until the switch is made; past two
 *   minutes it gives up with a message instead of starting a second writer on the data;
 * - `rolling-back`, the helper gone, or a step this script does not know: back to `from`, which
 *   finishes the way back (it restores the data before opening anything). A `from` not newer than
 *   the app's own copy is the app. A valid `from` missing or damaged stops with a message asking for
 *   the latest installer (an app at `from` or later then runs, being the app's own copy), rather
 *   than run an older copy on data a newer one touched. A `from` that is not a version at all (a
 *   damaged `pending`) runs the app: nothing else could, and no installer would clear the file.
 *
 * What the helper must keep to: write `current` before saying `switched`; say
 * `rolling-back` only once it no longer writes data; delete the `from` folder only after `pending`
 * is gone. A stop is shown in a dialog from the icon (BATTUTA_NO_DIALOG=1 turns it off, for tests)
 * and in the log from the command line and the autostart job; its language comes from LANG, or
 * from the system's locale when LANG is not set (the Finder and launchd set none).
 */
const script = (up: string, file: string, icon: boolean) => `#!/bin/sh
set -f
OPATH="\${PATH-}"
PATHSET="\${PATH+1}"
PATH=/usr/bin:/bin
export PATH
LOC="\${LANG:-}"
[ -n "$LOC" ] || LOC="$(defaults read -g AppleLocale 2>/dev/null)"
case "$LOC" in es*) ES=1 ;; *) ES="" ;; esac
fail() {
  if [ -n "$ES" ]; then m="$1"; else m="$2"; fi
  echo "Battuta: $m" >&2
${icon ? `  if [ -z "\${BATTUTA_NO_DIALOG:-}" ] && [ -x /usr/bin/osascript ]; then
    /usr/bin/osascript - "$m" >/dev/null 2>&1 <<'OSA'
on run argv
  display alert "Battuta" message (item 1 of argv) as critical
end run
OSA
  fi
` : ''}  exit 1
}

f="$0"
while [ -L "$f" ]; do
  l="$(readlink "$f")"
  case "$l" in /*) f="$l" ;; *) f="$(dirname -- "$f")/$l" ;; esac
done
APP="$(CDPATH= cd -- "$(dirname -- "$f")/${up}" 2>/dev/null && pwd)"
RES="$APP/Contents/Resources"
[ -n "$APP" ] && [ -x "$RES/node/bin/node" ] || fail "no se encuentra la app de este script ($0)." "cannot find the app this script belongs to ($0)."
export BATTUTA_APP="$APP"
RUN="$RES"
LAYOUT=${LAYOUT}
ME="$(id -u)"
DARWIN=""; [ "$(uname)" = Darwin ] && DARWIN=1
V=""
[ -n "\${HOME:-}" ] && V="$HOME/Library/Application Support/Battuta/versions"

valid() {
  printf '%s\\n' "$1" | grep -Eqx '(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})\\.(0|[1-9][0-9]{0,5})'
}
# $1 newer than $2, field by field (both valid).
newer() {
  a1=\${1%%.*}; r=\${1#*.}; a2=\${r%%.*}; a3=\${r#*.}
  b1=\${2%%.*}; r=\${2#*.}; b2=\${r%%.*}; b3=\${r#*.}
  [ "$a1" -ne "$b1" ] && { [ "$a1" -gt "$b1" ]; return; }
  [ "$a2" -ne "$b2" ] && { [ "$a2" -gt "$b2" ]; return; }
  [ "$a3" -gt "$b3" ]
}
# This person's, not a link, and nobody else can write it (nor an ACL lets them, on macOS).
mine() {
  m="$1"
  set -- $(ls -ldn "$m" 2>/dev/null)
  [ -n "\${1:-}" ] || return 1
  case "$1" in l*|?????w*|????????w*) return 1 ;; esac
  [ "$3" = "$ME" ] || return 1
  [ -z "$DARWIN" ] && return 0
  case "$(ls -lde "$m" 2>/dev/null)" in *" allow "*) return 1 ;; esac
}
line() { l=""; [ -f "$1" ] && mine "$1" && IFS= read -r l < "$1"; printf '%s' "$l"; }
usable() {
  valid "$1" || return 1
  d="$V/$1"
  mine "\${V%/versions}" && mine "$V" && mine "$d" && mine "$d/node" && mine "$d/node/bin" && mine "$d/node/bin/node" && mine "$d/app" \\
    && mine "$d/app/src" && mine "$d/app/src/${file}" && mine "$d/app/packaged.json" || return 1
  [ "$(line "$d/VERSION")" = "$1" ] && [ "$(line "$d/LAYOUT")" = "$LAYOUT" ] || return 1
  [ -x "$d/node/bin/node" ] && "$d/node/bin/node" --version >/dev/null 2>&1
}
mtime() { if [ -n "$DARWIN" ]; then stat -f %m "$1"; else stat -c %Y "$1"; fi; }
helper_alive() {
  case "$1" in ''|*[!0-9]*|0|1) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  [ -f "$V/pending.beat" ] && mine "$V/pending.beat" || return 1
  t="$(mtime "$V/pending.beat" 2>/dev/null)" || return 1
  age=$(( $(date +%s) - t ))
  [ "$age" -ge -2 ] && [ "$age" -le 15 ]
}
# The fields of pending, in a function of its own: the script's arguments stay as they came.
fields() { step="\${1:-}"; from="\${2:-}"; to="\${3:-}"; pid="\${4:-}"; }
# Back to where a switch came from.
back() {
  valid "$1" || { RUN="$RES"; return; }
  newer "$1" "$own" || { RUN="$RES"; return; }
  usable "$1" && { RUN="$V/$1"; return; }
  fail "una actualización se cortó y la versión anterior ($1) falta o está dañada. Instala Battuta con el instalador más reciente (la $1 o posterior); tus datos se conservan." \\
    "an update was interrupted and the previous version ($1) is missing or damaged. Install Battuta with the latest installer ($1 or later); your data is kept."
}

if [ -n "$V" ] && [ -d "$V" ]; then
  own=""; [ -f "$RES/VERSION" ] && IFS= read -r own < "$RES/VERSION"
  valid "$own" || own=0.0.0
  waited=0
  while :; do
    p="$(line "$V/pending")"
    if [ -z "$p" ]; then
      cur="$(line "$V/current")"
      if valid "$cur" && newer "$cur" "$own" && usable "$cur"; then RUN="$V/$cur"; fi
      break
    fi
    fields $p
    case "$step" in
      switched)
        if helper_alive "$pid" && valid "$to" && newer "$to" "$own" && usable "$to"; then RUN="$V/$to"; else back "$from"; fi
        break ;;
      copying|copied)
        if helper_alive "$pid"; then
          [ "$waited" -lt 120 ] || fail "Battuta se está actualizando. Vuelve a abrirla en un momento." "Battuta is updating. Open it again in a moment."
          sleep 1; waited=$((waited + 1)); continue
        fi
        back "$from"; break ;;
      *) back "$from"; break ;;
    esac
  done
fi
if [ -n "$PATHSET" ]; then PATH="$OPATH"; export PATH; else unset PATH; fi
exec "$RUN/node/bin/node" "$RUN/app/src/${file}" "$@"
`;
export const entryScript = (): string => script('../../..', 'main.ts', false);
export const iconScript = (): string => script('../..', 'launcher.ts', true);
