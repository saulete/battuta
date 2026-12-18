import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  findTranscript, listSubagents, listSubagentsOf, listTranscripts, plainTranscript, readFirstCwd, readFirstLines, readFrom, readRegistry, readTail, registryExists,
} from './claude-files.ts';
import { stat } from './fsinfo.ts';
import type { ConversationReader, ConversationRef } from '../core/conversation-reader.ts';

const SESSION_ID = /^[A-Za-z0-9-]{1,80}$/;
const AGENT_ID = /^[A-Za-z0-9]{1,80}$/;
/** One folder name, never a way out of the projects folder. */
const plainName = (s: string) => !!s && s !== '.' && s !== '..' && !/[\\/\0]/.test(s);
const notFound = () => Object.assign(new Error('not-found'), { code: 'ENOENT' });

/** The reader door on the Mac: the person's conversations, read directly. */
export function localConversationReader(claudeHome: string): ConversationReader {
  const root = join(claudeHome, 'projects');
  const pathOf = async (c: ConversationRef): Promise<string> => {
    if (!SESSION_ID.test(c.sessionId)) throw notFound();
    // Only a session's own conversation is found without its slug.
    if (c.slug === undefined) {
      const found = c.agentId === undefined ? await findTranscript(claudeHome, c.sessionId) : null;
      if (!found) throw notFound();
      return found;
    }
    if (!plainName(c.slug)) throw notFound();
    if (c.agentId === undefined) return join(root, c.slug, `${c.sessionId}.jsonl`);
    if (!AGENT_ID.test(c.agentId)) throw notFound();
    return join(root, c.slug, c.sessionId, 'subagents', `agent-${c.agentId}.jsonl`);
  };
  return {
    async list() {
      return (await listTranscripts(claudeHome)).map((t) => ({ sessionId: t.sessionId, slug: t.slug, key: t.path, size: t.size, mtimeMs: t.mtimeMs }));
    },
    async subagents() {
      return (await listSubagents(claudeHome)).map((t) => ({ sessionId: t.sessionId, slug: t.slug, agentId: t.agentId, agentType: t.agentType, toolUseId: t.toolUseId, description: t.description, spawnDepth: t.spawnDepth, model: t.model, finished: t.finished, key: t.path, size: t.size, mtimeMs: t.mtimeMs }));
    },
    async subagentsOf(sessionId) {
      return (await listSubagentsOf(claudeHome, sessionId)).map((t) => ({ sessionId: t.sessionId, slug: t.slug, agentId: t.agentId, agentType: t.agentType, toolUseId: t.toolUseId, description: t.description, spawnDepth: t.spawnDepth, model: t.model, finished: t.finished, key: t.path, size: t.size, mtimeMs: t.mtimeMs }));
    },
    async find(sessionId) {
      const path = await findTranscript(claudeHome, sessionId);
      const st = path ? await stat(path) : null;
      return path && st ? { sessionId, slug: basename(dirname(path)), key: path, size: st.size, mtimeMs: st.mtimeMs } : null;
    },
    tail: async (c, maxBytes) => readTail(await pathOf(c), maxBytes),
    head: async (c, maxBytes) => readFirstLines(await pathOf(c), maxBytes),
    firstCwd: async (c) => readFirstCwd(await pathOf(c)),
    readFrom: async (c, offset, maxBytes) => readFrom(await pathOf(c), offset, maxBytes),
    async registry(opts = {}) {
      const check = opts.checkStart ? new Set(opts.checkStart) : null;
      return readRegistry(claudeHome, check ? (id) => check.has(id) : undefined, opts.strict);
    },
    async registryPresent() {
      return registryExists(claudeHome);
    },
    async listable() {
      // No projects folder yet: nothing to list, truly. Any other failure: it could not be read now.
      try { await readdir(root); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
    },
    async locate(sessionId) {
      return findTranscript(claudeHome, sessionId);
    },
    async locatePlain(sessionId) {
      return plainTranscript(claudeHome, sessionId);
    },
  };
}
