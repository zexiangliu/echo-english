"""Lightweight foreground/background launcher; installation stays in platform scripts."""
import argparse
import http.client
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import time

from ports import PORTS, bind_server
from service_state import identity, read_json, write_json, InstanceLock, is_running, lock_held

ROOT = Path(__file__).resolve().parent.parent
HELP = """Echo 本机伴奏服务
  ./run.sh                         一键安装所需依赖并前台启动
  ./run.sh --background            安装后后台启动；关闭终端仍可使用
  ./run.sh --stop                  安全停止本项目的后台服务
  ./run.sh --status                查看服务状态和日志位置
  ./run.sh --logs                  查看最近 50 条错误/运行日志
  ./run.sh --device cpu|cuda|mps    指定设备（默认 auto）
  ./run.sh --port 8766 --cache PATH 指定本次端口与音频缓存
Windows：将 ./run.sh 换成 .\\run.ps1（PowerShell）。
旧 start-karaoke.sh / start-karaoke.ps1 入口继续兼容。
不安装全局 CLI，不设置登录自启，不自动更新源码或显卡驱动。
"""


def probe(port):
    connection = http.client.HTTPConnection('127.0.0.1', port, timeout=.4)
    try:
        connection.request('GET', '/health', headers={'X-Echo-Client': 'echo-english'})
        response = connection.getresponse();payload = response.read(4097)
        if response.status != 200 or len(payload) > 4096:
            return {'foreign': True}
        value = json.loads(payload)
        if not isinstance(value, dict) or value.get('service') != 'echo-karaoke' or type(value.get('version')) is not int or value['version'] != 1:
            return {'foreign': True}
        return value
    except ConnectionRefusedError:
        return None
    except (TimeoutError, http.client.HTTPException, ValueError) as error:
        return {'foreign': True, 'reason': type(error).__name__}
    except OSError:
        return None
    finally:
        connection.close()


def existing(root, cache):
    expected = identity(root, cache)
    for port in PORTS:
        health = probe(port)
        if health and health.get('service') == 'echo-karaoke' and not health.get('instanceId'):
            raise RuntimeError('检测到旧版 Echo 服务，无法核对安装归属；请先在其原终端按 Ctrl+C，再重新启动。')
        if health and health.get('ready') and (health.get('instanceId') == expected or health.get('installationId') == identity(root, root)):
            return port, health
    return None


def status(root):
    state = root / '.cache/service'
    record = read_json(state / 'launch.json')
    running = is_running(state)
    starting = lock_held(state / 'start.lock')
    health = probe(record['port']) if record else None
    owned = bool(record and health and health.get('instanceId') == identity(root, record['cache']) and health.get('managed'))
    if not running:
        foreground = existing(root, root / '.cache/karaoke')
        if foreground and not foreground[1].get('managed'):
            return {'running': True, 'ready': True, 'mode': 'foreground', 'address': f'http://127.0.0.1:{foreground[0]}', 'log': '前台终端', 'note': '在原终端按 Ctrl+C 停止。'}
    return {'mode': 'background', 'running': running, 'ready': bool(running and owned and health.get('ready')),
            'phase': 'ready' if running and owned else 'starting/stopping' if running or starting else 'stopped',
            'address': f"http://127.0.0.1:{record['port']}" if record else None,
            'cache': record.get('cache'), 'device': record.get('device'), 'log': str(state / 'service.log')}


def show_logs(state):
    path = state / 'service.log'
    if not path.exists():
        print('尚无后台运行日志。前台运行的错误显示在启动终端。')
        return
    with path.open('rb') as stream:
        stream.seek(max(0, path.stat().st_size - 65536))
        print('\n'.join(stream.read().decode('utf-8', errors='replace').splitlines()[-50:]))


def stop(root, timeout=60):
    state = root / '.cache/service'
    if not is_running(state):
        print('本项目的后台服务未运行。')
        return
    record = read_json(state / 'launch.json')
    if not record:
        raise RuntimeError('无法核对后台实例，未停止任何进程。请查看 --logs。')
    deadline = time.monotonic() + timeout
    requested = False
    while is_running(state) and time.monotonic() < deadline:
        if not requested:
            health = probe(record['port'])
            if health and health.get('ready'):
                if health.get('instanceId') != identity(root, record['cache']) or not health.get('managed'):
                    raise RuntimeError('端口属于另一实例，未发送停止请求。')
                key = (state / 'control.key').read_text(encoding='utf-8')
                connection = http.client.HTTPConnection('127.0.0.1', record['port'], timeout=3)
                try:
                    connection.request('POST', '/control/stop', b'{}', {'X-Echo-Client': 'echo-english', 'X-Echo-Control': key, 'Content-Type': 'application/json'})
                    response = connection.getresponse();response.read(1024)
                    if response.status != 202:
                        raise RuntimeError('停止请求被拒绝，未强制终止进程。')
                    requested = True
                finally:
                    connection.close()
        time.sleep(.1)
    if is_running(state):
        raise RuntimeError('仍在等待服务安全退出；请用 --status / --logs 检查。没有按 PID 强制终止进程。')
    print('本项目的后台服务已安全停止。')


