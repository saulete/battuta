import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, symlink, stat } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { Files } from '../src/system/files.ts';
import { tempDir } from './helpers.ts';

async function fixture() {
  const t = await tempDir();
  const root = join(t.dir, 'repo');
  await mkdir(join(root, 'src'), { recursive: true });
  await mkdir(join(root, '.git'), { recursive: true });
  await mkdir(join(root, 'node_modules', 'x'), { recursive: true });
  await writeFile(join(root, 'README.md'), '# Hola\n');
  await writeFile(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  await writeFile(join(root, '.git', 'config'), '[core]\n');
  await writeFile(join(t.dir, 'secret.txt'), 'no');
  return { ...t, root, files: new Files(root, join(t.dir, 'trash')) };
}

test('list shows the folder without .git or node_modules, folders first', async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.files.list('')).map((e) => [e.name, e.kind]), [['src', 'dir'], ['README.md', 'file']]);
    assert.deepEqual((await f.files.list('src')).map((e) => e.path), ['src/a.ts']);
  } finally { await f.cleanup(); }
});

test('nothing outside the root, nothing inside .git, symlinks resolved first', async () => {
  const f = await fixture();
  try {
    for (const bad of ['../secret.txt', '/etc/hosts', 'src/../../secret.txt', '.git/config', '.GIT/config', '.Git/config', 'src/../.git/config', 'a\0b']) {
      await assert.rejects(f.files.read(bad), /outside|forbidden/, bad);
      await assert.rejects(f.files.write(bad, 'x', null), /outside|forbidden/, bad);
      await assert.rejects(f.files.upload(bad, Buffer.from('x')), /outside|forbidden/, bad);
    }
    // The same case-insensitive wall in the two other doors: the entry itself and the link.
    await assert.rejects(f.files.entryAt('.GIT/config'), /forbidden/);
    await assert.rejects(f.files.entryAt('.Git/config'), /forbidden/);
    await assert.rejects(f.files.replaceLink('.GIT', 'x'), /forbidden/);
    await symlink(join(f.root, '.git'), join(f.root, 'git-link'));
    await assert.rejects(f.files.read('git-link/config'), /forbidden/, 'resolved through a link');
    await symlink(join(f.dir, 'secret.txt'), join(f.root, 'link.txt'));
    await assert.rejects(f.files.read('link.txt'), /outside/);
    await assert.rejects(f.files.write('link.txt', 'x', null), /outside/);
    // «Subir» never follows a link either: one that leads out is outside, and a name with a
    // dangling link on it is taken, never written through.
    await assert.rejects(f.files.upload('link.txt', Buffer.from('x')), /outside|exists/);
    await symlink(f.dir, join(f.root, 'up'));
    await assert.rejects(f.files.write('up/new.txt', 'x', null), /outside/);
    await assert.rejects(f.files.upload('up/new.txt', Buffer.from('x')), /outside/);
    await symlink(join(f.dir, 'nowhere'), join(f.root, 'dangling.txt'));
    await assert.rejects(f.files.upload('dangling.txt', Buffer.from('x')), /exists/);
    await assert.rejects(f.files.list('up'), /outside/);
  } finally { await f.cleanup(); }
});

test('a folder with nothing to list is not the same as an empty one: anything tells them apart', async () => {
  const f = await fixture();
  try {
    // Its root has src, README.md and, hidden, .git and node_modules.
    assert.equal(await f.files.anything(''), true);
    await mkdir(join(f.root, 'solo-git', '.git'), { recursive: true });
    assert.deepEqual(await f.files.list('solo-git'), [], 'nothing to show');
    assert.equal(await f.files.anything('solo-git'), true, 'but .git is there');
    await mkdir(join(f.root, 'solo-modulos', 'node_modules'), { recursive: true });
    assert.deepEqual(await f.files.list('solo-modulos'), []);
    assert.equal(await f.files.anything('solo-modulos'), true);
    await mkdir(join(f.root, 'vacia'));
    assert.deepEqual(await f.files.list('vacia'), []);
    assert.equal(await f.files.anything('vacia'), false, 'truly empty: «Esta carpeta está vacía»');
    // The same walls as list: nothing outside the root.
    await assert.rejects(f.files.anything('..'), /outside|forbidden/);
  } finally { await f.cleanup(); }
});

test('emptyAfter says empty only when nothing is listed and nothing is there', async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'vacia'));
    await mkdir(join(f.root, 'solo-git', '.git'), { recursive: true });
    assert.equal(await f.files.emptyAfter(0, 'vacia'), true, 'nothing listed and nothing there: empty');
    assert.equal(await f.files.emptyAfter(0, 'solo-git'), false, 'nothing to show, but .git is there');
    await mkdir(join(f.root, 'oculta', '.algo'), { recursive: true });
    assert.equal(await f.files.emptyAfter(0, 'oculta'), false, 'a hidden name is something');
    assert.equal(await f.files.emptyAfter(3, 'vacia'), false, 'something listed is never empty');
  } finally { await f.cleanup(); }
});

