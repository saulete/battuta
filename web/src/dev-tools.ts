import { api } from './api.ts';
import { isOn } from './modules.ts';
import { appState } from './store.ts';

/** The developer tools, in the order they turn on (Worktrees needs Control de versiones on first). */
export const DEV_TOOLS = ['vcs', 'worktrees', 'terminal'] as const;

/** The ones that are on now. */
export const devToolsOn = (): string[] => DEV_TOOLS.filter((id) => isOn(id));

/**
 * Turns the developer tools on or off, and no other module. Each one apart, each answer into the page
 * as it comes: one that fails leaves the others done. The ones that failed, by id.
 */
export async function setDevTools(on: boolean): Promise<string[]> {
  const failed: string[] = [];
  for (const id of on ? DEV_TOOLS : [...DEV_TOOLS].reverse()) {
    // Off carries others with it (version control, its worktrees): what is off already is not asked again.
    if (!on && !isOn(id)) continue;
    try {
      const r = await api.setModule(id, on);
      const s = appState.value;
      if (s) appState.value = { ...s, modules: r.view };
    } catch { failed.push(id); }
  }
  return failed;
}
