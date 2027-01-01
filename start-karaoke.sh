#!/usr/bin/env bash
# Compatibility alias; same one-key and background options as run.sh.
set -euo pipefail
project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
exec bash "$project_dir/run.sh" "$@"