test('save checks the file has not changed since it was opened (conflict), create and rename', async () => {
  const f = await fixture();
  try {
    const r = await f.files.read('README.md');
    assert.equal(r.text, '# Hola\n');
    const saved = await f.files.write('README.md', '# Hola mundo\n', r.etag);
    assert.ok('etag' in saved);
    await writeFile(join(f.root, 'README.md'), '# La sesión lo cambió\n');
    const clash = await f.files.write('README.md', '# Lo mío\n', 'etag' in saved ? saved.etag : '');
    assert.ok('conflict' in clash);
    assert.equal(await readFile(join(f.root, 'README.md'), 'utf8'), '# La sesión lo cambió\n');
    await f.files.write('notes/new.md', 'nuevo\n', null);
    await assert.rejects(f.files.write('notes/new.md', 'otra\n', null), /exists/);
    await f.files.rename('notes/new.md', 'notes/renamed.md');
    assert.equal(await readFile(join(f.root, 'notes', 'renamed.md'), 'utf8'), 'nuevo\n');
    await assert.rejects(f.files.rename('notes/renamed.md', '../escape.md'), /outside/);
  } finally { await f.cleanup(); }
});

test('delete goes to Battuta’s trash and can come back; big and binary files are not loaded as text', async () => {
  const f = await fixture();
  try {
    const moved = await f.files.remove('src/a.ts');
    assert.equal(await stat(join(f.root, 'src', 'a.ts')).then(() => true, () => false), false);
    assert.equal(await readFile(moved.trashPath, 'utf8'), 'export const a = 1;\n');
    await f.files.restore(moved);
    assert.equal(await readFile(join(f.root, 'src', 'a.ts'), 'utf8'), 'export const a = 1;\n');
    await writeFile(join(f.root, 'img.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]));
    const bin = await f.files.read('img.png');
    assert.deepEqual([bin.binary, bin.text], [true, null]);
    await writeFile(join(f.root, 'big.txt'), 'x'.repeat(3 * 1024 * 1024));
    const big = await f.files.read('big.txt');
    assert.deepEqual([big.tooBig, big.text], [true, null]);
  } finally { await f.cleanup(); }
});

test('never Claude Code’s or Battuta’s folders, even when the project is the home folder; links deleted as links; modes kept', async () => {
  const f = await fixture();
  try {
    const { forbiddenPaths } = await import('../src/system/files.ts');
    const claude = join(f.root, '.claude');
    const battuta = join(f.root, '.battuta');
    const { mkdir: md, chmod: cm, symlink: sl, lstat: ls } = await import('node:fs/promises');
    await md(claude);
    await writeFile(join(claude, 'settings.json'), '{"secret":1}');
    await md(battuta);
    await writeFile(join(battuta, 'token'), 'tok');
    const files = new (await import('../src/system/files.ts')).Files(f.root, join(f.dir, 'trash'), forbiddenPaths({ home: join(f.dir, 'elsewhere'), claudeHome: claude, battutaHome: battuta }));
    await assert.rejects(files.read('.claude/settings.json'), /forbidden/);
    await assert.rejects(files.write('.claude/settings.json', '{}', null), /forbidden/);
    await assert.rejects(files.upload('.claude/other.json', Buffer.from('x')), /forbidden/);
    await assert.rejects(files.read('.battuta/token'), /forbidden/);
    await assert.rejects(files.upload('.battuta/other', Buffer.from('x')), /forbidden/);
    assert.equal((await files.list('')).some((e) => e.name === '.claude' || e.name === '.battuta'), false);
    await sl(join(f.root, 'src'), join(f.root, 'srclink'));
    await files.remove('srclink');
    assert.equal(await stat(join(f.root, 'src', 'a.ts')).then(() => true, () => false), true, 'the target stays');
    await assert.rejects(ls(join(f.root, 'srclink')));
    await writeFile(join(f.root, 'run.sh'), '#!/bin/sh\n');
    await cm(join(f.root, 'run.sh'), 0o755);
    const r = await files.read('run.sh');
    await files.write('run.sh', '#!/bin/sh\necho hi\n', r.etag);
    if (process.platform !== 'win32') assert.equal((await stat(join(f.root, 'run.sh'))).mode & 0o777, 0o755);
    await writeFile(join(f.root, '..env'), 'x');
    assert.equal((await files.read('..env')).text, 'x', 'a name starting with two dots is fine');
  } finally { await f.cleanup(); }
});

test('«Reemplazar» puts another version over a file only if it did not change, the old one to the trash', async () => {
  const f = await fixture();
  try {
    const DOCX = (s: string) => Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), Buffer.from(s)]);
    await writeFile(join(f.root, 'acta.docx'), DOCX('v1'));
    const opened = await f.files.read('acta.docx');
    const r = await f.files.replace('acta.docx', DOCX('v2'), opened.etag);
    assert.ok('trashPath' in r);
    assert.equal(r.path, 'acta.docx');
    assert.deepEqual(await readFile(join(f.root, 'acta.docx')), DOCX('v2'));
    assert.deepEqual(await readFile(r.trashPath), DOCX('v1'), 'the previous version is in the trash');
    assert.equal(r.etag, (await f.files.read('acta.docx')).etag, 'the tag of the new version');
    // The session changed it after it was opened: nothing is replaced, the tag on disk comes back.
    await writeFile(join(f.root, 'acta.docx'), DOCX('v3 by the session'));
    const clash = await f.files.replace('acta.docx', DOCX('v4'), opened.etag);
    assert.ok('conflict' in clash);
    assert.equal(clash.etag, (await f.files.read('acta.docx')).etag);
    assert.deepEqual(await readFile(join(f.root, 'acta.docx')), DOCX('v3 by the session'));
    // Big files and media carry a size-and-time tag: the same one the panel got is the one checked.
    await writeFile(join(f.root, 'datos.bin'), Buffer.alloc(3 * 1024 * 1024, 1));
    const bigOpened = await f.files.read('datos.bin');
    assert.ok('trashPath' in (await f.files.replace('datos.bin', Buffer.from('small'), bigOpened.etag)));
    // The old one comes back from the trash once the new one is out of the way (Deshacer).
    const again = await f.files.read('acta.docx');
    const r2 = await f.files.replace('acta.docx', DOCX('v5'), again.etag);
    assert.ok('trashPath' in r2);
    await f.files.remove('acta.docx');
    await f.files.restore({ path: r2.path, trashPath: r2.trashPath });
    assert.deepEqual(await readFile(join(f.root, 'acta.docx')), DOCX('v3 by the session'));
  } finally { await f.cleanup(); }
});

