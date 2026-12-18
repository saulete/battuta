#!/usr/bin/env node
// The entry stays `main.ts` (the app, autostart and the other-instances check know that name). The
// stdio bridge is loaded alone, without the server's wiring; everything else is the CLI.
if (process.argv[2] === 'mcp') {
  const { runMcpBridge, BridgeError } = await import('./mcp/bridge.ts');
  try {
    await runMcpBridge(process.env, { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
  } catch (e) {
    console.error(e instanceof BridgeError ? e.message : `battuta mcp: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
} else {
  await import('./cli-main.ts');
}
