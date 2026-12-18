import { Readable, Writable } from 'node:stream';
import * as acp from '@agentclientprotocol/sdk';

/**
 * A tiny ACP agent over its own input and output, for the process link test. «hello» answers
 * «Hola»; «huge» sends one message over the client's size limit; «readhere» asks to read a file of its
 * folder as OpenCode does and says whether it was let: «LEIDO» or «NEGADO».
 */
const stream = acp.ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>);
acp.agent()
  .onRequest('initialize', () => ({ protocolVersion: 1, agentCapabilities: {} }))
  .onRequest('session/new', () => ({ sessionId: 'stdio-1' }))
  .onRequest('session/prompt', async ({ params, client }) => {
    const text = params.prompt.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
    if (text.includes('readhere')) {
      const path = `${process.cwd()}/in.txt`;
      const toolCall = { toolCallId: 'r1', name: 'read', title: 'read', kind: 'read' as const, status: 'pending' as const, locations: [{ path }], rawInput: { path } };
      const r = await client.request('session/request_permission', { sessionId: params.sessionId, toolCall, options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] }) as { outcome: { outcome: string; optionId?: string } };
      const let_ = r.outcome.outcome === 'selected' && r.outcome.optionId === 'once';
      await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: let_ ? 'LEIDO' : 'NEGADO' } } });
    } else if (text.includes('huge')) process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'stdio-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(9 * 1024 * 1024) } } } })}\n`);
    else await client.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hola' } } });
    return { stopReason: 'end_turn' };
  })
  .connect(stream);
