(() => {
  const state = {
    robots: [],
    scenes: [],
    brains: [],
    rooms: [],
    activeRoomId: null,
    messages: [],
    busy: false,
    liveSteps: [],
    liveText: "",
    telemetry: null,
    recordings: [],
    replayMode: false,
    orbitDrag: null,
  };

  const $ = (id) => document.getElementById(id);

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    return res.json();
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function refreshCameraImages(frameSeq) {
    if (state.replayMode) return;
    const q = `?t=${frameSeq || Date.now()}`;
    $("img-overview").src = `/api/camera/overview.png${q}`;
    $("img-robot").src = `/api/camera/robot.png${q}`;
    $("img-wrist").src = `/api/camera/wrist.png${q}`;
  }

  function updateComposerButton() {
    const btn = $("btn-send");
    const hasText = $("chat-input").value.trim().length > 0;
    if (state.busy && !hasText) {
      btn.textContent = "停止";
      btn.classList.add("stop-mode");
    } else if (state.busy && hasText) {
      btn.textContent = "插话";
      btn.classList.remove("stop-mode");
    } else {
      btn.textContent = "发送";
      btn.classList.remove("stop-mode");
    }
  }

  function renderQuickChips() {
    const robotId = state.telemetry?.robot_id || "so101_arm";
    const chips =
      robotId === "diff_rover_arm"
        ? [
            "检查状态并拍第一视角",
            "向前走 0.4 米",
            "左转 45 度",
            "把红色方块放到绿色区域",
            "机体复位",
          ]
        : [
            "把红色方块放到绿色区域",
            "抓取蓝色方块并验货",
            "拍一下腕部视角",
            "检查当前状态",
            "机体复位",
          ];
    $("quick-chips").innerHTML = chips
      .map((c) => `<button class="chip" data-text="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
      .join("");
    $("quick-chips").querySelectorAll(".chip").forEach((el) => {
      el.addEventListener("click", () => {
        $("chat-input").value = el.dataset.text;
        updateComposerButton();
        sendOrStop();
      });
    });
  }

  function renderRooms() {
    const list = $("room-list");
    list.innerHTML = state.rooms
      .map((r) => {
        const active = r.id === state.activeRoomId ? "active" : "";
        const tag = r.robot_id === "diff_rover_arm" ? "差速车" : "6轴臂";
        return `
          <div class="room-item ${active}" data-id="${r.id}">
            <div style="min-width:0">
              <div class="room-item-title">${escapeHtml(r.title)}</div>
              <div class="room-item-meta">${tag} · ${escapeHtml(r.brain_provider)}</div>
            </div>
            <button class="room-del" data-del="${r.id}" title="删除会话">×</button>
          </div>`;
      })
      .join("");

    list.querySelectorAll(".room-item").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.dataset.del) return;
        selectRoom(el.dataset.id);
      });
    });
    list.querySelectorAll(".room-del").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const id = btn.dataset.del;
        if (state.rooms.length <= 1) return;
        await api(`/api/rooms/${id}`, { method: "DELETE" });
        const data = await api("/api/rooms");
        state.rooms = data.rooms || [];
        if (state.activeRoomId === id && state.rooms[0]) {
          await selectRoom(state.rooms[0].id);
        } else {
          renderRooms();
        }
      });
    });
  }

  function formatStepsHtml(steps) {
    if (!steps || !steps.length) return "";
    const rows = steps
      .map((s) => {
        if (s.type === "tool_call") {
          return `<div class="step-item">▶ ${escapeHtml(s.tool)}(${escapeHtml(JSON.stringify(s.args || {}))})</div>`;
        }
        if (s.type === "tool_result") {
          const cls = s.ok ? "step-ok" : "step-err";
          return `<div class="step-item"><span class="${cls}">${s.ok ? "✓" : "✕"} ${escapeHtml(s.tool)}</span>: ${escapeHtml(s.summary || "")}</div>`;
        }
        return `<div class="step-item">· ${escapeHtml(s.summary || "")}</div>`;
      })
      .join("");
    return `<details class="steps-details"><summary>物理执行轨迹 (${steps.length} 步)</summary>${rows}</details>`;
  }

  function renderMessages() {
    const wrap = $("messages-list");
    if (!state.messages.length) {
      wrap.innerHTML = `
        <div class="msg-row assistant">
          <div class="msg-bubble">已接入真实 MuJoCo 物理上位机与独立 SOP 记忆内核。你可以直接发任务，右侧实时直播第一视角、腕部视角与关节遥测；运行中随时打字即可插话纠偏。</div>
        </div>`;
    } else {
      wrap.innerHTML = state.messages
        .map((m) => {
          const stepsHtml = m.role === "assistant" ? formatStepsHtml(m.steps) : "";
          const steerTag = m.meta?.steered ? " · 运行中插话" : "";
          const brainTag = m.meta?.provider ? ` · ${m.meta.provider}` : "";
          return `
            <div class="msg-row ${m.role}">
              ${stepsHtml}
              <div class="msg-bubble">${escapeHtml(m.content)}</div>
              <div class="msg-meta">${m.role === "user" ? "你" : "机器人搭档"}${steerTag}${brainTag}</div>
            </div>`;
        })
        .join("");
    }
    const sc = $("messages-scroll");
    sc.scrollTop = sc.scrollHeight;
  }

  function renderLiveTurn() {
    const box = $("live-turn-box");
    if (!state.busy) {
      box.classList.add("hidden");
      return;
    }
    box.classList.remove("hidden");
    $("live-turn-steps").innerHTML = state.liveSteps
      .slice(-8)
      .map((s) => {
        if (s.type === "tool_call") return `<div class="step-item">▶ ${escapeHtml(s.tool)}</div>`;
        if (s.type === "tool_result") {
          return `<div class="step-item"><span class="${s.ok ? "step-ok" : "step-err"}">${s.ok ? "✓" : "✕"} ${escapeHtml(s.tool)}</span> ${escapeHtml(s.summary || "")}</div>`;
        }
        return `<div class="step-item">· ${escapeHtml(s.summary || "")}</div>`;
      })
      .join("");
    $("live-turn-text").textContent = state.liveText || "";
    const sc = $("messages-scroll");
    sc.scrollTop = sc.scrollHeight;
  }

  function renderAndon(andon) {
    const tray = $("andon-tray");
    if (!andon || !andon.active) {
      tray.classList.add("hidden");
      return;
    }
    tray.classList.remove("hidden");
    $("andon-domain").textContent = andon.domain === "simulation" ? "安灯停线 · 物理异常" : "安灯停线 · 保护熔断";
    $("andon-reason").textContent = andon.reason || "";
    $("andon-options").innerHTML = (andon.options || [])
      .map((o) => `<button class="andon-btn" data-action="${o.id}">${escapeHtml(o.label)}</button>`)
      .join("");
    $("andon-options").querySelectorAll(".andon-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api("/api/andon/resolve", {
          method: "POST",
          body: JSON.stringify({ action_id: btn.dataset.action }),
        });
        renderAndon(null);
      });
    });
  }

  function renderTelemetry(tel) {
    if (!tel) return;
    state.telemetry = tel;
    $("obs-badge").textContent = `obs: ${tel.observation_id}`;
    $("sim-time-badge").textContent = `t = ${Number(tel.sim_time_s || 0).toFixed(2)}s`;
    $("chk-annotate").checked = !!tel.annotate_onboard;

    const tac = tel.tactile || {};
    const lf = tac.left_pad?.force_N ?? 0;
    const rf = tac.right_pad?.force_N ?? 0;
    $("tactile-pill").textContent = tac.bilateral_held
      ? `持物: ${tac.bilateral_held}`
      : `触觉: ${lf}/${rf}N`;

    $("tel-capsule").textContent = tel.capsule || "--";
    $("tel-ee").textContent = (tel.ee_position_m || []).map((v) => Number(v).toFixed(3)).join(", ");
    const bp = tel.base_pose || {};
    $("tel-base").textContent = `(${bp.x ?? 0}, ${bp.y ?? 0}) yaw=${bp.yaw ?? 0}`;
    $("tel-gripper").textContent = `${tel.gripper_opening_m ?? 0}m / ${tac.bilateral_held || "空"}`;
    $("tel-budget").textContent = `${tel.actions_used}/${tel.max_actions} · ${tel.lease?.locked ? "已锁" : "空闲"}`;

    const ray = tel.wrist_rangefinder || {};
    $("tel-tactile").innerHTML = `
      <div>左指垫：<b>${lf} N</b> (${(tac.left_pad?.contacted_objects || []).join(", ") || "无接触"})</div>
      <div>右指垫：<b>${rf} N</b> (${(tac.right_pad?.contacted_objects || []).join(", ") || "无接触"})</div>
      <div>腕部激光：<b>${ray.distance_m ?? "--"} m</b> → ${escapeHtml(ray.surface_type || "--")} (${escapeHtml(ray.hit_geom || "--")})</div>`;

    const jRows = Object.entries(tel.joints || {})
      .map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${v.pos}</td><td>${v.vel}</td></tr>`)
      .join("");
    $("tel-joints").innerHTML = jRows;

    const objs = tel.monitor_ground_truth?.objects || [];
    $("tel-objects").innerHTML = objs
      .map((o) => `<div><b>${escapeHtml(o.label)}</b> (${o.ref}): [${o.pos.join(", ")}] v=${o.speed_m_s}m/s</div>`)
      .join("");

    renderAndon(tel.andon);
  }

  async function refreshSopPane() {
    const robotId = state.telemetry?.robot_id || "so101_arm";
    const roomId = state.activeRoomId || "default";
    const data = await api(`/api/sop?robot_id=${encodeURIComponent(robotId)}&room_id=${encodeURIComponent(roomId)}`);
    $("sop-markdown").textContent = data.sop_markdown || "（暂无机型 SOP）";
    $("sop-run").textContent = JSON.stringify(data.run_state || {}, null, 2);
    $("sop-trails").innerHTML = (data.trails || [])
      .slice()
      .reverse()
      .map((t) => {
        const cls = t.symbol === "x" ? "sym-x" : t.symbol === "+" ? "sym-plus" : "sym-bang";
        return `<div class="trail-entry"><span class="trail-sym ${cls}">[${t.symbol}]</span> <b>${escapeHtml(t.scope)}</b>: ${escapeHtml(t.note)}</div>`;
      })
      .join("") || "<div class='trail-entry'>暂无避坑痕量</div>";
  }

  async function refreshRecordings() {
    const data = await api("/api/recordings");
    state.recordings = data.frames || [];
    const slider = $("replay-slider");
    slider.max = Math.max(0, state.recordings.length - 1);
    if (!state.replayMode) {
      slider.value = slider.max;
      $("replay-meta").textContent = `实时模式 (${state.recordings.length} 帧)`;
    }
  }

  async function selectRoom(roomId) {
    state.activeRoomId = roomId;
    const data = await api(`/api/rooms/${roomId}/messages`);
    const room = data.room;
    state.messages = data.messages || [];
    state.busy = !!data.active_turn?.busy;
    state.liveSteps = data.active_turn?.steps || [];
    state.liveText = data.active_turn?.partial_text || "";

    $("room-title").textContent = room.title;
    $("select-robot").value = room.robot_id;
    $("select-scene").value = room.scene_id;
    $("select-brain").value = room.brain_provider;

    // Sync physics world to room's robot & scene if different
    if (state.telemetry && (state.telemetry.robot_id !== room.robot_id || state.telemetry.scene_id !== room.scene_id)) {
      const sw = await api("/api/env/switch", {
        method: "POST",
        body: JSON.stringify({ robot_id: room.robot_id, scene_id: room.scene_id }),
      });
      renderTelemetry(sw.telemetry);
      refreshCameraImages(sw.telemetry?.frame_seq);
    }

    renderRooms();
    renderMessages();
    renderLiveTurn();
    renderQuickChips();
    updateComposerButton();
    refreshSopPane();
  }

  async function sendOrStop() {
    const input = $("chat-input");
    const text = input.value.trim();
    if (state.busy && !text) {
      await api(`/api/rooms/${state.activeRoomId}/stop`, { method: "POST", body: "{}" });
      return;
    }
    if (!text || !state.activeRoomId) return;
    input.value = "";
    state.replayMode = false;
    updateComposerButton();
    await api(`/api/rooms/${state.activeRoomId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  function connectSSE() {
    const es = new EventSource("/api/events");
    es.addEventListener("telemetry_frame", (e) => {
      const payload = JSON.parse(e.data);
      renderTelemetry(payload.telemetry);
      refreshCameraImages(payload.frame_seq);
      refreshRecordings();
    });
    es.addEventListener("message_created", (e) => {
      const { room_id, message } = JSON.parse(e.data);
      if (room_id === state.activeRoomId) {
        if (!state.messages.some((m) => m.id === message.id)) {
          state.messages.push(message);
          renderMessages();
        }
      }
    });
    es.addEventListener("turn_start", (e) => {
      const { room_id } = JSON.parse(e.data);
      if (room_id === state.activeRoomId) {
        state.busy = true;
        state.liveSteps = [];
        state.liveText = "";
        renderLiveTurn();
        updateComposerButton();
      }
    });
    es.addEventListener("turn_step", (e) => {
      const { room_id, step } = JSON.parse(e.data);
      if (room_id === state.activeRoomId) {
        state.liveSteps.push(step);
        renderLiveTurn();
      }
    });
    es.addEventListener("turn_delta", (e) => {
      const { room_id, chunk } = JSON.parse(e.data);
      if (room_id === state.activeRoomId) {
        state.liveText += chunk;
        renderLiveTurn();
      }
    });
    es.addEventListener("turn_done", (e) => {
      const { room_id, message, andon } = JSON.parse(e.data);
      if (room_id === state.activeRoomId) {
        state.busy = false;
        state.liveSteps = [];
        state.liveText = "";
        if (message && !state.messages.some((m) => m.id === message.id)) {
          state.messages.push(message);
        }
        renderLiveTurn();
        renderMessages();
        renderAndon(andon);
        updateComposerButton();
        refreshSopPane();
      }
    });
    es.addEventListener("andon_update", (e) => {
      const { andon } = JSON.parse(e.data);
      renderAndon(andon);
    });
    es.onerror = () => {
      $("conn-text").textContent = "重连中...";
    };
    es.onopen = () => {
      $("conn-text").textContent = "MuJoCo 真物理在线";
    };
  }

  async function init() {
    const boot = await api("/api/bootstrap");
    state.robots = boot.robots || [];
    state.scenes = boot.scenes || [];
    state.brains = boot.brains || [];
    state.rooms = boot.rooms || [];

    $("select-robot").innerHTML = state.robots.map((r) => `<option value="${r.id}">${escapeHtml(r.title)}</option>`).join("");
    $("select-scene").innerHTML = state.scenes.map((s) => `<option value="${s.id}">${escapeHtml(s.title)}</option>`).join("");
    $("select-brain").innerHTML = state.brains
      .map((b) => `<option value="${b.id}" ${b.available ? "" : "disabled"}>${escapeHtml(b.label)}</option>`)
      .join("");

    if (boot.api_settings) {
      $("cfg-openai-url").value = boot.api_settings.openai_base_url || "";
      $("cfg-openai-model").value = boot.api_settings.openai_model || "";
      $("cfg-ollama-url").value = boot.api_settings.ollama_base_url || "";
      $("cfg-ollama-model").value = boot.api_settings.ollama_model || "";
    }

    renderTelemetry(boot.telemetry);
    refreshCameraImages(boot.telemetry?.frame_seq);
    if (state.rooms[0]) {
      await selectRoom(state.rooms[0].id);
    }
    await refreshRecordings();
    connectSSE();

    // Wire events
    $("btn-send").addEventListener("click", sendOrStop);
    $("chat-input").addEventListener("input", updateComposerButton);
    $("chat-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        sendOrStop();
      }
    });

    $("btn-new-arm").addEventListener("click", async () => {
      const res = await api("/api/rooms", {
        method: "POST",
        body: JSON.stringify({ robot_id: "so101_arm", scene_id: "workbench", title: "SO-101 6轴臂实验" }),
      });
      state.rooms.unshift(res.room);
      renderTelemetry(res.telemetry);
      refreshCameraImages(res.telemetry?.frame_seq);
      await selectRoom(res.room.id);
    });

    $("btn-new-rover").addEventListener("click", async () => {
      const res = await api("/api/rooms", {
        method: "POST",
        body: JSON.stringify({ robot_id: "diff_rover_arm", scene_id: "lab_room", title: "差速轮操作车实验" }),
      });
      state.rooms.unshift(res.room);
      renderTelemetry(res.telemetry);
      refreshCameraImages(res.telemetry?.frame_seq);
      await selectRoom(res.room.id);
    });

    async function updateRoomConfig(patch) {
      const res = await api(`/api/rooms/${state.activeRoomId}/config`, {
        method: "POST",
        body: JSON.stringify(patch),
      });
      if (res.room) {
        const idx = state.rooms.findIndex((r) => r.id === res.room.id);
        if (idx >= 0) state.rooms[idx] = res.room;
        renderRooms();
      }
      if (res.telemetry) {
        renderTelemetry(res.telemetry);
        refreshCameraImages(res.telemetry.frame_seq);
        renderQuickChips();
        refreshSopPane();
      }
    }

    $("select-robot").addEventListener("change", (e) => {
      const rid = e.target.value;
      const defaultScene = rid === "diff_rover_arm" ? "lab_room" : "workbench";
      $("select-scene").value = defaultScene;
      updateRoomConfig({ robot_id: rid, scene_id: defaultScene });
    });
    $("select-scene").addEventListener("change", (e) => updateRoomConfig({ scene_id: e.target.value }));
    $("select-brain").addEventListener("change", (e) => updateRoomConfig({ brain_provider: e.target.value }));

    $("btn-reset-robot").addEventListener("click", async () => {
      const r = await api("/api/env/reset_robot", { method: "POST", body: "{}" });
      renderTelemetry(r.telemetry);
      refreshCameraImages(r.telemetry?.frame_seq);
    });
    $("btn-reset-scene").addEventListener("click", async () => {
      const r = await api("/api/env/reset_scene", { method: "POST", body: "{}" });
      renderTelemetry(r.telemetry);
      refreshCameraImages(r.telemetry?.frame_seq);
    });
    $("btn-e-stop").addEventListener("click", async () => {
      await api("/api/robot/tool", { method: "POST", body: JSON.stringify({ tool: "robot_stop", args: { reason: "human_e_stop" } }) });
    });

    $("chk-annotate").addEventListener("change", async (e) => {
      await api("/api/camera/angle", { method: "POST", body: JSON.stringify({ annotate: e.target.checked }) });
    });

    // Right pane tabs
    document.querySelectorAll(".pane-tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".pane-tab").forEach((t) => t.classList.remove("active"));
        document.querySelectorAll(".pane-body").forEach((b) => b.classList.remove("active"));
        tab.classList.add("active");
        $(`tab-${tab.dataset.tab}`).classList.add("active");
        if (tab.dataset.tab === "sop") refreshSopPane();
      });
    });

    // Camera presets & drag-to-orbit
    document.querySelectorAll("[data-preset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const isRoom = state.telemetry?.scene_id === "lab_room";
        const presets = {
          iso: { azimuth: 130, elevation: -32, distance: isRoom ? 3.4 : 1.35 },
          top: { azimuth: 0, elevation: -86, distance: isRoom ? 4.4 : 1.55 },
          side: { azimuth: 90, elevation: -16, distance: isRoom ? 3.2 : 1.25 },
        };
        await api("/api/camera/angle", { method: "POST", body: JSON.stringify(presets[btn.dataset.preset]) });
      });
    });

    const ovWrap = $("overview-wrap");
    ovWrap.addEventListener("mousedown", (e) => {
      const ang = state.telemetry?.camera_angle || { azimuth: 128, elevation: -30, distance: 1.35 };
      state.orbitDrag = { x: e.clientX, y: e.clientY, ...ang };
    });
    window.addEventListener("mouseup", async (e) => {
      if (!state.orbitDrag) return;
      const dx = e.clientX - state.orbitDrag.x;
      const dy = e.clientY - state.orbitDrag.y;
      const nextAz = state.orbitDrag.azimuth - dx * 0.4;
      const nextEl = Math.max(-88, Math.min(-6, state.orbitDrag.elevation - dy * 0.25));
      const dist = state.orbitDrag.distance;
      state.orbitDrag = null;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        await api("/api/camera/angle", { method: "POST", body: JSON.stringify({ azimuth: nextAz, elevation: nextEl, distance: dist }) });
      }
    });

    // Replay slider
    $("replay-slider").addEventListener("input", (e) => {
      const idx = Number(e.target.value);
      const frame = state.recordings[idx];
      if (!frame) return;
      state.replayMode = true;
      $("img-overview").src = `/api/recordings/${frame.id}.png`;
      $("replay-meta").textContent = `回放 #${idx + 1}/${state.recordings.length} (t=${frame.sim_time_s}s)`;
    });
    $("btn-replay-live").addEventListener("click", () => {
      state.replayMode = false;
      refreshCameraImages(Date.now());
      $("replay-meta").textContent = `实时模式 (${state.recordings.length} 帧)`;
    });

    // SOP trail form
    $("trail-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const note = $("trail-note").value.trim();
      if (!note) return;
      await api("/api/sop/trails", {
        method: "POST",
        body: JSON.stringify({ symbol: $("trail-symbol").value, note }),
      });
      $("trail-note").value = "";
      refreshSopPane();
    });

    // API settings modal
    $("btn-api-settings").addEventListener("click", () => $("api-modal").classList.remove("hidden"));
    $("btn-close-modal").addEventListener("click", () => $("api-modal").classList.add("hidden"));
    $("btn-save-api").addEventListener("click", async () => {
      await api("/api/settings/api", {
        method: "POST",
        body: JSON.stringify({
          openai_base_url: $("cfg-openai-url").value,
          openai_api_key: $("cfg-openai-key").value,
          openai_model: $("cfg-openai-model").value,
          ollama_base_url: $("cfg-ollama-url").value,
          ollama_model: $("cfg-ollama-model").value,
        }),
      });
      $("api-modal").classList.add("hidden");
    });
  }

  init();
})();
