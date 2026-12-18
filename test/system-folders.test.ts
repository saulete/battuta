import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemFolder, personalFolder } from '../src/system/system-folders.ts';

/**
 * A system folder is never a project nor indexed: a home folder as a whole, the folder of the
 * accounts, a disk's root, what hangs from any account's Library, AppData, .local, snap, Applications,
 * .config, .cache or .var, and the system's own folders. A real project inside a home is none of these,
 * nor one in a cloud drive's folder or in a folder made inside a temporary one. The same rule on macOS,
 * Linux and Windows, for whichever person's home.
 */

test('macOS: the home, the accounts folder, a volume and the system are system folders; a project in the home is not', () => {
  const sys = (p: string) => systemFolder(p, { homes: ['/Users/ana'], platform: 'darwin' });
  for (const p of ['/', '/Users', '/Users/ana', '/Users/luis', '/Volumes', '/Volumes/Disco', '/Users/ana/Library', '/Users/ana/Library/Logs', '/Users/ana/Library/Group Containers/x', '/Users/ana/Applications', '/System', '/Library/Caches', '/Applications', '/private/var/log', '/var', '/tmp', '/private/tmp', '/usr/local', '/etc',
    // Any account's, not only the person's.
    '/Users/luis/Library/Caches', '/Users/luis/.local/share', '/Users/ana/.config', '/Users/ana/.cache/x', '/Users/ana/.var/app',
    // The per-person stores under var/folders, and the folder itself.
    '/private/var/folders', '/private/var/folders/ab', '/private/var/folders/ab/cd/C/x', '/var/folders/ab/cd/T',
    '/nix/store/x', '/Users/ana/Library/CloudStorage', '/Users/ana/Library/CloudStorage/OneDrive-Personal', '/Users/ana/Library/Mobile Documents/com~apple~CloudDocs']) {
    assert.equal(sys(p), true, p);
  }
  for (const p of ['/Users/ana/Projects/x', '/Users/ana/Documents/informe', '/Users/ana/Projects/x/Library', '/Volumes/Disco/proyecto', '/Users/luis/Projects/y',
    // A project in a cloud drive's folder: the drive's root is not one, what hangs from it is.
    '/Users/ana/Library/CloudStorage/OneDrive-Personal/Clientes/acme', '/Users/ana/Library/Mobile Documents/com~apple~CloudDocs/Notas',
    // A company's OneDrive (its name after a dash) and a project named like a domain.
    '/Users/ana/Library/CloudStorage/OneDrive-EjemploLLC/Proyectos/tienda.es', '/Users/ana/Library/CloudStorage/Dropbox-Equipo/x',
    // A folder made inside the temporary one, as under /tmp.
    '/private/var/folders/ab/cd/T/battuta-test-x', '/tmp/proyecto']) {
    assert.equal(sys(p), false, p);
  }
  // Case does not hide it on a case-insensitive system.
  assert.equal(sys('/users/ANA/library/caches'), true);
});

test('Linux and the server\'s container: homes under /home, /var/home, a domain\'s, /root; .local, snap, .config; a project under a home is not', () => {
  const sys = (p: string) => systemFolder(p, { homes: ['/data/home'], platform: 'linux' });
  for (const p of ['/', '/home', '/home/ana', '/root', '/data/home', '/data/home/.local/share/x', '/data/home/snap/firefox', '/mnt/usb', '/media/ana/USB', '/run/media/ana/USB', '/var/log', '/var/lib/x', '/proc', '/tmp',
    '/home/ana/.local/share', '/home/ana/snap/x', '/home/ana/.cache', '/home/ana/.config/x', '/var/home', '/var/home/ana', '/home/EMPRESA/ana', '/home/EMPRESA/ana/.local',
    '/snap/core', '/var/snap/x', '/lib/x', '/lib64', '/nix/store/abc',
    // WSL: Windows' accounts seen from Linux.
    '/mnt/c', '/mnt/c/Users', '/mnt/c/Users/ana', '/mnt/c/Users/ana/AppData/Roaming', '/mnt/c/Windows/System32']) {
    assert.equal(sys(p), true, p);
  }
  for (const p of ['/data/home/projects/x', '/home/ana/Projects/x', '/media/ana/USB/proyecto', '/data', '/srv/proyectos/x', '/var/home/ana/Projects/x', '/home/EMPRESA/ana/Projects/x', '/mnt/c/Users/ana/Projects/x', '/tmp/proyecto']) {
    assert.equal(sys(p), false, p);
  }
  // Case matters on Linux: /data/home/library is someone's folder, not a system one.
  assert.equal(sys('/data/home/library'), false);
});

test('HOME=/data (a server whose home is the volume\'s root): the home is a system folder, its projects are not', () => {
  const sys = (p: string) => systemFolder(p, { homes: ['/data'], platform: 'linux' });
  assert.equal(sys('/data'), true);
  assert.equal(sys('/data/.local/share'), true);
  assert.equal(sys('/data/projects/x'), false);
  assert.equal(sys('/data/home/projects/x'), false);
});

test('Windows: a drive, C:\\Users, a home, AppData and the system folders, short names too; a project in the home is not', () => {
  const sys = (p: string) => systemFolder(p, { homes: ['C:\\Users\\Ana'], platform: 'win32' });
  for (const p of ['C:\\', 'D:\\', 'C:\\Users', 'C:\\Users\\Ana', 'c:\\users\\luis', 'C:\\Users\\Ana\\AppData\\Local\\Temp', 'C:\\Users\\Ana\\AppData\\Roaming\\x', 'C:\\Windows\\System32', 'C:\\Program Files\\x', 'C:\\Program Files (x86)', 'C:\\ProgramData\\x', '\\\\servidor\\compartido',
    'C:\\Windows.old\\x', 'C:\\Documents and Settings\\Ana', 'C:\\PROGRA~1\\x', 'C:\\PROGRA~2', 'C:\\Users\\Ana\\.config']) {
    assert.equal(sys(p), true, p);
  }
  for (const p of ['C:\\Users\\Ana\\Projects\\x', 'D:\\trabajo\\x', 'C:\\Users\\Ana\\Documents\\informe', '\\\\servidor\\compartido\\proyecto',
    // A folder made inside the temporary one, as under /tmp: tests and scratch work live there.
    'C:\\Users\\Ana\\AppData\\Local\\Temp\\battuta-test-x']) {
    assert.equal(sys(p), false, p);
  }
});

test('Downloads, Desktop and Documents are the person\'s: not system folders, but not a project by a session alone either', () => {
  for (const [platform, home, sep] of [['darwin', '/Users/ana', '/'], ['linux', '/home/ana', '/'], ['win32', 'C:\\Users\\Ana', '\\']] as const) {
    for (const d of ['Downloads', 'Desktop', 'Documents']) {
      const p = `${home}${sep}${d}`;
      assert.equal(systemFolder(p, { homes: [home], platform }), false, `${p} is indexed if added by hand`);
      assert.equal(personalFolder(p, { homes: [home], platform }), true, `${p} is no project by a session`);
    }
    assert.equal(personalFolder(`${home}${sep}Documents${sep}informe`, { homes: [home], platform }), false, 'a folder inside it is');
  }
});