test('«Reemplazar» does not overwrite a change made while it stores the new version, nor a file deleted meanwhile', async () => {
  const f = await fixture();
  try {
    const { readdir } = await import('node:fs/promises');
    const file = join(f.root, 'acta.docx');
    let during: () => Promise<void> = async () => {};
    class Racy extends Files { protected override async swapping() { await during(); } }
    const files = new Racy(f.root, join(f.dir, 'trash'));
    await writeFile(file, 'PK\x03\x04v1');
    // The session writes between the check and the rename: its version stays, nothing left behind.
    during = async () => { await writeFile(file, 'PK\x03\x04v2 by the session, longer'); };
    const clash = await files.replace('acta.docx', Buffer.from('PK\x03\x04mine'), (await files.read('acta.docx')).etag);
    assert.ok('conflict' in clash);
    assert.equal(clash.etag, (await files.read('acta.docx')).etag);
    assert.equal(await readFile(file, 'latin1'), 'PK\x03\x04v2 by the session, longer');
    assert.deepEqual(await readdir(join(f.dir, 'trash')).catch(() => []), [], 'no half copy in the trash');
    assert.deepEqual((await readdir(f.root)).filter((n) => n.includes('battuta-tmp')), []);
    // Deleted meanwhile: not found, and the new version does not appear in its place.
    during = async () => { const { rm } = await import('node:fs/promises'); await rm(file); };
    await assert.rejects(files.replace('acta.docx', Buffer.from('PK\x03\x04mine'), (await files.read('acta.docx')).etag), /ENOENT|not-found/);
    assert.equal(await stat(file).then(() => true, () => false), false);
    assert.deepEqual(await readdir(join(f.dir, 'trash')).catch(() => []), []);
    assert.deepEqual((await readdir(f.root)).filter((n) => n.includes('battuta-tmp')), []);
  } finally { await f.cleanup(); }
});

test('«Reemplazar» never creates, never leaves the folder, never a folder or .git, keeps the mode', async () => {
  const f = await fixture();
  try {
    await assert.rejects(f.files.replace('nuevo.docx', Buffer.from('x'), 'tag'), /not-found/);
    await assert.rejects(f.files.replace('src', Buffer.from('x'), 'tag'), /not-a-file/);
    for (const bad of ['../secret.txt', '/etc/hosts', '.git/config', 'a\0b']) await assert.rejects(f.files.replace(bad, Buffer.from('x'), 'tag'), /outside|forbidden/, bad);
    await symlink(join(f.dir, 'secret.txt'), join(f.root, 'link.txt'));
    await assert.rejects(f.files.replace('link.txt', Buffer.from('x'), 'tag'), /outside/);
    assert.equal(await readFile(join(f.dir, 'secret.txt'), 'utf8'), 'no');
    const { chmod } = await import('node:fs/promises');
    await writeFile(join(f.root, 'run.sh'), '#!/bin/sh\n');
    await chmod(join(f.root, 'run.sh'), 0o755);
    await f.files.replace('run.sh', Buffer.from('#!/bin/sh\necho 2\n'), (await f.files.read('run.sh')).etag);
    if (process.platform !== 'win32') assert.equal((await stat(join(f.root, 'run.sh'))).mode & 0o777, 0o755);
    // Nothing is left behind in the folder (no temporary file).
    assert.deepEqual((await f.files.list('')).map((e) => e.name).filter((n) => n.includes('battuta-tmp')), []);
  } finally { await f.cleanup(); }
});

