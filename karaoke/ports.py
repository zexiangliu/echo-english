"""Bounded loopback service discovery, shared by all platform launchers."""
import errno
import http.client
import json
import socket
from http.server import ThreadingHTTPServer as BaseThreadingHTTPServer
from socketserver import TCPServer

PORTS = tuple(range(8765, 8775))


class ThreadingHTTPServer(BaseThreadingHTTPServer):
    # Windows SO_REUSEADDR permits a second bind to an existing HTTP listener.
    # Use exclusive ownership there; retain ordinary POSIX restart semantics.
    allow_reuse_address = not hasattr(socket, 'SO_EXCLUSIVEADDRUSE')

    def server_bind(self):
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # This is a fixed loopback API, not a hostname-based web host. HTTPServer's
        # reverse-DNS lookup can stall macOS startup on networks without PTR answers.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def find_running_service(ports=PORTS, timeout=0.3, instance=None):
    for port in ports:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
        try:
            connection.request("GET", "/health", headers={"X-Echo-Client": "echo-english"})
            response = connection.getresponse()
            if response.status != 200:
                continue
            payload = response.read(4097)
            if len(payload) > 4096:
                continue
            data = json.loads(payload)
            if isinstance(data, dict) and data.get("service") == "echo-karaoke" and type(data.get("version")) is int and data["version"] == 1:
                if instance is None or data.get("instanceId") == instance:
                    return port
        except (OSError, http.client.HTTPException, ValueError):
            pass
        finally:
            connection.close()
    return None


def bind_server(request_handler, preferred=PORTS[0], strict=False):
    for port in ((preferred,) if strict else (preferred, *(p for p in PORTS if p != preferred))):
        try:
            return ThreadingHTTPServer(("127.0.0.1", port), request_handler)
        except OSError as error:
            if error.errno not in (errno.EADDRINUSE, 10048, 10013) and getattr(error, "winerror", None) not in (10048, 10013):
                raise
    if strict:
        raise RuntimeError(f"后台固定端口 {preferred} 已被占用或不可用；请用 --port 显式选择端口。不会关闭其他程序。")
    raise RuntimeError(f"本机端口 {PORTS[0]}–{PORTS[-1]} 均被占用，请关闭不需要的服务后重试。不会自动停止其他程序。")
