import errno
import http.client
import io
import json
import sys
import unittest
from contextlib import redirect_stdout
from unittest.mock import Mock, patch

from ports import PORTS, find_running_service, bind_server
from server import main


class PortTests(unittest.TestCase):
    def test_probe_skips_unrelated_and_malformed_services_and_closes_connections(self):
        connections = []
        def connect(host, port, timeout):
            self.assertEqual(host, "127.0.0.1")
            connection = Mock()
            response = connection.getresponse.return_value
            response.status = 200
            response.read.return_value = {8765: b'not json', 8766: b'{"service":"other","version":1}',
                                          8767: b'{"service":"echo-karaoke","version":1}'}[port]
            connections.append(connection)
            return connection
        with patch("ports.http.client.HTTPConnection", side_effect=connect):
            self.assertEqual(find_running_service((8765, 8766, 8767)), 8767)
        for connection in connections:
            connection.close.assert_called_once()
            connection.request.assert_called_once_with("GET", "/health", headers={"X-Echo-Client": "echo-english"})

    def test_probe_handles_offline_timeouts_bad_http_and_oversized_responses(self):
        for failure in (OSError("offline"), TimeoutError("slow"), http.client.BadStatusLine("bad")):
            with patch("ports.http.client.HTTPConnection") as connection:
                connection.return_value.getresponse.side_effect = failure
                self.assertIsNone(find_running_service((8765,)))
                connection.return_value.close.assert_called_once()
        with patch("ports.http.client.HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'x' * 4097
            self.assertIsNone(find_running_service((8765,)))

    def test_bind_skips_busy_port_on_all_platforms_and_respects_preferred_port(self):
        for error in (OSError(errno.EADDRINUSE, "busy"), OSError("windows busy"), PermissionError(10013, "windows exclusive bind")):
            if error.errno is None:
                error.winerror = 10048
            server = Mock()
            with patch("ports.ThreadingHTTPServer", side_effect=[error, server]) as factory:
                self.assertIs(bind_server("handler", preferred=8768), server)
                self.assertEqual([call.args[0] for call in factory.call_args_list],
                                 [("127.0.0.1", 8768), ("127.0.0.1", 8765)])

    def test_bind_does_not_hide_permission_errors_and_reports_exhaustion(self):
        with patch("ports.ThreadingHTTPServer", side_effect=PermissionError("denied")):
            with self.assertRaises(PermissionError):
                bind_server("handler")
        with patch("ports.ThreadingHTTPServer", side_effect=OSError(errno.EADDRINUSE, "busy")) as factory:
            with self.assertRaisesRegex(RuntimeError, "8765–8774"):
                bind_server("handler")
            self.assertEqual(factory.call_count, len(PORTS))

    def test_strict_background_binding_never_falls_back(self):
        with patch("ports.ThreadingHTTPServer", side_effect=OSError(errno.EADDRINUSE, "busy")) as factory:
            with self.assertRaisesRegex(RuntimeError, "固定端口"):
                bind_server("handler", 8765, strict=True)
            self.assertEqual(factory.call_count, 1)

    def test_identity_filter_rejects_another_installation_and_legacy_unidentified_service(self):
        with patch("ports.http.client.HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            for instance in (None, "foreign", "expected"):
                response.read.return_value = json.dumps({"service":"echo-karaoke", "version":1, "instanceId":instance}).encode()
                self.assertEqual(find_running_service((8765,), instance="expected"),8765 if instance=="expected" else None)

    def test_main_reuses_existing_service_before_loading_models_or_cache(self):
        output = io.StringIO()
        with patch.object(sys, "argv", ["server.py"]), patch("server.find_running_service", return_value=8767), \
                patch("server.probe_device") as gpu, patch("server.Jobs") as jobs, \
                patch("server.bind_server") as bind, redirect_stdout(output):
            self.assertEqual(main(), 0)
        self.assertIn("已在运行", output.getvalue())
        self.assertIn(":8767", output.getvalue())
        gpu.assert_not_called()
        jobs.assert_not_called()
        bind.assert_not_called()

    def test_main_reports_fallback_port_and_closes_reserved_listener_and_jobs(self):
        output = io.StringIO()
        listener = Mock(server_port=8766)
        listener.serve_forever.side_effect = KeyboardInterrupt
        with patch.object(sys, "argv", ["server.py", "--device", "cpu"]), \
                patch("server.find_running_service", return_value=None), \
                patch("server.bind_server", return_value=listener), \
                patch("server.probe_device", return_value={"device": "cpu", "deviceName": "CPU"}), \
                patch("server.ModelManager"), patch("server.Jobs") as jobs, redirect_stdout(output):
            self.assertEqual(main(), 0)
        self.assertIn("已自动改用 8766", output.getvalue())
        self.assertIn("127.0.0.1:8766", output.getvalue())
        listener.server_close.assert_called_once()
        jobs.return_value.close.assert_called_once()

    def test_initialization_failure_releases_the_reserved_port(self):
        listener = Mock()
        with patch.object(sys, "argv", ["server.py"]), \
                patch("server.find_running_service", return_value=None), \
                patch("server.bind_server", return_value=listener), \
                patch("server.probe_device", side_effect=RuntimeError("GPU unavailable")), \
                patch("server.Jobs") as jobs, patch("sys.stderr", new_callable=io.StringIO):
            self.assertEqual(main(), 1)
        listener.server_close.assert_called_once()
        jobs.assert_not_called()

    def test_real_loopback_binding_never_requires_reverse_dns(self):
        from http.server import BaseHTTPRequestHandler
        with patch('socket.getfqdn', side_effect=AssertionError('loopback must not query DNS')):
            listener = bind_server(BaseHTTPRequestHandler, preferred=0, strict=True)
        try:
            self.assertEqual(listener.server_name, '127.0.0.1')
            self.assertGreater(listener.server_port, 0)
        finally:
            listener.server_close()

    def test_real_loopback_health_probe_distinguishes_other_program_from_echo(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading
        from server import handler
        class OtherProgram(BaseHTTPRequestHandler):
            def do_GET(self):
                data = b'{"service":"unrelated","version":1}'
                self.send_response(200)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
            def log_message(self, *args):
                pass
        other = ThreadingHTTPServer(("127.0.0.1", 0), OtherProgram)
        self.addCleanup(other.server_close)
        with patch("ports.PORTS", (other.server_port, 0)):
            echo = bind_server(handler(Mock(models=None, accelerator={})), preferred=other.server_port)
        self.addCleanup(echo.server_close)
        self.assertNotEqual(other.server_port, echo.server_port)
        import socket
        if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
            self.assertFalse(echo.allow_reuse_address)
            self.assertEqual(echo.socket.getsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE), 1)
        threads = []
        for server in (other, echo):
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            threads.append(thread)
        try:
            self.assertEqual(find_running_service((other.server_port, echo.server_port)), echo.server_port)
            connection = http.client.HTTPConnection("127.0.0.1", echo.server_port, timeout=2)
            try:
                connection.request("GET", "/health", headers={"X-Echo-Client": "echo-english"})
                health = json.loads(connection.getresponse().read())
                self.assertEqual(health["port"], echo.server_port)
            finally:
                connection.close()
        finally:
            for server, thread in zip((other, echo), threads):
                server.shutdown()
                thread.join(timeout=2)
