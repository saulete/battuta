// A local MCP connector that only starts with its catalogue key in the environment: the test of a
// key that never goes in an argument or a file. `DEMO_KEY` is the value the catalogue field puts there.
if (process.env.DEMO_KEY !== 'secret-1') {
  console.error('mcp-env: the key is not in the environment');
  process.exit(2);
}
await import('./mcp-echo.mjs');
