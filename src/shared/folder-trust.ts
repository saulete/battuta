/** What a folder brings that runs something, as the trust dialog groups it. */
export interface FolderTrustGroups { commands: string[]; mcp: string[]; permissions: string[]; env: string[]; plugins: string[]; other: string[] }

/** What a folder brings that runs something, and whether its person trusts it as it is now. */
export interface FolderTrustView {
  /** The folder, by its real path. */
  folder: string;
  trusted: boolean;
  /** «No: abrir sin sus ajustes» was chosen for exactly this content: not asked again. */
  decided?: 'untrusted';
  files: { file: string; kind: 'settings' | 'settings-local' | 'mcp' | 'extra'; hash: string; groups: FolderTrustGroups; unreadable?: 'link' | 'broken' | 'not-object' | 'too-big' | 'denied' | 'not-a-file' }[];
  /** What the project brings that does not load without trust: 'commands', 'skills', 'agents'. */
  notLoaded: string[];
}