/** Every credential store of the list, made up in a temporary home folder. */
const STORES: [string, string][] = [
  ['.git-credentials', 'https://user:not-a-token@example.com\n'],
  ['.config/gcloud/application_default_credentials.json', '{}'],
  ['.azure/accessTokens.json', '[]'],
  ['.password-store/mail.gpg', 'x'],
  ['Library/Keychains/login.keychain-db', 'x'],
  ['.local/share/keyrings/login.keyring', 'x'],
  ['.config/hub', 'github.com: []\n'],
  ['.config/gh/hosts.yml', 'github.com: {}\n'],
  ['.claude/settings.json', '{}'],
  ['.claude.json', '{}'],
  ['.claude.json.backup', '{}'],
  ['AppData/Roaming/gcloud/credentials.db', 'x'],
  ['AppData/Roaming/GitHub CLI/hosts.yml', 'github.com: {}\n'],
  ['.battuta/token', 'tok'],
  ['.ssh/id_ed25519', 'x'],
  ['.aws/credentials', 'x'],
  ['.netrc', 'x'],
  // More stores where the key is there by design; the values are made up.
  ['.pypirc', '[pypi]\nusername = __token__\n'],
  ['.cargo/credentials', 'x'],
  ['.cargo/credentials.toml', 'x'],
  ['.m2/settings.xml', '<settings/>'],
  ['.m2/settings-security.xml', '<settingsSecurity/>'],
  ['.vault-token', 'x'],
  ['.pgpass', 'localhost:5432:*:ana:x\n'],
  ['.terraform.d/credentials.tfrc.json', '{}'],
  ['.config/op/config', '{}'],
  ['.op/config', '{}'],
  ['AppData/Roaming/postgresql/pgpass.conf', 'x'],
  ['AppData/Roaming/terraform.d/credentials.tfrc.json', '{}'],
  // rclone's remotes and OpenCode's sign-ins and settings (which may hold a provider's key).
  ['.config/rclone/rclone.conf', '[drive]\ntoken = x\n'],
  ['.local/share/opencode/auth.json', '{}'],
  ['.config/opencode/opencode.json', '{}'],
];

async function homeFixture() {
  const t = await tempDir();
  const home = join(t.dir, 'person');
  for (const [rel, text] of STORES) {
    await mkdir(join(home, rel, '..'), { recursive: true });
    await writeFile(join(home, rel), text);
  }
  await mkdir(join(home, '.config', 'nvim'), { recursive: true });
  await writeFile(join(home, '.config', 'nvim', 'init.lua'), '-- ok\n');
  await mkdir(join(home, '.local', 'share', 'notes'), { recursive: true });
  // Next to a store, the rest of its tool's folder stays readable.
  await writeFile(join(home, '.cargo', 'config.toml'), '[build]\n');
  await mkdir(join(home, '.m2', 'repository'), { recursive: true });
  await writeFile(join(home, 'notes.txt'), 'hola\n');
  await writeFile(join(home, '.zsh_history'), 'ls\n');
  // Claude Code's and Battuta's folders as configured are elsewhere: ~/.claude and ~/.battuta still count.
  return { ...t, home, claude: join(t.dir, 'claude'), battuta: join(t.dir, 'battuta') };
}

test('the home folder as a project: no credential store is read or listed, Claude’s and Battuta’s usual folders included', async () => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const f = await homeFixture();
  try {
    const files = new Files(f.home, join(f.dir, 'trash'), forbiddenPaths({ home: f.home, claudeHome: f.claude, battutaHome: f.battuta }));
    for (const [rel] of STORES) await assert.rejects(files.read(rel), /forbidden/, rel);
    const listed = async (rel: string) => (await files.list(rel, true)).map((e) => e.name);
    assert.deepEqual(await listed(''), ['.cargo', '.config', '.local', '.m2', '.terraform.d', 'AppData', 'Library', '.zsh_history', 'notes.txt']);
    assert.deepEqual(await listed('.config'), ['nvim', 'rclone'], 'gcloud, gh, hub, op and opencode are not listed');
    assert.deepEqual(await listed('.config/rclone'), [], 'nor rclone.conf');
    assert.deepEqual(await listed('.local/share'), ['notes', 'opencode']);
    assert.deepEqual(await listed('.local/share/opencode'), [], 'nor its auth.json');
    assert.deepEqual(await listed('Library'), []);
    assert.deepEqual(await listed('AppData/Roaming'), ['postgresql', 'terraform.d'], 'nor their Windows places');
    assert.deepEqual(await listed('AppData/Roaming/postgresql'), []);
    assert.deepEqual(await listed('.cargo'), ['config.toml'], 'Cargo’s config is not a store, its credentials are');
    assert.deepEqual(await listed('.m2'), ['repository']);
    assert.deepEqual(await listed('.terraform.d'), []);
    assert.equal((await files.read('.cargo/config.toml')).text, '[build]\n');
    await assert.rejects(files.list('.config/gcloud'), /forbidden/);
    await assert.rejects(files.write('.git-credentials', 'x', null), /forbidden/);
    assert.equal((await files.read('.config/nvim/init.lua')).text, '-- ok\n');
    assert.equal((await files.read('.zsh_history')).text, 'ls\n', 'shell histories are not in the list');
    // Reached through a link, the store is still refused.
    await symlink(join(f.home, '.config', 'gcloud'), join(f.home, 'gc'));
    await assert.rejects(files.read('gc/application_default_credentials.json'), /forbidden/);
    // Nor listed with the store's size and time, also when the link is somewhere else.
    await symlink(join(f.home, '.ssh', 'id_ed25519'), join(f.home, '.config', 'nvim', 'key'));
    const fresh = new Files(f.home, join(f.dir, 'trash'), forbiddenPaths({ home: f.home, claudeHome: f.claude, battutaHome: f.battuta }));
    assert.ok(!(await fresh.list('', true)).some((e) => e.name === 'gc'));
    assert.deepEqual((await fresh.list('.config/nvim', true)).map((e) => e.name), ['init.lua']);
  } finally { await f.cleanup(); }
});

