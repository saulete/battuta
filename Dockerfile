# Battuta on a server (a container with a persistent volume at /data).
# The base image by its digest (its tag beside it): a rebuild takes the same bytes, and Dependabot
# proposes the next digest (.github/dependabot.yml).
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# git and gh for projects; python3, make and g++ to build the terminal (node-pty); ripgrep, procps
# and lsof for the agents and the worktree sweep; util-linux for setpriv (drop root after preparing
# the volume).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git python3 make g++ ripgrep procps lsof util-linux openssh-client \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# The dependencies first, from the two manifests alone: a change of code builds again from the
# `COPY . .` below and reuses this layer. npm ci leaves the package's own scripts out here (its
# `prepare` builds the page, and the code is not here yet) and `npm rebuild` then runs the
# dependencies' (node-pty's build, as package.json's allowScripts says).
# The Claude Agent SDK and its Claude Code are not part of the image: they are removed in
# the same step that installs them, and the build fails if any is left. Battuta downloads them from
# the npm registry at the first start, at the version and integrity of package-lock.json, and keeps
# them on the volume (BATTUTA_HOME/sdk, once per installation): a restart does not download again.
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts && npm rebuild && npm cache clean --force \
 && rm -rf /app/node_modules/@anthropic-ai/claude-agent-sdk /app/node_modules/@anthropic-ai/claude-agent-sdk-* \
 && ! ls -d /app/node_modules/@anthropic-ai/claude-agent-sdk* 2>/dev/null

# Then the code, and what npm ci's `prepare` did with it: the page, built (its git hooks have no
# repository here). Battuta puts the SDK copy's Claude Code last on the PATH of its own terminal and
# sessions; never on the image's PATH, which root uses at start. A login shell (the Terminal's
# `sh -l`) gets its PATH from /etc/profile, which drops it: the profile.d file puts it back, for
# Battuta's user only.
COPY . .
RUN node scripts/build-web.ts \
 && install -m 0644 /app/src/container-profile.sh /etc/profile.d/battuta-sdk.sh

# Everything that must survive a redeploy lives on the volume.
ENV HOME=/data/home \
    BATTUTA_HOME=/data/home/.battuta \
    CLAUDE_CONFIG_DIR=/data/home/.claude \
    BATTUTA_CLONE_DIR=/data/home/projects \
    BATTUTA_LISTEN_HOST=0.0.0.0 \
    BATTUTA_PORT=8790 \
    BATTUTA_CONTAINER=1
EXPOSE 8790

# As root: prepare the home folder and the system programs on Ajustes › Servidor's list. It never
# blocks the start. Then Battuta as the unprivileged «node» user, with no way back to root: no
# setuid program raises it (--no-new-privs) and no capability is left to gain (--bounding-set=-all).
# The folders are made at start, never in the image: a volume must not receive folders it did not make.
# The list is saved only by whoever administers Battuta (Ajustes › Servidor); it lives in the
# volume, which Battuta's user writes, and holds only Debian package names from the image's sources.
CMD ["sh", "-c", "node /app/src/container-setup.ts; exec setpriv --reuid=node --regid=node --init-groups --no-new-privs --bounding-set=-all node /app/src/main.ts start --background"]
