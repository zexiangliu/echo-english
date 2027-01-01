#!/usr/bin/env bash
# One-key install + foreground start; optional detached background, no global CLI.
set -euo pipefail
entry="${BASH_SOURCE[0]}"
while [[ -L "$entry" ]];do
  base="$(cd -- "$(dirname -- "$entry")" && pwd -P)"
  link="$(readlink "$entry")"
  if [[ "$link" == /* ]];then entry="$link";else entry="$base/$link";fi
done
project_dir="$(cd -- "$(dirname -- "$entry")" && pwd -P)"
if [[ $# -eq 0 && -t 0 && -t 1 ]];then
  printf '\nEcho 本机伴奏服务\n首次启动自动安装缺少的依赖；已有环境会复用，不更新显卡驱动。\n'
  printf '  1. 前台启动（推荐首次使用，需保持终端开启）\n  2. 后台启动（可关闭终端，不设登录自启）\n  3. 停止本项目的后台服务\n  4. 查看状态\n  5. 查看最近日志\n  0. 退出\n'
  read -r -p '请选择 [1]：' choice || exit 0
  case "${choice:-1}" in
    1) ;;2) set -- --background;;3) set -- --stop;;4) set -- --status;;5) set -- --logs;;0) exit 0;;
    *) echo '无效选项，请重新运行。' >&2;exit 2;;
  esac
  printf '提示：可用 ./run.sh --help 查看参数，或直接运行 ./run.sh --background。\n\n'
fi
read_only=false
for arg in "$@";do
  case "$arg" in --help|-h|--status|--logs|--stop) read_only=true;;esac
done
find_runtime() {
  if [[ -x "$project_dir/.venv/bin/python" ]];then python_bin="$project_dir/.venv/bin/python";return 0;fi
  for candidate in python3.12 python3.11 python3.10 python3;do
    if command -v "$candidate" >/dev/null 2>&1 && "$candidate" -c 'import sys;assert sys.version_info >= (3,10)' >/dev/null 2>&1;then python_bin="$(command -v "$candidate")";return 0;fi
  done
  return 1
}
if [[ "$read_only" == true ]];then
  if ! find_runtime;then
    for arg in "$@";do
      if [[ "$arg" == --help || "$arg" == -h ]];then
        printf 'Echo：运行 ./run.sh 显示说明菜单并一键安装启动。\n参数：--background 后台启动，--stop 停止，--status 状态，--logs 日志。\n';exit 0
      fi
    done
    echo '需要 Python 3.10+ 才能查看状态或日志；启动安装请运行 ./run.sh。' >&2;exit 1
  fi
  exec "$python_bin" "$project_dir/karaoke/launcher.py" "$@"
fi
# Validate flags and reuse a running instance BEFORE touching its dependencies.
if find_runtime;then
  if "$python_bin" "$project_dir/karaoke/launcher.py" --reuse "$@";then exit 0;
  else result=$?;[[ "$result" == 3 ]] || exit "$result";fi
fi
ECHO_INSTALL_ONLY=1 bash "$project_dir/karaoke/setup-and-start.sh"
exec "$project_dir/.venv/bin/python" "$project_dir/karaoke/launcher.py" "$@"
