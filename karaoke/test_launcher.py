"""Lightweight launcher tests; all service processes and data are disposable."""
import argparse
import contextlib
import http.client
import io
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

import launcher
from service_state import InstanceLock, identity, is_running, read_json, write_json


class LauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='echo launcher 中文 ')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def args(self, **kwargs):
        return argparse.Namespace(cache=None, port=None, device=None, background=False, reuse=False, **kwargs)

    def health(self, cache=None, managed=False):
        return {'service':'echo-karaoke','version':1,'ready':True,'managed':managed,
                'installationId':identity(self.root,self.root),'instanceId':identity(self.root,cache or self.root/'.cache/karaoke'),'device':'cpu'}

    def test_help_and_read_only_actions_do_not_create_runtime_files_or_install(self):
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(SystemExit) as result:
                launcher.main(['--help'], root=self.root)
            self.assertEqual(result.exception.code,0)
            with patch('launcher.probe',return_value=None), patch('launcher.subprocess.Popen') as popen:
                self.assertEqual(launcher.main(['--status'],root=self.root),0)
                self.assertEqual(launcher.main(['--logs'],root=self.root),0)
                self.assertEqual(launcher.main(['--stop'],root=self.root),0)
                popen.assert_not_called()
        self.assertEqual(list(self.root.iterdir()),[])

    def test_os_lock_ownership_is_released_and_stale_files_do_not_mean_running(self):
        state=self.root/'state';lock=InstanceLock(state/'running.lock')
        self.assertFalse(is_running(state));self.assertFalse(state.exists())
        self.assertTrue(lock.acquire())
        try:self.assertTrue(is_running(state))
        finally:lock.close()
        self.assertFalse(is_running(state));self.assertTrue((state/'running.lock').exists())

    def test_atomic_state_round_trip_preserves_unicode_and_private_permissions(self):
        path=self.root/'state/data.json';write_json(path,{'text':'中文 空格'})
        self.assertEqual(read_json(path),{'text':'中文 空格'})
        if os.name!='nt':self.assertEqual(path.stat().st_mode&0o777,0o600)
        self.assertEqual(list(path.parent.glob('.echo-*')),[])
        path.write_text('[]')
        with self.assertRaises(ValueError):read_json(path)

    def test_concurrent_launch_does_not_return_install_permission(self):
        state=self.root/'.cache/service';lock=InstanceLock(state/'start.lock');self.assertTrue(lock.acquire())
        args=self.args();args.reuse=True
        try:
            with patch('launcher.probe',return_value=None):
                with self.assertRaisesRegex(RuntimeError,'不会并行安装'):launcher.start(self.root,args)
        finally:lock.close()

    def test_existing_foreground_reused_before_any_install_and_background_request_is_explained(self):
        args=self.args();args.background=True
        with patch('launcher.probe',return_value=self.health()), patch('launcher.interpreter') as interpreter, contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(launcher.start(self.root,args),0)
        self.assertIn('仍为前台',output.getvalue());interpreter.assert_not_called()
        self.assertFalse((self.root/'.cache/service').exists())

    def test_reuse_probe_returns_distinct_not_running_code_without_writing(self):
        args=self.args();args.reuse=True
        with patch('launcher.probe',return_value=None):self.assertEqual(launcher.start(self.root,args),3)
        self.assertFalse((self.root/'.cache').exists())

    def test_running_background_reused_and_explicit_config_change_is_rejected(self):
        state=self.root/'.cache/service';cache=self.root/'custom cache'
        write_json(state/'launch.json',{'port':8767,'cache':str(cache),'device':'cpu'})
        lock=InstanceLock(state/'running.lock');self.assertTrue(lock.acquire())
        try:
            with patch('launcher.probe',return_value=self.health(cache,True)), contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(launcher.start(self.root,self.args()),0)
                args=self.args();args.device='cuda'
                with self.assertRaisesRegex(RuntimeError,'不同设置'):launcher.start(self.root,args)
        finally:lock.close()

    def test_foreign_port_rejection_does_not_change_credentials_or_start_process(self):
        args=self.args();args.background=True
        with patch('launcher.existing',return_value=None),patch('launcher.check_port',side_effect=RuntimeError('后台端口被占用')),patch('launcher.interpreter',return_value=Path(sys.executable)),patch('launcher.subprocess.Popen') as process:
            with self.assertRaisesRegex(RuntimeError,'被占用'):launcher.start(self.root,args)
        self.assertFalse((self.root/'.cache/service/control.key').exists());process.assert_not_called()

    def test_stop_refuses_wrong_instance_without_sending_control_secret(self):
        state=self.root/'.cache/service';write_json(state/'launch.json',{'port':8765,'cache':str(self.root/'cache')})
        lock=InstanceLock(state/'running.lock');self.assertTrue(lock.acquire())
        try:
            with patch('launcher.probe',return_value={'ready':True,'instanceId':'foreign','managed':True}), patch('launcher.http.client.HTTPConnection') as connection:
                with self.assertRaisesRegex(RuntimeError,'另一实例'):launcher.stop(self.root,timeout=.5)
                connection.assert_not_called()
        finally:lock.close()

    def test_status_recognizes_foreground_without_claiming_it_is_managed(self):
        with patch('launcher.probe',return_value=self.health()):info=launcher.status(self.root)
        self.assertTrue(info['ready']);self.assertEqual(info['mode'],'foreground')
        self.assertIn('Ctrl+C',info['note']);self.assertFalse((self.root/'.cache').exists())

    def test_log_tail_is_bounded_and_query_does_not_truncate_or_rewrite(self):
        state=self.root/'state';state.mkdir();path=state/'service.log'
        path.write_text('\n'.join(f'line-{i}' for i in range(100)),encoding='utf-8');before=path.read_bytes()
        with contextlib.redirect_stdout(io.StringIO()) as output:launcher.show_logs(state)
        self.assertEqual(len(output.getvalue().splitlines()),50);self.assertIn('line-99',output.getvalue());self.assertNotIn('line-49\n',output.getvalue())
        self.assertEqual(path.read_bytes(),before)

    def test_detached_spawn_options_are_portable_and_failures_show_logs(self):
        args=self.args();args.background=True
        process=Mock(returncode=17);process.poll.return_value=17
        with patch('launcher.existing',return_value=None),patch('launcher.probe',return_value=None),patch('launcher.check_port'),patch('launcher.interpreter',return_value=Path(sys.executable)),patch('launcher.subprocess.Popen',return_value=process) as spawn,contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError,'退出码 17'):launcher.start(self.root,args)
        kwargs=spawn.call_args.kwargs
        self.assertEqual(kwargs['stdin'],subprocess.DEVNULL);self.assertTrue(kwargs['close_fds']);self.assertEqual(kwargs['cwd'],self.root)
        if os.name=='nt':self.assertEqual(kwargs['creationflags'],subprocess.DETACHED_PROCESS|subprocess.CREATE_NEW_PROCESS_GROUP)
        else:self.assertTrue(kwargs['start_new_session'])
        self.assertNotIn('shell',kwargs)

    def test_http_probe_timeout_does_not_mean_a_free_windows_port_is_busy(self):
        args=self.args();args.background=True
        process=Mock();process.poll.return_value=None
        with patch('launcher.probe',return_value={'foreign':True,'reason':'TimeoutError'}),patch('launcher.check_port') as check,patch('launcher.interpreter',return_value=Path(sys.executable)),patch('launcher.subprocess.Popen',return_value=process) as spawn,patch('launcher.status',return_value={'ready':True,'address':'http://127.0.0.1:8765'}),contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(launcher.start(self.root,args),0)
        check.assert_called_once_with(8765);spawn.assert_called_once()

    @unittest.skipIf(os.name=='nt','POSIX pseudo-terminal test; PowerShell parser is tested natively in CI')
    def test_interactive_menu_explains_options_and_exit_never_installs(self):
        import pty
        import shutil
        shutil.copyfile(Path(__file__).parent.parent/'run.sh',self.root/'run.sh')
        master,slave=pty.openpty()
        try:
            process=subprocess.Popen(['bash',str(self.root/'run.sh')],stdin=slave,stdout=slave,stderr=slave)
            os.close(slave);slave=None
            import select
            output=b'';sent=False;deadline=time.monotonic()+5
            while time.monotonic()<deadline:
                readable,_,_=select.select([master],[],[],.1)
                if readable:
                    try:chunk=os.read(master,4096)
                    except OSError:break
                    if not chunk:break
                    output+=chunk
                    if not sent and '请选择 [1]：'.encode('utf-8') in output:
                        os.write(master,b'0\n');sent=True
                elif process.poll() is not None:break
            self.assertTrue(sent,'menu prompt did not appear')
            self.assertEqual(process.wait(timeout=2),0)
            text=output.decode('utf-8',errors='replace')
            self.assertIn('前台启动',text);self.assertIn('后台启动',text);self.assertIn('查看最近日志',text)
            self.assertFalse((self.root/'.cache').exists());self.assertFalse((self.root/'.venv').exists())
        finally:
            os.close(master)
            if slave is not None:os.close(slave)


