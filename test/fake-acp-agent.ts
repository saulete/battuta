import * as acp from '@agentclientprotocol/sdk';
import type { AcpLink } from '../src/engine/acp/acp-engine.ts';

/**
 * A fake ACP agent for tests, made with the official SDK and connected in the same process:
 * each prompt runs the script its text names. No process, no network.
 *
 * Script words in a prompt:
 *   "hello"    → «Hola» in two chunks, with a thought before
 *   "write"    → a write tool call with a diff (asks permission first), then text
 *   "shell"    → an execute tool call (asks permission), then its result
 *   "fetch"    → a fetch of a web page (asks permission), then its result
 *   "slow"     → waits until cancelled (or 2 s), then ends «cancelled»
 *   "usage"    → a usage_update with a cost in USD (0.10, then 0.25 on the next one)
 *   "euros"    → a usage_update with a cost in EUR
 *   "tokens"   → the answer carries ACP's unstable `usage` (120 in, 30 out of which 5 thought, 900 read)
 *   "fs"       → asks the client to read a file, write a file and open a terminal (all must fail)
 *   "die"      → the agent goes away mid-turn
 *   "early"    → asks permission for a write before announcing the call
 *   "opencode" → as OpenCode does: the call announced empty, filled in an update, then asked
 *   "wait"     → asks permission for a shell and waits for the answer (or a cancel)
 *   "child"    → asks permission for a subagent's shell, as OpenCode 2.3 does
 *   "twofiles" → an edit of two files (one outside the folder), asking permission
 *   "twice"    → as OpenCode 2.3 does: the same edit asked twice, 4 ms apart, before any answer
 *   "twicelater" → the same edit asked again after its first answer
 *   "twoasks"  → two different edits asked at once (two ids)
 *   "compacts" → as OpenCode 2.3's /compact: a usage, then its summary started and completed
 */
export interface FakeAgentOptions {
  /** Announced in initialize. */
  close?: boolean;
  steering?: boolean;
  /** Its own `_meta` in initialize, in place of the one `steering` gives (a malformed one, say). */
  initMeta?: Record<string, unknown> | null;
  /** `_session/steering` fails. */
  steeringFails?: boolean;
  loadSession?: boolean;
  /** Announces session/resume. */
  resume?: boolean;
  /** Takes MCP servers over HTTP (default true). */
  http?: boolean;
  /** session/load and session/resume fail: it no longer has the conversation. */
  forgot?: boolean;
  /** The agent's own options (model, mode, thought_level). */
  configOptions?: acp.SessionConfigOption[];
  /** `session/new` never answers (a mute agent). */
  mute?: boolean;
  /** `initialize` never answers. */
  muteInit?: boolean;
  /** Its permission options have no «once»: only «always» ones. */
  noOnce?: boolean;
  /** Its process takes this long to end once killed (a real one does). */
  killDelayMs?: number;
  /**
   * As OpenCode 2.3 offers the effort: an option `effort` of category `thought_level`, only for
   * the model chosen now, with that model's own values and the value it starts at. A model missing here
   * has none. A value it does not offer is refused, as a real agent does.
   */
  efforts?: Record<string, { values: string[]; current: string }>;
  /** The category it offers the effort under (default `thought_level`, OpenCode's). */
  effortCategory?: string;
  /** Setting the effort to one of these values fails (`session/set_config_option` answers an error). */
  effortRefused?: string[];
}

export interface FakeAgent {
  link: AcpLink;
  /** What it was asked and answered, in order. */
  log: { method: string; params?: unknown; result?: unknown; error?: string }[];
  /** Permission answers it got (option ids). */
  answers: string[];
  /** Errors it got back when it asked the client for files or a terminal. */
  refused: string[];
  /** What came by OpenCode's steering extension. */
  steered: string[];
  killed: boolean;
  /** The client said in initialize that it shows forms (`elicitation.form`). */
  formElicitation?: boolean;
}