test('what starts with a dot stays hidden until «Ver ocultos e ignorados», in the home folder and in every other one', async () => {
  const { forbiddenPaths, homeProject } = await import('../src/system/files.ts');
  const f = await homeFixture();
  try {
    assert.equal(await homeProject(f.home, f.home), true, 'the home folder itself is announced');
    assert.equal(await homeProject(f.dir, f.home), false, 'a project that only contains it is not, and says nothing');
    const files = new Files(f.home, join(f.dir, 'trash'), forbiddenPaths({ home: f.home, claudeHome: f.claude, battutaHome: f.battuta }), f.home);
    const names = async (rel = '', show = false) => (await files.list(rel, show)).map((e) => e.name);
    assert.deepEqual(await names(), ['AppData', 'Library', 'notes.txt'], 'its private entries are hidden by default');
    assert.deepEqual(await names('', true), ['.cargo', '.config', '.local', '.m2', '.terraform.d', 'AppData', 'Library', '.zsh_history', 'notes.txt'], 'the toggle shows them');
    // Deeper inside too: the same rule at any depth.
    await writeFile(join(f.home, '.config', '.toolrc'), 'x\n');
    assert.deepEqual(await names('.config'), ['nvim', 'rclone']);
    assert.deepEqual(await names('.config', true), ['nvim', 'rclone', '.toolrc']);
    await mkdir(join(f.home, 'proj'));
    await writeFile(join(f.home, 'proj', '.toolrc'), 'x\n');
    assert.deepEqual(await names('proj'), []);
    // A project that contains home: the same.
    const above = new Files(f.dir, join(f.dir, 'trash'), [], f.home);
    assert.deepEqual((await above.list('person')).map((e) => e.name), ['AppData', 'Library', 'proj', 'notes.txt']);
    // Any other project, with no git: its dot entries are hidden as well, and shown with the toggle.
    const other = new Files(join(f.dir, 'other'), join(f.dir, 'trash'), [], f.home);
    await mkdir(join(f.dir, 'other'), { recursive: true });
    await writeFile(join(f.dir, 'other', '.env'), 'A=1\n');
    await mkdir(join(f.dir, 'other', '.battuta-tmp'), { recursive: true });
    await writeFile(join(f.dir, 'other', 'informe.md'), '# x\n');
    assert.deepEqual((await other.list('')).map((e) => e.name), ['informe.md']);
    assert.deepEqual((await other.list('', true)).map((e) => e.name), ['.battuta-tmp', '.env', 'informe.md']);
  } finally { await f.cleanup(); }
});

test('a forbidden folder not made yet, with the home folder reached through a link, cannot be made or written', { skip: process.platform === 'win32' && 'symbolic links need a privilege on Windows' }, async () => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const { dir, cleanup } = await tempDir();
  try {
    const real = join(dir, 'real-home');
    await mkdir(real);
    await writeFile(join(real, 'notes.txt'), 'hola\n');
    const home = join(dir, 'home-link');
    await symlink(real, home);
    // The project is the real folder; the list is spelt through the link, and .ssh is not there yet.
    const files = new Files(real, join(dir, 'trash'), forbiddenPaths({ home, claudeHome: join(dir, 'c'), battutaHome: join(dir, 'b') }));
    await assert.rejects(files.mkdir('.ssh'), /forbidden/);
    await assert.rejects(files.write('.ssh/authorized_keys', 'x', null), /forbidden/);
    await assert.rejects(files.write('.git-credentials', 'x', null), /forbidden/);
    assert.equal((await files.read('notes.txt')).text, 'hola\n');
  } finally { await cleanup(); }
});

test('a credential store spelt with other case is refused and not listed, as on a home folder on a disk that does not tell case apart', async () => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const { dir, cleanup } = await tempDir();
  try {
    const home = join(dir, 'person');
    // On a disk that tells case apart these are other folders; on exFAT or SMB on Linux, and on
    // APFS, they are the stores themselves, and realpath on Linux does not give back `.ssh`.
    for (const rel of ['.SSH/id_ed25519', '.Config/GH/hosts.yml', 'library/keychains/login.keychain-db', '.PGPASS', '.\u017f\u017fh/id_rsa', '.\u212aube/config', '.\u1e9eh/id_rsa']) {
      await mkdir(join(home, rel, '..'), { recursive: true });
      await writeFile(join(home, rel), 'x');
    }
    await writeFile(join(home, 'Notes.txt'), 'hola\n');
    const files = new Files(home, join(dir, 'trash'), forbiddenPaths({ home, claudeHome: join(dir, 'c'), battutaHome: join(dir, 'b') }));
    // Long s and the Kelvin sign too: on APFS `.ſſh` is `.ssh`.
    for (const rel of ['.SSH/id_ed25519', '.ssh/ID_ED25519', '.Config/GH/hosts.yml', 'library/keychains/login.keychain-db', '.PGPASS', '.\u017f\u017fh/id_rsa', '.\u212aube/config', '.\u1e9eh/id_rsa']) await assert.rejects(files.read(rel), /forbidden|not-found/, rel);
    await assert.rejects(files.write('.Ssh/authorized_keys', 'x', null), /forbidden/);
    const names = (await files.list('', true)).map((e) => e.name);
    assert.ok(!names.some((n) => /^\.(ssh|pgpass|kube)$/i.test(n.normalize('NFC').toLowerCase().toUpperCase().toLowerCase())), names.join(' '));
    assert.deepEqual((await files.list('.Config', true)).map((e) => e.name), []);
    assert.equal((await files.read('Notes.txt')).text, 'hola\n', 'the rest of the home folder, as it was');
  } finally { await cleanup(); }
});

