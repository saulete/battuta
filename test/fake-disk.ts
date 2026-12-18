import { writeWithFolder } from '../src/system/fsinfo.ts';
import { readTextCapped, listFolders } from '../src/system/library-files.ts';
import type { FakeDisk } from '../src/engine/fake.ts';

/** The real disk for a fake engine that writes a script's files or reads a plugin's manifest. */
export const fakeDisk: FakeDisk = {
  write: (path, bytes) => writeWithFolder(path, bytes),
  readText: (path, max) => readTextCapped(path, max),
  listFolders: (path) => listFolders(path),
};