def check_port(port):
    # A short HTTP timeout is inconclusive on Windows, even for a free port.
    # Ask the OS for an exclusive listener; the worker validates again at startup.
    listener = bind_server(BaseHTTPRequestHandler, port, strict=True)
    listener.server_close()


def interpreter(root):
    python = root / '.venv' / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')
    if not python.is_file():
        raise RuntimeError('尚未安装依赖，请运行 ./run.sh（Windows：.\\run.ps1）。')
    return python


def start(root, args):
    state = root / '.cache/service'
    cache = Path(args.cache).expanduser().resolve() if args.cache else root / '.cache/karaoke'
    device, port = args.device or 'auto', args.port or PORTS[0]
    if is_running(state):
        record = read_json(state / 'launch.json')
        for name, requested in (('port', args.port), ('cache', str(cache) if args.cache else None), ('device', args.device)):
            if requested is not None and requested != record.get(name):
                raise RuntimeError('后台实例正在使用不同设置；请先 --stop，再带新参数启动。')
        info = status(root)
        if info['ready']:
            print(f"已复用后台服务：{info['address']}；可关闭本次终端。")
            return 0
        raise RuntimeError('后台服务正在启动或停止，请稍后用 --status / --logs 检查。')
    if lock_held(state / 'start.lock'):
        raise RuntimeError('本项目已有启动或停止操作正在进行；请稍后查看 --status，不会并行安装依赖。')
    found = existing(root, cache)
    if found:
        address, health = found
        if (args.cache and health.get('instanceId') != identity(root, cache)) or (args.port and args.port != address) or (args.device and args.device != 'auto' and health.get('device') != args.device):
            raise RuntimeError('已有实例正在使用不同设置，请先停止旧实例再调整。')
        print(f'服务已在运行：http://127.0.0.1:{address}，复用现有实例。')
        if args.background and not health.get('managed'):
            print('当前实例仍为前台运行；如需转为后台，请先在原终端按 Ctrl+C，再用 --background 启动。')
        return 0
    if args.reuse:
        return 3  # Source script may now install missing dependencies before launch.
    python = interpreter(root)
    command = [str(python), str(root / 'karaoke/server.py'), '--device', device, '--cache', str(cache), '--port', str(port)]
    env = dict(os.environ, PYTHONUTF8='1')
    node = root / '.cache/node/bin'
    if node.is_dir():
        env['PATH'] = str(node) + os.pathsep + env.get('PATH', '')
    if not args.background:
        if os.name != 'nt':
            os.execve(str(python), command, env)
        proc = subprocess.Popen(command, env=env)
        try:
            return proc.wait()
        except KeyboardInterrupt:
            return proc.wait(timeout=60)
    with InstanceLock(state / 'start.lock'):
        # A concurrent launcher may have won while this one was probing ports.
        if is_running(state):
            raise RuntimeError('后台启动正在进行，请稍后查看 --status。')
        check_port(port)
        write_json(state / 'launch.json', {'port': port, 'cache': str(cache), 'device': device})
        key = state / 'control.key'
        # Safe to replace only while running.lock is free and start.lock is held.
        fd = os.open(key, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            stream.write(secrets.token_urlsafe(32))
        command += ['--managed', '--control-key', str(key), '--state', str(state)]
        path = state / 'service.log'
        if path.exists() and path.stat().st_size > 5*1024*1024:
            path.replace(state / 'service.previous.log')
        options = {'creationflags': subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == 'nt' else {'start_new_session': True}
        with path.open('ab') as log:
            proc = subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log, close_fds=True, **options)
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            if proc.poll() is not None:
                show_logs(state)
                raise RuntimeError(f'后台启动失败（退出码 {proc.returncode}）。详情：{path}')
            info = status(root)
            if info['ready']:
                print(f"后台服务已就绪：{info['address']}；可关闭终端。\n日志：{path}\n停止：./run.sh --stop（Windows：.\\run.ps1 --stop）")
                return 0
            time.sleep(.1)
        raise RuntimeError(f'启动超过 60 秒，进程可能仍在启动；请先查看 --status / --logs，不要反复启动。日志：{path}')


def main(argv=None, root=ROOT):
    parser = argparse.ArgumentParser(description=HELP, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_mutually_exclusive_group()
    for flag in ('background', 'stop', 'status', 'logs'):
        actions.add_argument('--' + flag, action='store_true')
    parser.add_argument('--device', choices=('auto','cpu','cuda','mps'))
    parser.add_argument('--cache');parser.add_argument('--port', type=int, choices=PORTS)
    parser.add_argument('--reuse', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    try:
        root = Path(root).resolve()
        if args.stop:
            # Serialize stop and launch; never race key/state replacement.
            state = root / '.cache/service'
            if not state.exists():
                print('本项目的后台服务未运行。');return 0
            with InstanceLock(state / 'start.lock'):
                stop(root)
            return 0
        if args.status:
            print(json.dumps(status(root), ensure_ascii=False, indent=2));return 0
        if args.logs:
            show_logs(root / '.cache/service');return 0
        return start(root, args)
    except (OSError, ValueError, TypeError, RuntimeError, subprocess.SubprocessError, KeyError) as error:
        print(f'Echo：{error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
