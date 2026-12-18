/**
 * Battuta's launcher of a python step (plan of Flujos, §3, «Cómo corre un paso»), run with
 * `python -I -S -B -X utf8 -c RUNNER_PY <script> <file bytes> <cpu seconds> <memory bytes> [<libs>]` in the
 * step's work folder. Before the script runs it sets the system's limits, which the script cannot
 * raise again: the size of any file it writes, its processor time, no core dump, no process of its
 * own (a child that changes its session would escape the stop; with the standard library none is
 * needed), 256 open files (the computer's are shared, and each removed file kept open still holds up
 * to the file limit on the disk) and, on Linux, its memory (macOS does not keep that limit: Battuta
 * watches it there). Where
 * Python has no `resource` (Windows) only the time limit Battuta keeps applies.
 *
 * Then the script runs as `__main__` with its own path, so it finds what sits beside it (the flow's
 * copy, entrada.json, the case and what it reads). The space of the flow's libraries, when it has
 * one (`<libs>`), goes after the standard library, and the work folder at the end: a file the step
 * reads cannot stand in for a module of Python's nor of a library's. Nothing else is added: with
 * `-I -S` neither the environment, the user's site nor a `.pth` adds a folder.
 * It is a string, not a file: nothing on the disk to change between steps, and `-I` keeps the
 * current folder out of `sys.path`.
 *
 * A step that goes out (`BATTUTA_STEP_PROXY`) has no network but Battuta's proxy (net-proxy.ts), and
 * every library that reads `HTTPS_PROXY` is told to use it, with the step's own key in its address
 * (`BATTUTA_STEP_PROXY_KEY`): `tcp:<port>` on this computer's
 * 127.0.0.1 (macOS), or `unix:<path>`, a socket bound into a step with a network of its own (Linux),
 * which one thread started before the limits (none can start after them) passes to from the step's
 * own 127.0.0.1.
 */
export const RUNNER_PY = `
import sys

def _battuta_proxy():
    import os
    where = os.environ.pop('BATTUTA_STEP_PROXY', '')
    key = os.environ.pop('BATTUTA_STEP_PROXY_KEY', '')
    if not where:
        return
    if where.startswith('unix:'):
        import selectors, socket, threading
        path = where[5:]
        listener = socket.socket()
        listener.bind(('127.0.0.1', 0))
        listener.listen(16)
        listener.setblocking(False)
        sel = selectors.DefaultSelector()
        sel.register(listener, selectors.EVENT_READ, None)
        def shut(*socks):
            for s in socks:
                try:
                    sel.unregister(s)
                except Exception:
                    pass
                s.close()
        def relay():
            while True:
                for key, _ in sel.select():
                    if key.data is None:
                        try:
                            near, _ = listener.accept()
                            far = socket.socket(socket.AF_UNIX)
                            far.connect(path)
                        except OSError:
                            continue
                        near.setblocking(False)
                        far.setblocking(False)
                        sel.register(near, selectors.EVENT_READ, far)
                        sel.register(far, selectors.EVENT_READ, near)
                        continue
                    src, dst = key.fileobj, key.data
                    if src.fileno() < 0:
                        continue
                    try:
                        data = src.recv(65536)
                    except BlockingIOError:
                        continue
                    except OSError:
                        data = b''
                    if not data:
                        shut(src, dst)
                        continue
                    try:
                        dst.setblocking(True)
                        dst.sendall(data)
                        dst.setblocking(False)
                    except OSError:
                        shut(src, dst)
        threading.Thread(target=relay, daemon=True).start()
        where = 'tcp:%d' % listener.getsockname()[1]
    url = 'http://' + ('step:' + key + '@' if key else '') + '127.0.0.1:' + where[4:]
    for k in ('http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'):
        os.environ[k] = url
    for k in ('no_proxy', 'NO_PROXY'):
        os.environ.pop(k, None)

def _battuta_step():
    script, file_bytes, cpu_seconds, memory_bytes = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    libs = sys.argv[5] if len(sys.argv) > 5 else ''
    _battuta_proxy()
    try:
        import resource
    except ImportError:
        resource = None
    if resource is not None:
        def cap(which, value):
            soft, hard = resource.getrlimit(which)
            if hard != resource.RLIM_INFINITY:
                value = min(value, hard)
            resource.setrlimit(which, (value, value))
        cap(resource.RLIMIT_FSIZE, file_bytes)
        soft, hard = resource.getrlimit(resource.RLIMIT_CPU)
        top = cpu_seconds + 5 if hard == resource.RLIM_INFINITY else min(cpu_seconds + 5, hard)
        resource.setrlimit(resource.RLIMIT_CPU, (min(cpu_seconds, top), top))
        cap(resource.RLIMIT_CORE, 0)
        cap(resource.RLIMIT_NPROC, 0)
        cap(resource.RLIMIT_NOFILE, 256)
        if sys.platform.startswith("linux"):
            cap(resource.RLIMIT_AS, memory_bytes)
    import os, runpy
    here = os.getcwd()
    if libs:
        sys.path.append(libs)
    sys.path.append(here)
    sys.argv = [script]
    runpy.run_path(os.path.join(here, script), run_name="__main__")

_battuta_step()
`;