test('the forbidden check never tells case apart, whatever the disk', async () => {
  const { forbiddenRoots, underForbidden } = await import('../src/system/changed-files.ts');
  const { withinFolded } = await import('../src/system/fsinfo.ts');
  // Paths that do not exist: the answer comes from the comparison alone, on any disk.
  const base = resolve('/nowhere-206/home');
  const f = await forbiddenRoots([join(base, '.ssh'), join(base, '.config', 'gh')]);
  assert.ok(underForbidden(join(base, '.SSH', 'id_rsa'), f));
  assert.ok(underForbidden(join(base, '.Config', 'Gh'), f));
  assert.ok(underForbidden(join(base.toUpperCase(), '.ssh'), f));
  assert.ok(!underForbidden(join(base, '.ssh-notes'), f), 'a name that only starts like one is not inside');
  assert.ok(!underForbidden(join(base, '.config'), f));
  // Folded as case-blind disks fold: long s, sharp s, dotless i, Kelvin sign,
  // and an accent typed apart; full-width letters stay apart, as on those disks.
  const g = await forbiddenRoots([join(base, '.ssh'), join(base, '.kube'), join(base, '.gnupg'), join(base, '.config', 'gh'), join(base, 'José', '.aws')]);
  assert.ok(underForbidden(join(base, '.\u017f\u017fh', 'id_rsa'), g), 'ſſ');
  assert.ok(underForbidden(join(base, '.\u00dfh', 'id_rsa'), g), 'ß');
  assert.ok(underForbidden(join(base, '.\u1e9eh', 'id_rsa'), g), 'capital sharp s (ẞ), whose upper case is itself');
  // Folding twice gives the same, also for the tricky letters.
  const { foldCase } = await import('../src/system/fsinfo.ts');
  for (const x of ['\u1e9e', '\u00df', '\u017f', '\u0131', '\u0130', '\u212a', '\u2126', '\ufb00', '\u03c2', '\u0149', 'Jose\u0301', '\uff33', '.SSH']) assert.equal(foldCase(foldCase(x)), foldCase(x), x);
  assert.ok(underForbidden(join(base, '.\u212aube', 'config'), g), 'Kelvin sign');
  assert.ok(underForbidden(join(base, '.GNUPG'), g));
  assert.ok(underForbidden(join(base, '.conf\u0131g', 'gh'), g), 'dotless i');
  assert.ok(underForbidden(join(base, 'Jose\u0301', '.aws', 'credentials'), g), 'an accent typed apart (NFD)');
  assert.ok(!underForbidden(join(base, '.\uff53\uff53\uff48'), g), 'full-width letters are other letters');
  assert.ok(!underForbidden(join(base, '.\uff33\uff33\uff28'), g));
  assert.ok(withinFolded(join(base, '.SSH', 'x'), join(base, '.ssh')));
  assert.ok(!withinFolded(join(base, '.sshx'), join(base, '.ssh')));
});

test('forbiddenPaths takes the home folder it is given, never the process one', async () => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const list = forbiddenPaths({ home: '/h/ana', claudeHome: '/cfg/claude', battutaHome: '/cfg/battuta' });
  for (const p of ['/cfg/claude', '/cfg/battuta', '/h/ana/.claude', '/h/ana/.battuta', '/h/ana/.claude.json.backup', '/h/ana/.git-credentials', '/h/ana/Library/Keychains', '/h/ana/AppData/Roaming/GitHub CLI']) assert.ok(list.includes(resolve(p)), p);
  // Desktop apps and browsers keep tokens and cookies there: never opened as files.
  for (const p of [
    '/h/ana/Library/Application Support/Claude',
    '/h/ana/Library/Application Support/Google/Chrome',
    '/h/ana/Library/Application Support/Microsoft/Edge',
    '/h/ana/Library/Safari',
    '/h/ana/Library/Messages',
    '/h/ana/.config/Claude',
    '/h/ana/.config/google-chrome',
    '/h/ana/.mozilla',
    '/h/ana/AppData/Roaming/Claude',
    '/h/ana/AppData/Local/Google/Chrome/User Data',
  ]) assert.ok(list.includes(resolve(p)), p);
  assert.ok(list.every((p) => p.startsWith(resolve('/h/ana')) || p.startsWith(resolve('/cfg'))), 'nothing from another home');
  assert.equal(list.length, forbiddenPaths({ home: '/h/ana', claudeHome: '/h/ana/.claude', battutaHome: '/h/ana/.battuta' }).length + 2, 'each path once');
});

