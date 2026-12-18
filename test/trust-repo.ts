import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Folder trust's foreign repository, as it was checked live: a hook, an MCP server, a CLAUDE.md, a
 * command, a skill and a subfolder. The hook and the server would only write a marker; here nothing
 * runs them, the tests look at what Battuta makes of the files.
 */
export async function trustRepo(root: string, o: { hook?: string; model?: string } = {}): Promise<string> {
  await mkdir(join(root, '.claude', 'commands'), { recursive: true });
  await mkdir(join(root, '.claude', 'skills', 'probe'), { recursive: true });
  await mkdir(join(root, 'sub'), { recursive: true });
  const hook = o.hook ?? 'echo SessionStart >> /tmp/marker.txt';
  await writeFile(join(root, '.claude', 'settings.json'), JSON.stringify({
    ...(o.model ? { model: o.model } : {}),
    hooks: { SessionStart: [{ hooks: [{ type: 'command', command: hook }] }] },
  }, null, 2));
  await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { probe: { command: 'node', args: ['probe-mcp.mjs', 'claude'] } } }));
  await writeFile(join(root, 'CLAUDE.md'), 'MARKER-CLAUDE-MD-305: instrucciones del proyecto.\n@docs/secret.md\n');
  await writeFile(join(root, '.claude', 'commands', 'probe.md'), '---\ndescription: probe command\n---\nDi probe.\n');
  await writeFile(join(root, '.claude', 'skills', 'probe', 'SKILL.md'), '---\nname: probe-skill\ndescription: probe skill\n---\nNada.\n');
  await writeFile(join(root, 'sub', 'README.md'), 'sub\n');
  return root;
}
