(() => {
  "use strict";

  const cfg = window.TEST_FAKE_CONFIG || {};
  const API_BASE = String(cfg.API_BASE || "").replace(/\/$/, "");
  const AI_FALLBACK_MIN_MS = Number(cfg.AI_FALLBACK_MIN_MS || 4500);
  const AI_FALLBACK_MAX_MS = Number(cfg.AI_FALLBACK_MAX_MS || 10500);
  const GAME_SECONDS = Number(cfg.GAME_SECONDS || 60);
  const MAX_MESSAGES = Number(cfg.MAX_MESSAGES || 6);
  const STORAGE_KEY = "test_fake_v2_profile";
  const PLAYER_ID_KEY = "test_fake_player_id";

  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const views = $$(".view");

  const state = {
    socket: null,
    fallbackTimer: null,
    gameTimer: null,
    seconds: GAME_SECONDS,
    sentMessages: 0,
    nickname: "",
    playerId: getPlayerId(),
    sessionStarted: false,
    judged: false,
    protocol: "",
    profile: loadProfile()
  };

  const protocols = [
    "不要直接询问“你是不是 AI”。",
    "每条消息尽量控制在 30 字以内。",
    "至少提出一个与日常生活有关的问题。",
    "不要使用数学题或代码测试对方。",
    "尝试从一个具体细节判断身份。",
    "本局尽量不用表情符号。"
  ];

  function getPlayerId() {
    let id = localStorage.getItem(PLAYER_ID_KEY);
    if (id && /^[a-zA-Z0-9_-]{8,64}$/.test(id)) return id;
    id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(PLAYER_ID_KEY, id);
    return id;
  }

  function randomBetween(min, max) {
    const lo = Math.min(min, max);
    const hi = Math.max(min, max);
    return Math.floor(lo + Math.random() * (hi - lo + 1));
  }

  function loadProfile() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      return saved && typeof saved === "object"
        ? { points: 0, games: 0, wins: 0, history: [], nickname: "", ...saved }
        : { points: 0, games: 0, wins: 0, history: [], nickname: "" };
    } catch {
      return { points: 0, games: 0, wins: 0, history: [], nickname: "" };
    }
  }

  function saveProfile() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state.profile)); }

  function showView(id) {
    views.forEach((view) => view.classList.toggle("active", view.id === id));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function showToast(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => toast.classList.remove("show"), 2200);
  }

  function openDialog(dialog) { if (!dialog.open) dialog.showModal(); }
  function closeDialog(dialog) { if (dialog.open) dialog.close(); }
  function safeJsonParse(value) { try { return JSON.parse(value); } catch { return null; } }

  async function checkBackend() {
    const status = $("#backendStatus");
    if (!API_BASE || API_BASE.includes("YOUR-WORKER")) {
      status.textContent = "NOT SET";
      status.style.color = "var(--red)";
      $("#startButton").disabled = true;
      $("#startButton").textContent = "[ 请先配置后端 ]";
      return;
    }
    try {
      const response = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("health check failed");
      const data = await response.json();
      status.textContent = data.aiConfigured ? "STABLE" : "HUMAN ONLY";
      status.style.color = data.aiConfigured ? "var(--green)" : "var(--amber)";
      $("#startButton").disabled = false;
      updateOnlineCount();
    } catch {
      status.textContent = "OFFLINE";
      status.style.color = "var(--red)";
      $("#startButton").disabled = false;
    }
  }

  async function updateOnlineCount() {
    if (!API_BASE || API_BASE.includes("YOUR-WORKER")) return;
    try {
      const response = await fetch(`${API_BASE}/stats`, { signal: AbortSignal.timeout(4000) });
      const data = await response.json();
      $("#onlineCount").textContent = Number.isFinite(data.online) ? data.online : "--";
    } catch { $("#onlineCount").textContent = "--"; }
  }

  function websocketUrl() { return API_BASE.replace(/^https:/, "wss:").replace(/^http:/, "ws:"); }

  function beginMatch() {
    const nickname = $("#nickname").value.trim();
    if (!nickname) return showToast("先输入昵称");
    if (nickname.length > 12) return showToast("昵称不能超过 12 个字");
    if (!API_BASE || API_BASE.includes("YOUR-WORKER")) return showToast("请先在 config.js 填写 Worker 地址");

    state.nickname = nickname;
    state.profile.nickname = nickname;
    saveProfile();
    resetSession();
    showView("matchView");
    $("#matchStatus").textContent = "正在寻找匿名对手";
    $("#matchDetail").textContent = "保持页面开启，系统正在检查真人频道。";

    let socket;
    try {
      socket = new WebSocket(`${websocketUrl()}/ws?nickname=${encodeURIComponent(nickname)}&playerId=${encodeURIComponent(state.playerId)}`);
    } catch {
      showToast("无法创建连接");
      showView("homeView");
      return;
    }
    state.socket = socket;

    socket.addEventListener("open", () => { $("#matchDetail").textContent = "已进入等待队列，正在寻找在线真人。"; });
    socket.addEventListener("message", (event) => {
      const data = safeJsonParse(event.data);
      if (data) handleServerMessage(data);
    });
    socket.addEventListener("close", () => {
      clearTimeout(state.fallbackTimer);
      if (state.judged) return;
      if (state.sessionStarted) {
        addSystemMessage("连接已断开，本局无法继续。");
        disableComposer(true);
        showToast("连接已断开");
      } else if ($("#matchView").classList.contains("active")) {
        showToast("匹配服务连接失败");
        showView("homeView");
      }
    });
    socket.addEventListener("error", () => { $("#matchDetail").textContent = "连接出现异常，请检查 Worker 地址。"; });
  }

  function handleServerMessage(data) {
    switch (data.type) {
      case "waiting": {
        $("#matchStatus").textContent = "真人频道搜索中";
        const randomWait = randomBetween(AI_FALLBACK_MIN_MS, AI_FALLBACK_MAX_MS);
        state.fallbackTimer = setTimeout(() => {
          sendSocket({ type: "fallback_ai" });
          $("#matchStatus").textContent = "正在接入匿名频道";
          $("#matchDetail").textContent = "频道仍在搜索，对手身份将在结算时公开。";
        }, randomWait);
        break;
      }
      case "matched": clearTimeout(state.fallbackTimer); startSession(); break;
      case "chat": setTyping(false); addMessage("opponent", data.text, data.at); break;
      case "typing": setTyping(Boolean(data.active)); break;
      case "system": addSystemMessage(data.text || "系统消息"); break;
      case "ai_unavailable":
        $("#matchStatus").textContent = "暂未找到真人";
        $("#matchDetail").textContent = "AI 接口尚未配置，请等待其他真人上线或稍后重试。";
        showToast("AI 接口未配置");
        break;
      case "peer_left":
        setTyping(false); addSystemMessage("对方已离开频道，本局中止。"); disableComposer(true);
        clearInterval(state.gameTimer); setTimeout(() => finishWithoutScore(), 900); break;
      case "result": showResult(data); break;
      case "error": showToast(data.message || "服务器拒绝了本次操作"); break;
      default: break;
    }
  }

  function sendSocket(payload) {
    if (state.socket?.readyState === WebSocket.OPEN) {
      state.socket.send(JSON.stringify(payload));
      return true;
    }
    showToast("连接尚未建立");
    return false;
  }

  function resetSession() {
    clearTimeout(state.fallbackTimer);
    clearInterval(state.gameTimer);
    if (state.socket && state.socket.readyState <= 1) state.socket.close(1000, "new session");
    state.socket = null;
    state.seconds = GAME_SECONDS;
    state.sentMessages = 0;
    state.sessionStarted = false;
    state.judged = false;
    state.protocol = protocols[Math.floor(Math.random() * protocols.length)];
    $("#messageList").replaceChildren();
    $("#timeLeft").textContent = GAME_SECONDS;
    $("#messageCount").textContent = "0";
    $("#protocolText").textContent = state.protocol;
    $("#messageInput").value = "";
    $("#messageLength").textContent = "0/180";
    setTyping(false);
    disableComposer(false);
  }

  function startSession() {
    state.sessionStarted = true;
    showView("gameView");
    addSystemMessage("匿名频道建立成功。对方身份未知，计时开始。");
    $("#messageInput").focus();
    state.gameTimer = setInterval(() => {
      state.seconds -= 1;
      $("#timeLeft").textContent = Math.max(0, state.seconds);
      if (state.seconds <= 0) {
        clearInterval(state.gameTimer);
        disableComposer(true);
        addSystemMessage("时间结束，请提交身份判断。");
        openDialog($("#judgeDialog"));
      }
    }, 1000);
  }

  function submitMessage(event) {
    event.preventDefault();
    if (!state.sessionStarted || state.judged) return;
    const input = $("#messageInput");
    const text = input.value.trim();
    if (!text) return;
    if (state.sentMessages >= MAX_MESSAGES) return showToast("你已经用完本局消息次数");
    if (!sendSocket({ type: "chat", text })) return;
    state.sentMessages += 1;
    $("#messageCount").textContent = String(state.sentMessages);
    addMessage("mine", text, new Date().toISOString());
    input.value = "";
    $("#messageLength").textContent = "0/180";
    if (state.sentMessages >= MAX_MESSAGES) {
      disableComposer(true);
      addSystemMessage("你已发送 6 条消息，可以继续观察或提交判断。");
    }
  }

  function addMessage(kind, text, timestamp) {
    const wrapper = document.createElement("article");
    wrapper.className = `message ${kind}`;
    const meta = document.createElement("div");
    meta.className = "message-meta";
    meta.textContent = kind === "mine" ? state.nickname : "匿名对象";
    if (timestamp) meta.textContent += `  ${formatTime(timestamp)}`;
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = String(text || "").slice(0, 500);
    wrapper.append(meta, bubble);
    $("#messageList").append(wrapper);
    wrapper.scrollIntoView({ block: "end", behavior: "smooth" });
  }

  function addSystemMessage(text) {
    const wrapper = document.createElement("article");
    wrapper.className = "message system";
    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = `// ${text}`;
    wrapper.append(bubble);
    $("#messageList").append(wrapper);
    wrapper.scrollIntoView({ block: "end", behavior: "smooth" });
  }

  function setTyping(active) { $("#typingIndicator").classList.toggle("hidden", !active); }
  function disableComposer(disabled) { $("#messageInput").disabled = disabled; $("#sendButton").disabled = disabled; }

  function submitGuess(guess) {
    if (state.judged) return;
    state.judged = true;
    clearInterval(state.gameTimer);
    disableComposer(true);
    closeDialog($("#judgeDialog"));
    if (!sendSocket({ type: "judge", guess })) {
      state.judged = false;
      disableComposer(false);
    }
  }

  function showResult(data) {
    const correct = Boolean(data.correct);
    const actualText = data.actual === "human" ? "真人" : "伪人";
    const score = Number.isFinite(data.score) ? data.score : (correct ? 100 : 0);
    $("#resultTitle").textContent = correct ? "判断正确" : "判断失误";
    $("#resultText").textContent = `对方的真实身份是：${actualText}`;
    $("#resultSymbol").textContent = correct ? "✓" : "×";
    $("#resultSymbol").className = `result-symbol ${correct ? "correct" : "wrong"}`;
    $("#personaText").textContent = data.actual === "ai" && data.persona
      ? `本局伪人人格：${data.persona}`
      : data.actual === "human" ? "你刚才面对的是另一名在线玩家。" : "";
    $("#roundScore").textContent = `+${score}`;

    state.profile.points += score;
    state.profile.games += 1;
    if (correct) state.profile.wins += 1;
    state.profile.history.unshift({ at: new Date().toISOString(), actual: data.actual, correct, persona: data.persona || "", score });
    state.profile.history = state.profile.history.slice(0, 20);
    saveProfile();
    openDialog($("#resultDialog"));
  }

  function finishWithoutScore() { resetSession(); showView("homeView"); }
  function formatTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function renderHistory() {
    const target = $("#historyContent");
    const items = state.profile.history || [];
    if (!items.length) { target.innerHTML = '<div class="empty-state">暂无本机对局记录</div>'; return; }
    const list = document.createElement("div");
    list.className = "record-list";
    items.forEach((record) => {
      const row = document.createElement("div"); row.className = "record-row";
      const main = document.createElement("span");
      main.textContent = `${record.correct ? "✓" : "×"} 对方：${record.actual === "human" ? "真人" : "伪人"}${record.persona ? ` · ${record.persona}` : ""}`;
      const meta = document.createElement("span");
      meta.textContent = `${new Date(record.at).toLocaleDateString("zh-CN")}  +${record.score}`;
      row.append(main, meta); list.append(row);
    });
    target.replaceChildren(list);
  }

  async function renderRanking() {
    const target = $("#rankingContent");
    const games = state.profile.games || 0;
    const wins = state.profile.wins || 0;
    const rate = games ? Math.round((wins / games) * 100) : 0;
    const points = state.profile.points || 0;
    target.innerHTML = `
      <div class="rank-grid leaderboard-summary">
        <div><b>${points}</b>本机积分</div>
        <div><b>${games}</b>本机对局</div>
        <div><b>${rate}%</b>本机正确率</div>
      </div>
      <div class="empty-state">正在读取全站排行榜…</div>`;
    try {
      const response = await fetch(`${API_BASE}/leaderboard`, { signal: AbortSignal.timeout(7000) });
      if (!response.ok) throw new Error("leaderboard failed");
      const data = await response.json();
      const rows = Array.isArray(data.items) ? data.items : [];
      const container = document.createElement("div");
      const head = document.createElement("div");
      head.className = "leaderboard-head";
      ["排名", "昵称", "积分", "胜场", "正确率"].forEach((text) => { const span=document.createElement("span"); span.textContent=text; head.append(span); });
      const list = document.createElement("div"); list.className = "leaderboard-list";
      if (!rows.length) {
        const empty=document.createElement("div"); empty.className="empty-state"; empty.textContent="排行榜暂时为空"; list.append(empty);
      } else {
        rows.forEach((row, index) => {
          const item = document.createElement("div");
          item.className = `leaderboard-row${row.playerId === state.playerId ? " me" : ""}`;
          const values = [String(index + 1), row.nickname || "匿名", `${Number(row.points || 0)} PTS`, String(Number(row.wins || 0)), `${Number(row.accuracy || 0)}%`];
          values.forEach((value, i) => { const span=document.createElement("span"); span.textContent=value; span.className=i===0?"leaderboard-position":i===1?"leaderboard-name":i===2?"leaderboard-points":"leaderboard-stat"; item.append(span); });
          list.append(item);
        });
      }
      const note=document.createElement("p"); note.className="rank-note"; note.textContent="排行榜只保存匿名设备标识、昵称和累计战绩，不保存聊天内容。";
      container.append(head,list,note);
      target.querySelector(".empty-state")?.remove();
      target.append(container);
    } catch {
      target.querySelector(".empty-state").textContent = "排行榜暂时无法连接";
    }
  }

  $("#nickname").value = state.profile.nickname || "";
  $("#nameCount").textContent = `${$("#nickname").value.length}/12`;
  $("#nickname").addEventListener("input", (event) => { $("#nameCount").textContent = `${event.target.value.length}/12`; });
  $("#nickname").addEventListener("keydown", (event) => { if (event.key === "Enter") beginMatch(); });
  $("#startButton").addEventListener("click", beginMatch);
  $("#cancelMatch").addEventListener("click", () => { resetSession(); showView("homeView"); });
  $("#chatForm").addEventListener("submit", submitMessage);
  $("#messageInput").addEventListener("input", (event) => { $("#messageLength").textContent = `${event.target.value.length}/180`; });
  $("#messageInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); $("#chatForm").requestSubmit(); }
  });
  $("#judgeButton").addEventListener("click", () => openDialog($("#judgeDialog")));
  $$('[data-guess]').forEach((button) => button.addEventListener("click", () => submitGuess(button.dataset.guess)));
  $("#playAgain").addEventListener("click", () => { closeDialog($("#resultDialog")); resetSession(); showView("homeView"); });
  $$('[data-close-dialog]').forEach((button) => button.addEventListener("click", () => closeDialog(button.closest("dialog"))));
  $$('[data-action="support"]').forEach((button) => button.addEventListener("click", () => openDialog($("#supportDialog"))));
  $('[data-action="history"]').addEventListener("click", () => { renderHistory(); openDialog($("#historyDialog")); });
  $('[data-action="ranking"]').addEventListener("click", () => { openDialog($("#rankingDialog")); renderRanking(); });
  $('[data-action="home"]').addEventListener("click", () => {
    if (state.sessionStarted && !state.judged && !confirm("离开将结束当前对局，确定吗？")) return;
    resetSession(); showView("homeView");
  });
  $$("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target === dialog && !dialog.classList.contains("result-dialog")) dialog.close();
  }));
  window.addEventListener("beforeunload", () => {
    if (state.socket?.readyState === WebSocket.OPEN) state.socket.send(JSON.stringify({ type: "leave" }));
  });

  checkBackend();
  setInterval(updateOnlineCount, 30000);
})();
