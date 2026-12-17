#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
REPO_ROOT="$(pwd)"

APP_PORT="${EMBODIED_APP_PORT:-8790}"
SUP_PORT="${EMBODIED_SUPERVISOR_PORT:-8791}"
SIM_PORT="${EMBODIED_SIM_PORT:-8792}"
APP_URL="http://127.0.0.1:${APP_PORT}"
SUP_URL="http://127.0.0.1:${SUP_PORT}"
SIM_URL="http://127.0.0.1:${SIM_PORT}"
DATA_DIR="${REPO_ROOT}/runs/tedcub-data"
SOP_DIR="${REPO_ROOT}/sop"
DETACH="${REPO_ROOT}/studio-app/scripts/detach.mjs"

mkdir -p "${REPO_ROOT}/runs" "${DATA_DIR}"

stop_all() {
  if [ -f "${REPO_ROOT}/runs/supervisor.lock" ]; then
    SUP_PID=$(node -e "try{console.log(JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).pid||'')}catch{}" "${REPO_ROOT}/runs/supervisor.lock" 2>/dev/null || true)
    if [ -n "${SUP_PID}" ] && kill -0 "${SUP_PID}" 2>/dev/null; then
      echo "正在优雅停止 Tedcub Robot 守护器 (PID ${SUP_PID})..."
      kill -TERM "${SUP_PID}" 2>/dev/null || true
      for _ in $(seq 1 30); do
        kill -0 "${SUP_PID}" 2>/dev/null || break
        sleep 0.2
      done
    fi
  fi
  for port in "${APP_PORT}" "${SUP_PORT}" "${SIM_PORT}"; do
    pids=$(lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true)
    if [ -n "${pids}" ]; then
      kill ${pids} 2>/dev/null || true
    fi
  done
  sleep 0.5
}

if [ "${1:-}" = "--stop" ]; then
  stop_all
  echo "Tedcub Robot 双引擎服务已全部停止。"
  exit 0
fi

if [ "${1:-}" = "--restart" ]; then
  stop_all
fi

if [ ! -x ".venv/bin/python" ]; then
  echo "首次启动，正在准备 Python 物理仿真虚拟环境..."
  ./setup.sh
fi

if [ ! -f "studio-app/packages/server/dist/server.mjs" ] || [ ! -f "studio-app/packages/web-chat/dist/index.html" ]; then
  echo "正在构建 Tedcub Robot 客户端..."
  npm --prefix "${REPO_ROOT}/studio-app" run build:web
  npm --prefix "${REPO_ROOT}/studio-app" run build:server
fi

if curl -sf "${SUP_URL}/health" >/dev/null 2>&1; then
  echo "Tedcub Robot 守护器已在运行 (${SUP_URL})，复用现有双引擎服务..."
else
  # Clean any orphaned listeners left by legacy unsupervised runs
  for port in "${APP_PORT}" "${SUP_PORT}" "${SIM_PORT}"; do
    pids=$(lsof -tiTCP:"${port}" -sTCP:LISTEN 2>/dev/null || true)
    if [ -n "${pids}" ]; then
      echo "清理端口 ${port} 上的旧残留进程: ${pids}"
      kill ${pids} 2>/dev/null || true
    fi
  done
  sleep 0.6

  echo "正在以常驻双引擎守护模式启动 Tedcub Robot (8790/8791/8792)..."
  env -u TEDCUB_SHELL_SUPERVISED \
    EMBODIED_REPO_ROOT="${REPO_ROOT}" \
    EMBODIED_APP_PORT="${APP_PORT}" \
    EMBODIED_SUPERVISOR_PORT="${SUP_PORT}" \
    EMBODIED_SIM_PORT="${SIM_PORT}" \
    EMBODIED_DATA_DIR="${DATA_DIR}" \
    EMBODIED_SOP_DIR="${SOP_DIR}" \
    node "${DETACH}" --log "${REPO_ROOT}/runs/supervisor.log" --cwd "${REPO_ROOT}" -- \
    node "${REPO_ROOT}/scripts/studio_supervisor.mjs" >/dev/null
fi

for _ in $(seq 1 60); do
  if curl -sf "${SIM_URL}/api/health" >/dev/null 2>&1 && curl -sf "${APP_URL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

TEDCUB_STUDIO_URL="${APP_URL}" node "${REPO_ROOT}/scripts/seed_robot_rooms.mjs" || true

# Focus/reload existing Chrome Tedcub Robot window, or launch a fresh app window
if [ -x "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" ]; then
  osascript - "${APP_URL}" <<'EOF' >/dev/null 2>&1 || open -na "/Applications/Google Chrome.app" --args --app="${APP_URL}" --window-size=1480,940
on run argv
  set targetUrl to item 1 of argv
  tell application "System Events"
    set chromeRunning to (name of processes) contains "Google Chrome"
  end tell
  if chromeRunning then
    tell application "Google Chrome"
      repeat with w in windows
        repeat with t in tabs of w
          if (URL of t) starts with targetUrl then
            reload t
            set index of w to 1
            activate
            return "reloaded"
          end if
        end repeat
      end repeat
    end tell
  end if
  do shell script "open -na '/Applications/Google Chrome.app' --args --app=" & quoted form of targetUrl & " --window-size=1480,940"
  return "opened"
end run
EOF
else
  open "${APP_URL}"
fi

echo "Tedcub Robot 已在守护模式下就绪："
echo "  - 桌面聊天台：${APP_URL}"
echo "  - 物理仿真台：${SIM_URL}"
echo "  - 守护控制面：${SUP_URL}/health"
echo "提示：关闭本终端窗口不会中断 Tedcub Robot 运行；如需停止请运行 ./launch_workbench.command --stop"