export function fakeAgent(o: FakeAgentOptions = {}): FakeAgent {
  let exit!: () => void;
  const exited = new Promise<void>((r) => { exit = r; });
  const state: FakeAgent = { link: undefined as unknown as AcpLink, log: [], answers: [], refused: [], steered: [], killed: false };
  let cancel: (() => void) | null = null;
  let spent = 0;
  /** The options with the effort of the model chosen now (none when that model has none). */
  const withEffort = (c: acp.SessionConfigOption[]): acp.SessionConfigOption[] => {
    if (!o.efforts) return c;
    const model = (c.find((x) => x.category === 'model') as { currentValue?: unknown } | undefined)?.currentValue;
    const e = typeof model === 'string' ? o.efforts[model] : undefined;
    const rest = c.filter((x) => x.id !== 'effort');
    return e ? [...rest, { id: 'effort', name: 'Effort', category: o.effortCategory ?? 'thought_level', type: 'select', currentValue: e.current, options: e.values.map((v) => ({ value: v, name: v })) } as acp.SessionConfigOption] : rest;
  };
  let config = withEffort(o.configOptions ?? []);
  const update = (client: acp.AgentContext, sessionId: string, u: acp.SessionUpdate) => client.notify('session/update', { sessionId, update: u });
  const ask = async (client: acp.AgentContext, sessionId: string, toolCall: acp.ToolCallUpdate) => {
    const r = await client.request('session/request_permission', {
      sessionId, toolCall,
      options: o.noOnce
        ? [{ optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'never', name: 'Always reject', kind: 'reject_always' }]
        : [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    });
    const chosen = r.outcome.outcome === 'selected' ? r.outcome.optionId : 'cancelled';
    state.answers.push(chosen);
    return chosen;
  };
  const app = acp.agent()
    .onRequest('initialize', async ({ params }) => {
      state.log.push({ method: 'initialize' });
      // As OpenCode reads it: a form is shown only to a client that says so.
      const caps = (params as { clientCapabilities?: { elicitation?: { form?: unknown } } } | undefined)?.clientCapabilities;
      state.formElicitation = caps?.elicitation?.form !== undefined && caps.elicitation.form !== null;
      if (o.muteInit) await new Promise(() => {});
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: !!o.loadSession, mcpCapabilities: { http: o.http !== false, sse: false }, sessionCapabilities: { ...(o.close ? { close: {} } : {}), ...(o.resume ? { resume: {} } : {}) } },
        ...('initMeta' in o ? { _meta: o.initMeta } : o.steering ? { _meta: { steering: { supported: true } } } : {}),
      };
    })
    .onRequest('session/new', async ({ params }) => {
      state.log.push({ method: 'session/new', params });
      if (o.mute) await new Promise(() => {});
      return { sessionId: 'agent-session-1', configOptions: config };
    })
    .onRequest('session/set_config_option', ({ params }) => {
      state.log.push({ method: 'session/set_config_option', params });
      const p = params as { configId: string; value: unknown };
      const option = config.find((c) => c.id === p.configId) as { options?: { value: string }[] } | undefined;
      if (o.efforts && option?.options && !option.options.some((x) => x.value === p.value)) throw new Error(`not offered: ${p.configId}=${String(p.value)}`);
      if (p.configId === 'effort' && o.effortRefused?.includes(String(p.value))) throw new Error(`refused: effort=${String(p.value)}`);
      config = config.map((c) => (c.id === p.configId ? { ...c, currentValue: p.value } as acp.SessionConfigOption : c));
      // Another model: its own effort, at the value it starts at.
      if (p.configId === 'model') config = withEffort(config.filter((c) => c.id !== 'effort'));
      return { configOptions: config };
    })
    .onRequest('session/close', ({ params }) => { state.log.push({ method: 'session/close', params }); return {}; })
    .onRequest('_session/steering', (v: unknown) => v as { sessionId: string; prompt: { type: string; text?: string }[] }, ({ params }) => {
      if (o.steeringFails) throw new Error('steering refused');
      state.steered.push(params.prompt.map((p) => p.text ?? '').join(' '));
      return {};
    })
    // A loaded conversation is told again: the person's message and the answer of then.
    .onRequest('session/load', async ({ params, client }) => {
      state.log.push({ method: 'session/load', params });
      if (o.forgot) throw new Error('no such session');
      await update(client, params.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'pregunta de ayer' } });
      await update(client, params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'respuesta de ayer' } });
      return { configOptions: config };
    })
    .onRequest('session/resume', ({ params }) => { state.log.push({ method: 'session/resume', params }); if (o.forgot) throw new Error('no such session'); return { configOptions: config }; })
    .onNotification('session/cancel', () => { state.log.push({ method: 'session/cancel' }); cancel?.(); })
    .onRequest('session/prompt', async ({ params, client }) => {
      const text = params.prompt.map((p) => (p.type === 'text' ? p.text : '')).join(' ');
      state.log.push({ method: 'session/prompt', params: text });
      const sid = params.sessionId;
      if (/\bhello\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'pensando' } });
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Ho' } });
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'la' } });
      }
      if (/\bwrite\b/.test(text)) {
        const tc = { toolCallId: 'w1', title: 'write', kind: 'edit' as const, status: 'pending' as const, locations: [{ path: '/w/notes.md' }], rawInput: { filePath: '/w/notes.md', content: 'hi' }, content: [{ type: 'diff' as const, path: '/w/notes.md', oldText: null, newText: 'hi' }] };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc, title: 'write' });
        const chosen = await ask(client, sid, tc);
        const ok = chosen === 'once' || chosen === 'always';
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'w1', status: ok ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: ok ? 'written' : 'rejected' } }] });
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ok ? 'Hecho.' : 'No me dejaste.' } });
      }
      if (/\bearly\b/.test(text)) {
        const tc = { toolCallId: 'e1', title: 'write', kind: 'edit' as const, status: 'pending' as const, locations: [{ path: '/w/early.md' }], rawInput: { filePath: '/w/early.md' } };
        await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'e1', status: 'completed' });
      }
      if (/\bopencode\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'tool_call', toolCallId: 'o1', title: 'write', kind: 'edit', status: 'pending', locations: [], rawInput: {} });
        const filled = { toolCallId: 'o1', status: 'in_progress' as const, kind: 'edit' as const, title: 'write', locations: [{ path: '/w/o.md' }], rawInput: { filePath: '/w/o.md', content: 'x' }, content: [{ type: 'diff' as const, path: '/w/o.md', oldText: null, newText: 'x' }] };
        await update(client, sid, { sessionUpdate: 'tool_call_update', ...filled });
        await ask(client, sid, filled);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'o1', status: 'completed' });
      }
      if (/\btwofiles\b/.test(text)) {
        const tc = { toolCallId: 't2', title: 'patch', kind: 'edit' as const, status: 'pending' as const, locations: [{ path: '/w/a.md' }, { path: '/outside/b.md' }], rawInput: {} };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' });
      }
      for (const [word, ids, gapMs] of [['twice', ['d1', 'd1'], 4], ['twicelater', ['d2', 'd2'], -1], ['twoasks', ['d3', 'd4'], 4]] as const) {
        if (!new RegExp(`\\b${word}\\b`).test(text)) continue;
        const tc = (id: string) => ({ toolCallId: id, title: 'write', kind: 'edit' as const, status: 'pending' as const, locations: [{ path: `/w/${id}.md` }], rawInput: { filePath: `/w/${id}.md` } });
        for (const id of new Set(ids)) await update(client, sid, { sessionUpdate: 'tool_call', ...tc(id) });
        if (gapMs < 0) { await ask(client, sid, tc(ids[0])); await ask(client, sid, tc(ids[1])); }
        else {
          const first = ask(client, sid, tc(ids[0]));
          await new Promise((r) => setTimeout(r, gapMs));
          await Promise.all([first, ask(client, sid, tc(ids[1]))]);
        }
        for (const id of new Set(ids)) await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'completed' });
      }
      if (/\bbattutapropose\b/.test(text)) {
        // As OpenCode asks for a Battuta tool: Battuta does not free-pass it by name (no prefix of its own).
        const tc = { toolCallId: 'bp1', title: 'battuta_propose_routine', kind: 'other' as const, status: 'pending' as const, rawInput: { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'sube el informe' } };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        const chosen = await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'bp1', status: chosen === 'once' || chosen === 'always' ? 'completed' : 'failed' });
      }
      if (/\bchild\b/.test(text)) {
        // As OpenCode 2.3 asks for a subagent's call: under the parent's session, never announced
        // before (no child updates were asked for), its id and title marked with the child's.
        await ask(client, sid, { toolCallId: 'ses_child:c1', title: 'explorer: ls', kind: 'execute', status: 'pending', rawInput: { command: 'ls', workdir: '/w' }, _meta: { 'opencode/child-session': { id: 'ses_child', parentID: sid, depth: 1, title: 'explorer' } } });
      }
      // A read, as OpenCode asks for one (its tool's name and input): inside the folder, or outside it.
      for (const [word, path] of [['readin', '/w/in.txt'], ['readout', '/outside/x.txt']] as const) {
        if (!new RegExp(`\\b${word}\\b`).test(text)) continue;
        const tc = { toolCallId: `r-${word}`, name: 'read', title: 'read', kind: 'read' as const, status: 'pending' as const, locations: [{ path }], rawInput: { path } };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        const chosen = await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: tc.toolCallId, status: chosen === 'once' ? 'completed' : 'failed' });
      }
      // A question to the person, as OpenCode 2.3 asks it: a form on the client. It says the answer back.
      for (const [word, requestedSchema] of [
        ['askform', { type: 'object', properties: { color: { type: 'string', title: '¿Qué color?', oneOf: [{ const: 'red', title: 'Rojo' }, { const: 'blue', title: 'Azul' }] }, color_custom: { type: 'string', title: 'otro' }, name: { type: 'string', title: '¿Cómo se llama?' } }, required: ['color'] }],
        ['askodd', { type: 'object', properties: { f: { type: 'object', title: 'Algo raro' } } }],
      ] as const) {
        if (!new RegExp(`\\b${word}\\b`).test(text)) continue;
        if (!state.formElicitation) { await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'FORM:unsupported' } }); continue; }
        await update(client, sid, { sessionUpdate: 'tool_call', toolCallId: 'q1', name: 'question', title: 'question', kind: 'other', status: 'pending', rawInput: {} });
        const got = await client.request('elicitation/create' as never, { mode: 'form', sessionId: sid, toolCallId: 'q1', message: 'Una pregunta', requestedSchema } as never) as unknown;
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `FORM:${JSON.stringify(got)}` } });
      }
      // As OpenCode 2.3 does with its `question` tool: an answer, or a question the client declined, which
      // ends the step («The user dismissed this question») and the turn with «cancelled».
      if (/\baskquit\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Opción 1 u Opción 2: ¿cuál prefieres?' } });
        await update(client, sid, { sessionUpdate: 'tool_call', toolCallId: 'q2', name: 'question', title: 'question', kind: 'other', status: 'pending', rawInput: {} });
        const got = await client.request('elicitation/create' as never, { mode: 'form', sessionId: sid, toolCallId: 'q2', message: 'Elige', requestedSchema: { type: 'object', properties: { pick: { type: 'string', title: '¿Cuál?', oneOf: [{ const: 'a', title: 'Opción 1' }, { const: 'b', title: 'Opción 2' }] } } } } as never) as { action?: string };
        if (got.action !== 'accept') {
          await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'q2', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'The user dismissed this question' } }] });
          return { stopReason: 'cancelled' };
        }
      }
      // A question declined, after which the agent says more and only then ends with «cancelled».
      if (/\baskgoeson\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'tool_call', toolCallId: 'q3', name: 'question', title: 'question', kind: 'other', status: 'pending', rawInput: {} });
        await client.request('elicitation/create' as never, { mode: 'form', sessionId: sid, toolCallId: 'q3', message: 'Elige', requestedSchema: { type: 'object', properties: { pick: { type: 'string', title: '¿Cuál?' } } } } as never);
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Sigo con otra cosa.' } });
        return { stopReason: 'cancelled' };
      }
      // The provider refused the request after some words were out (OpenCode answers the prompt with an error).
      if (/\bproviderfails\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Voy a seguir la receta.' } });
        throw acp.RequestError.internalError({}, 'Free usage limit reached. Connect a provider or subscribe to keep going.');
      }
      if (/\bbrokenturn\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Empiezo.' } });
        throw acp.RequestError.internalError({}, 'boom');
      }
      if (/\brefuse\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'No puedo con eso.' } });
        return { stopReason: 'refusal' };
      }
      if (/\bwait\b/.test(text)) {
        const tc = { toolCallId: 'q1', title: 'rm', kind: 'execute' as const, status: 'pending' as const, rawInput: { command: 'rm -rf build' } };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        await ask(client, sid, tc);
        return { stopReason: 'cancelled' };
      }
      if (/\bshell\b/.test(text)) {
        const tc = { toolCallId: 's1', title: 'ls', kind: 'execute' as const, status: 'pending' as const, rawInput: { command: 'ls' } };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc, title: 'ls' });
        const chosen = await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 's1', status: chosen === 'once' ? 'completed' : 'failed', rawOutput: { output: 'a\nb' } });
      }
      if (/\bfetch\b/.test(text)) {
        const tc = { toolCallId: 'f1', title: 'webfetch', kind: 'fetch' as const, status: 'pending' as const, rawInput: { url: 'https://example.org/acta.pdf' } };
        await update(client, sid, { sessionUpdate: 'tool_call', ...tc });
        const chosen = await ask(client, sid, tc);
        await update(client, sid, { sessionUpdate: 'tool_call_update', toolCallId: 'f1', status: chosen === 'once' ? 'completed' : 'failed' });
      }
      if (/\busage\b/.test(text)) {
        spent += spent ? 0.15 : 0.1;
        await update(client, sid, { sessionUpdate: 'usage_update', used: 8000, size: 200_000, cost: { amount: spent, currency: 'USD' } });
      }
      if (/\beuros\b/.test(text)) await update(client, sid, { sessionUpdate: 'usage_update', used: 100, size: 1000, cost: { amount: 1, currency: 'EUR' } });
      if (/\bfs\b/.test(text)) {
        for (const [method, p] of [['fs/read_text_file', { sessionId: sid, path: '/etc/hosts' }], ['fs/write_text_file', { sessionId: sid, path: '/tmp/x', content: 'x' }], ['terminal/create', { sessionId: sid, command: 'ls' }]] as const) {
          try { await client.request(method as 'fs/read_text_file', p as never); state.refused.push(`${method}: answered`); } catch (e) { state.refused.push(`${method}: ${(e as Error).message}`); }
        }
      }
      // As OpenCode 2.3 does with its /compact, recorded in test/fixtures/opencode-2.3-compact.jsonl: the
      // measure as it was, then the summary started and completed in a `session_info_update`.
      if (/\bcompact\b/.test(text)) {
        await update(client, sid, { sessionUpdate: 'usage_update', used: 10_724, size: 200_000 });
        await update(client, sid, { sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started', messageId: 'msg_c1', reason: 'manual' } } });
        await update(client, sid, { sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed', messageId: 'msg_c1', reason: 'manual' } } });
      }
      if (/\bdie\b/.test(text)) { state.killed = true; exit(); await new Promise(() => {}); }
      if (/\bslow\b/.test(text)) {
        const cancelled = await new Promise<boolean>((r) => { cancel = () => r(true); setTimeout(() => r(false), 2000); });
        cancel = null;
        if (cancelled) return { stopReason: 'cancelled' };
      }
      if (/\btokens\b/.test(text)) return { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 25, thoughtTokens: 5, cachedReadTokens: 900, totalTokens: 1050 } } as never;
      return { stopReason: 'end_turn' };
    });
  state.link = {
    target: app,
    kill: async () => { state.killed = true; if (o.killDelayMs) await new Promise((r) => setTimeout(r, o.killDelayMs)); exit(); },
    exited,
    stderrTail: () => '',
  };
  return state;
}
