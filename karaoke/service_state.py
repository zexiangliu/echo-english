"""Small, shared process-state helpers. No service manager or user configuration."""
import hashlib
import json
import os
from pathlib import Path
import tempfile


def identity(root, cache):
    return hashlib.sha256((str(Path(root).resolve()) + "\0" + str(Path(cache).resolve())).encode()).hexdigest()[:24]


def read_json(path):
    try:
        value = json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(value, dict):
        raise ValueError(f"无效的服务状态文件：{path}")
    return value


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".echo-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


class InstanceLock:
    """OS-held ownership, not a stale PID file. Windows locking needs one byte."""
    def __init__(self, path):
        self.path = Path(path)
        self.stream = None

    def acquire(self, create=True):
        if create:
            self.path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            try:
                fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            except FileExistsError:
                pass
            else:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(b'0')
        elif not self.path.exists():
            return True
        stream = self.path.open('r+b')
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            stream.close()
            return False
        self.stream = stream
        return True

    def close(self):
        if self.stream is not None:
            if os.name == 'nt':
                import msvcrt
                self.stream.seek(0)
                msvcrt.locking(self.stream.fileno(), msvcrt.LK_UNLCK, 1)
            self.stream.close()
            self.stream = None

    def __enter__(self):
        if not self.acquire():
            raise RuntimeError("本项目的启动操作正在进行，请稍后查看 --status。")
        return self

    def __exit__(self, *args):
        self.close()


def lock_held(path):
    lock = InstanceLock(path)
    try:
        return not lock.acquire(create=False)
    finally:
        lock.close()


def is_running(state):
    return lock_held(Path(state) / 'running.lock')