class RealServiceTests(unittest.TestCase):
    def test_private_stop_endpoint_and_health_do_not_expose_secret(self):
        from ports import ThreadingHTTPServer
        from server import handler
        server=ThreadingHTTPServer(('127.0.0.1',0),handler(Mock(models=None,accelerator={})))
        server.instance_id='test-instance';server.installation_id='test-installation';server.managed=True;server.control_key='private-test-control-key'
        thread=threading.Thread(target=server.serve_forever);thread.start()
        try:
            health=launcher.probe(server.server_port);self.assertTrue(health['ready']);self.assertNotIn('private-test-control-key',json.dumps(health))
            for key,expected in [('',403),('wrong',403),('private-test-control-key',202)]:
                connection=http.client.HTTPConnection('127.0.0.1',server.server_port,timeout=2)
                connection.request('POST','/control/stop',b'{}',{'X-Echo-Client':'echo-english','X-Echo-Control':key})
                response=connection.getresponse();response.read();self.assertEqual(response.status,expected);connection.close()
            thread.join(timeout=2);self.assertFalse(thread.is_alive())
        finally:server.shutdown();server.server_close();thread.join(timeout=2)

    def test_background_survives_launcher_exit_reuses_and_stops_without_changing_data(self):
        with tempfile.TemporaryDirectory(prefix='echo detached 中文 ') as directory:
            root=Path(directory);worker=root/'karaoke';worker.mkdir()
            for name in ('launcher.py','service_state.py','server.py','ports.py','models.py'):
                (worker/name).write_bytes((Path(__file__).parent/name).read_bytes())
            cache=root/'.cache/karaoke';cache.mkdir(parents=True);sentinel=cache/'existing-user-file';sentinel.write_bytes(b'keep original data')
            port=None
            for candidate in range(8765,8775):
                with socket.socket() as sock:
                    if hasattr(socket,'SO_EXCLUSIVEADDRUSE'):sock.setsockopt(socket.SOL_SOCKET,socket.SO_EXCLUSIVEADDRUSE,1)
                    try:sock.bind(('127.0.0.1',candidate));port=candidate;break
                    except OSError:pass
            if port is None:self.skipTest('all extension ports busy')
            # Override only environment discovery. Run the actual launcher/server/process detach path.
            bootstrap='import sys;from pathlib import Path;sys.path.insert(0,sys.argv.pop(1));import launcher;launcher.interpreter=lambda root:Path(sys.executable);sys.exit(launcher.main())'
            prefix=[sys.executable,'-c',bootstrap,str(worker)]
            env={**os.environ,'PYTHONUTF8':'1'}
            try:
                result=subprocess.run(prefix+['--background','--port',str(port),'--device','cpu'],capture_output=True,text=True,encoding='utf-8',env=env,timeout=15)
                self.assertEqual(result.returncode,0,result.stdout+result.stderr)
                health=launcher.probe(port);self.assertEqual(health['instanceId'],identity(root,cache));self.assertTrue(health['managed']);self.assertTrue(is_running(root/'.cache/service'))
                key=(root/'.cache/service/control.key').read_bytes()
                repeat=subprocess.run(prefix+['--background'],capture_output=True,text=True,encoding='utf-8',env=env,timeout=10)
                self.assertEqual(repeat.returncode,0,repeat.stderr);self.assertIn('复用',repeat.stdout);self.assertEqual((root/'.cache/service/control.key').read_bytes(),key)
                status=subprocess.run(prefix+['--status'],capture_output=True,text=True,encoding='utf-8',env=env,timeout=10)
                self.assertTrue(json.loads(status.stdout)['ready'])
                stopped=subprocess.run(prefix+['--stop'],capture_output=True,text=True,encoding='utf-8',env=env,timeout=15)
                self.assertEqual(stopped.returncode,0,stopped.stdout+stopped.stderr);self.assertFalse(is_running(root/'.cache/service'));self.assertFalse(read_json(root/'.cache/service/runtime.json')['running'])
                self.assertEqual(sentinel.read_bytes(),b'keep original data')
                self.assertTrue((root/'.cache/service/service.log').is_file())
            finally:
                if is_running(root/'.cache/service'):
                    subprocess.run(prefix+['--stop'],capture_output=True,env=env,timeout=15)


if __name__=='__main__':unittest.main()
