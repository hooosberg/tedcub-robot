#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v uv >/dev/null 2>&1; then
  echo "请先安装 uv: https://docs.astral.sh/uv/"
  exit 1
fi

uv venv --python 3.11 .venv
uv pip install --python .venv/bin/python -e ".[dev]"
.venv/bin/python -m pytest -q
echo "EmbodiedLimb Studio 安装并自检通过！"