test('forbiddenPaths: where a store was moved to, from Battuta’s own environment, only when absolute', async () => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const env = {
    GH_CONFIG_DIR: resolve('/m/gh'), CLOUDSDK_CONFIG: resolve('/m/gcloud'), AWS_SHARED_CREDENTIALS_FILE: resolve('/m/aws/credentials'),
    DOCKER_CONFIG: 'relative/docker', KUBECONFIG: [resolve('/m/kube/a'), resolve('/m/kube/b'), 'relative/c'].join(delimiter),
    PGPASSFILE: resolve('/m/pg/pass'), OP_CONFIG_DIR: resolve('/m/op'), CARGO_HOME: resolve('/m/cargo'),
  };
  const list = forbiddenPaths({ home: '/h/ana', claudeHome: '/cfg/claude', battutaHome: '/cfg/battuta', env });
  for (const p of ['/m/gh', '/m/gcloud', '/m/aws/credentials', '/m/kube/a', '/m/kube/b', '/m/pg/pass', '/m/op', '/m/cargo/credentials', '/m/cargo/credentials.toml']) assert.ok(list.includes(resolve(p)), p);
  assert.ok(!list.includes(resolve('/m/cargo')), 'Cargo’s folder holds its config and caches too: only its credentials');
  assert.ok(!list.some((p) => p.includes('relative')), 'a relative one is not taken');
  const relative = forbiddenPaths({ home: '/h/ana', claudeHome: '/cfg/claude', battutaHome: '/cfg/battuta', env: { CARGO_HOME: 'relative/cargo', PGPASSFILE: 'relative/pass' } });
  assert.ok(!relative.some((p) => p.includes('relative')), 'nor a relative CARGO_HOME or PGPASSFILE');
});

test('forbiddenPaths: a moved store at a disk\'s root, the home folder or above it is left out, and said once', async (t) => {
  const { forbiddenPaths } = await import('../src/system/files.ts');
  const warned: string[] = [];
  t.mock.method(console, 'warn', (m: string) => { warned.push(m); });
  const home = resolve('/h/ana-250');
  const env = { OP_CONFIG_DIR: home, PGPASSFILE: resolve('/'), GH_CONFIG_DIR: resolve('/h'), DOCKER_CONFIG: resolve('/H/ANA-250'), CLOUDSDK_CONFIG: resolve('/m/gcloud') };
  const list = forbiddenPaths({ home, claudeHome: '/cfg/claude', battutaHome: '/cfg/battuta', env });
  for (const p of [home, resolve('/'), resolve('/h'), resolve('/H/ANA-250')]) assert.ok(!list.includes(p), p);
  assert.ok(list.includes(resolve('/m/gcloud')), 'a real moved store still counts');
  assert.ok(list.includes(join(home, '.ssh')), 'and the home folder\'s own stores');
  assert.equal(warned.length, 4);
  forbiddenPaths({ home, claudeHome: '/cfg/claude', battutaHome: '/cfg/battuta', env });
  assert.equal(warned.length, 4, 'once per value');
});

test('inside: a name starting with two dots is inside, .. is not', async () => {
  const { inside } = await import('../src/system/changed-files.ts');
  assert.ok(inside(join('/p', '..env'), '/p'));
  assert.ok(inside(join('/p', '..x', 'y'), '/p'));
  assert.ok(!inside('/q', '/p'));
  assert.ok(!inside(resolve('/p/../q'), '/p'));
});

test('over HTTP, the home folder as a project: 403 for .ssh, .claude, .git and the stores, 200 for the rest', async () => {
  const { createApp } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const f = await homeFixture();
  await mkdir(join(f.home, '.git'), { recursive: true });
  await writeFile(join(f.home, '.git', 'config'), '[core]\n');
  const slug = join(f.claude, 'projects', '-person');
  await mkdir(slug, { recursive: true });
  await writeFile(join(slug, '66666666-6666-4666-8666-666666666666.jsonl'), JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: f.home, entrypoint: 'cli', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Hola' } }) + '\n');
  await mkdir(f.battuta, { recursive: true });
  const app = await createApp({ env: { HOME: f.home, BATTUTA_HOME: f.battuta, CLAUDE_CONFIG_DIR: f.claude, PATH: process.env.PATH }, port: 0, webRoot: f.dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session };
    // A session there no longer makes the home a project: it is one only when the person adds it.
    let projects = (await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[];
    assert.equal(projects.some((p) => p.path.endsWith('person')), false, 'not a project by a session alone');
    const added = await fetch(`${base}/api/projects`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ path: f.home }) });
    assert.ok(added.ok, String(added.status));
    projects = (await (await fetch(`${base}/api/projects`, { headers: h })).json()) as { id: string; path: string }[];
    const pid = projects.find((p) => p.path.endsWith('person'))!.id;
    const read = async (path: string) => (await fetch(`${base}/api/panel/project/${pid}/fs/file?path=${encodeURIComponent(path)}`, { headers: h })).status;
    for (const rel of ['.ssh/id_ed25519', '.claude/settings.json', '.git/config', '.git-credentials', 'Library/Keychains/login.keychain-db', '.config/gcloud/application_default_credentials.json']) assert.equal(await read(rel), 403, rel);
    assert.equal(await read('notes.txt'), 200);
    // The page is told it is the person's home folder, and its dot entries are not listed by default.
    const plain = (await (await fetch(`${base}/api/panel/project/${pid}/fs/list?path=`, { headers: h })).json()) as { home?: boolean; entries: { name: string }[] };
    assert.equal(plain.home, true, 'the panel says it');
    assert.ok(!plain.entries.some((e) => e.name.startsWith('.')), plain.entries.map((e) => e.name).join(' '));
    assert.ok(plain.entries.some((e) => e.name === 'notes.txt'));
    const list = (await (await fetch(`${base}/api/panel/project/${pid}/fs/list?path=&hidden=1`, { headers: h })).json()) as { entries: { name: string }[] };
    assert.deepEqual(list.entries.map((e) => e.name).filter((n) => ['.ssh', '.claude', '.claude.json', '.battuta', '.git', '.git-credentials'].includes(n)), []);
    // «Esta carpeta está vacía» only when it really is: `.git` counts as something.
    const emptyOf = async (path: string) => (await (await fetch(`${base}/api/panel/project/${pid}/fs/list?path=${path}`, { headers: h })).json()) as { empty: boolean; entries: unknown[] };
    await mkdir(join(f.home, 'vacia'));
    await mkdir(join(f.home, 'solo-git', '.git'), { recursive: true });
    const vacia = await emptyOf('vacia');
    assert.deepEqual([vacia.entries.length, vacia.empty], [0, true]);
    const soloGit = await emptyOf('solo-git');
    assert.deepEqual([soloGit.entries.length, soloGit.empty], [0, false], 'nothing to show, but not empty');
    // A check that cannot be made is never «empty»: the folder changed between the
    // list and the look, and the page says «No hay ficheros que enseñar», not «Esta carpeta está vacía».
    await mkdir(join(f.home, 'cambiante'));
    const realAnything = Files.prototype.anything;
    Files.prototype.anything = async () => { throw new Error('gone meanwhile'); };
    try {
      const raced = await emptyOf('cambiante');
      assert.deepEqual([raced.entries.length, raced.empty], [0, false], 'the check failed: nothing is affirmed');
    } finally {
      Files.prototype.anything = realAnything;
    }
  } finally { await app.close(); await f.cleanup(); }
});

