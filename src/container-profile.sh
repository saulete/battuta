# Battuta's server image: installed as /etc/profile.d/battuta-sdk.sh. A login shell (the
# Terminal opens `/bin/sh -l`) reads /etc/profile, which sets PATH again and drops the folder Battuta
# had added: the volume's Claude Code (BATTUTA_HOME/sdk/bin). This puts it back, last.
# Never for root, which starts the container: its PATH never gets a folder the unprivileged user can
# write. Safe under `set -u` and with an empty PATH (no leading «:», which would mean the current
# folder).
if [ "$(id -u)" != 0 ] && [ -n "${BATTUTA_HOME:-}" ]; then
  case ":${PATH:-}:" in
    *":$BATTUTA_HOME/sdk/bin:"*) ;;
    *) PATH="${PATH:+$PATH:}$BATTUTA_HOME/sdk/bin" ;;
  esac
fi