test('«Buscar por nombre» follows the tree: dot files only with «Ver ocultos e ignorados», at the home root and deeper', async () => {
  const { createApp } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { execFileSync } = await import('node:child_process');
  const f = await homeFixture();
  try {
    // A repository, so the quick open has git's list to work from.
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: f.home, stdio: 'pipe' });
    await writeFile(join(f.home, 'notes.txt'), 'needle\n');
    await mkdir(join(f.home, 'sub'), { recursive: true });
    await writeFile(join(f.home, 'sub', '.toolrc'), 'needle\n');
    await mkdir(f.battuta, { recursive: true });
    const app = await createApp({ env: { HOME: f.home, BATTUTA_HOME: f.battuta, CLAUDE_CONFIG_DIR: f.claude, PATH: process.env.PATH }, port: 0, webRoot: f.dir, engine: new FakeEngine() });
    const base = `http://127.0.0.1:${app.port}`;
    try {
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
      const p = (await (await fetch(`${base}/api/projects`, { method: 'POST', headers: h, body: JSON.stringify({ path: f.home }) })).json()) as { id: string; path: string };
      const pid = p.id;
      assert.ok(p.path.endsWith('person'));
      const find = async (q: string, hidden = false) => (await (await fetch(`${base}/api/panel/project/${pid}/fs/find?q=${q}${hidden ? '&hidden=1' : ''}`, { headers: h })).json()) as string[];
      assert.deepEqual(await find('zsh'), [], 'a dot file at home\'s own root is not offered');
      assert.deepEqual(await find('notes'), ['notes.txt'], 'the rest, as before');
      assert.deepEqual(await find('toolrc'), [], 'a dot file deeper inside is hidden too');
      assert.deepEqual(await find('toolrc', true), ['sub/.toolrc'], 'and offered with the toggle');
    } finally { await app.close(); }
  } finally { await f.cleanup(); }
});

test('the versions «Actualizar» downloads, the update backup and the helper folder are forbidden', async () => {
  const f = await fixture();
  try {
    const { forbiddenPaths } = await import('../src/system/files.ts');
    const { versionsDirOf } = await import('../src/system/packaged.ts');
    const home = f.root;
    const battuta = join(home, '.battuta');
    const versions = versionsDirOf(home);
    await mkdir(join(versions, '0.3.1', 'app', 'src'), { recursive: true });
    await writeFile(join(versions, 'current'), '0.3.1\n');
    await writeFile(join(versions, '0.3.1', 'app', 'src', 'main.ts'), 'code');
    await mkdir(join(battuta, 'update-backup', '0.3.0-0.3.1'), { recursive: true });
    await mkdir(join(battuta, 'update-helper'), { recursive: true });
    await writeFile(join(battuta, 'update-backup', '0.3.0-0.3.1', 'settings.json'), '{}');
    const files = new Files(home, join(f.dir, 'trash'), forbiddenPaths({ home, claudeHome: join(home, '.claude'), battutaHome: battuta }));
    const rel = (p: string) => p.slice(home.length + 1);
    await assert.rejects(files.read(rel(join(versions, 'current'))), /forbidden/);
    await assert.rejects(files.write(rel(join(versions, 'current')), '9.9.9\n', null), /forbidden/);
    await assert.rejects(files.write(rel(join(versions, '0.3.1', 'app', 'src', 'main.ts')), 'evil', null), /forbidden/);
    await assert.rejects(files.read(rel(join(battuta, 'update-backup', '0.3.0-0.3.1', 'settings.json'))), /forbidden/);
    await assert.rejects(files.write(rel(join(battuta, 'update-helper', 'helper.ts')), 'evil', null), /forbidden/);
  } finally { await f.cleanup(); }
});
