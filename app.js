/* ─────────────────────────────────────────────────────────────
   AI 비서실 — 웹 앱 (의존성 없음, 정적 호스팅)
   · 세션 토큰은 sessionStorage 에만 둔다 (localStorage 사용 안 함)
   · 401 이면 즉시 로그아웃 화면
   · 비밀값 없음: 여기 있는 값은 모두 공개 값(config.js)
   ───────────────────────────────────────────────────────────── */
(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const KEYS = {
    token: "aiOffice.session",
    email: "aiOffice.email",
    mode: "aiOffice.chatMode",
    turns: "aiOffice.meetingTurns",
  };
  const POLL_OFFICE_MS = 25000; // 비서실 지시: 25초
  const POLL_ROOM_MS = 28000; // 에이전트 채팅방: 28초
  const ROOM_SOURCES = "agent-room,pickle";
  const OFFICE_SOURCES = "web,pickle";
  const HEADER_RE = /^\s*\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제\s*:\s*/;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const state = {
    token: sessionStorage.getItem(KEYS.token) || "",
    email: sessionStorage.getItem(KEYS.email) || "",
    mode: sessionStorage.getItem(KEYS.mode) === "meeting" ? "meeting" : "single",
    turns: [4, 6, 8, 10, 20].includes(Number(sessionStorage.getItem(KEYS.turns)))
      ? Number(sessionStorage.getItem(KEYS.turns))
      : 4,
    tab: "office",
    officeItems: [],
    roomItems: [],
    officeTimer: null,
    roomTimer: null,
    tidy: false,
    firstRoomRender: true,
    googleReady: false,
  };

  /* ── 공통 ───────────────────────────────────────────────── */

  function relayBase() {
    return String(CFG.RELAY_URL || "").replace(/\/+$/, "");
  }

  function configProblem() {
    if (!relayBase() || relayBase().includes("REPLACE_WITH")) {
      return "config.js 의 RELAY_URL 을 Render 주소로 바꿔 주세요.";
    }
    if (!CFG.GOOGLE_CLIENT_ID || String(CFG.GOOGLE_CLIENT_ID).includes("REPLACE_WITH")) {
      return "config.js 의 GOOGLE_CLIENT_ID 를 실제 클라이언트 ID 로 바꿔 주세요.";
    }
    return "";
  }

  let toastTimer = null;
  function toast(message) {
    const node = $("#toast");
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      node.hidden = true;
    }, 3600);
  }

  function detailOf(payload, fallback) {
    if (!payload) return fallback;
    const detail = payload.detail;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail) && detail.length) {
      return detail
        .map((entry) => entry.msg || entry.message || "")
        .filter(Boolean)
        .join(" / ") || fallback;
    }
    return fallback;
  }

  async function api(path, { method = "GET", body = null, auth = true } = {}) {
    const headers = { Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;

    let response;
    try {
      response = await fetch(`${relayBase()}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
    } catch (error) {
      throw new Error("서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
    }

    if (response.status === 401 && auth) {
      logout("세션이 끝났어요. 다시 로그인해 주세요.");
      throw new Error("unauthorized");
    }

    let payload = null;
    try {
      payload = await response.json();
    } catch (error) {
      payload = null;
    }

    if (!response.ok) {
      if (response.status === 429) {
        const retry = response.headers.get("Retry-After") || "잠시";
        throw new Error(`요청이 너무 많아요. ${retry}초 뒤에 다시 시도해 주세요.`);
      }
      throw new Error(detailOf(payload, `요청에 실패했어요 (${response.status}).`));
    }
    return payload;
  }

  function timeLabel(iso) {
    if (!iso) return "";
    const when = new Date(iso);
    if (Number.isNaN(when.getTime())) return "";
    const now = new Date();
    const sameDay = when.toDateString() === now.toDateString();
    const time = when.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    return sameDay ? time : `${when.getMonth() + 1}/${when.getDate()} ${time}`;
  }

  function stripTurnHeader(text) {
    const raw = String(text || "");
    const withoutHeader = raw.replace(HEADER_RE, "");
    const beforeQuote = withoutHeader.split(/\n\s*직전 답변/)[0];
    const cleaned = beforeQuote.trim();
    return cleaned || raw.trim();
  }

  function speakerOf(source) {
    return source === "pickle" ? "pickle" : "muse";
  }

  // 보낸 사람(author): 서버가 항목마다 저장한다. 없거나 모르는 값이면 나(ymm).
  function senderOf(item) {
    const author = String(item.author || "").toLowerCase();
    if (author === "pickle" || author === "muse") return author;
    if (author === "relay") return "relay";
    return "user";
  }

  const NAMES = {
    pickle: "피클 · 시트러스",
    muse: "메타 뮤즈 · 카리나",
    user: "나 · ymm",
    relay: "중계",
  };
  const AVATARS = { pickle: "피클", muse: "뮤즈", user: "나", relay: "중계" };

  /* ── 로그인 ─────────────────────────────────────────────── */

  function showLoginError(message) {
    const node = $("#login-error");
    node.textContent = message;
    node.hidden = !message;
  }

  function showLogin() {
    $("#app-view").hidden = true;
    $("#login-view").hidden = false;
  }

  function showApp() {
    $("#login-view").hidden = true;
    $("#app-view").hidden = false;
    $("#user-email").textContent = state.email || "";
    applyMode();
    startPolling();
    refreshActive(true);
  }

  function logout(message) {
    stopPolling();
    state.token = "";
    state.email = "";
    state.officeItems = [];
    state.roomItems = [];
    state.firstRoomRender = true;
    sessionStorage.removeItem(KEYS.token);
    sessionStorage.removeItem(KEYS.email);
    showLogin();
    if (message) showLoginError(message);
    setupGoogle();
  }

  async function signIn(idToken) {
    showLoginError("");
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: idToken },
        auth: false,
      });
      state.token = data.session_token;
      state.email = data.email;
      sessionStorage.setItem(KEYS.token, data.session_token);
      sessionStorage.setItem(KEYS.email, data.email);
      showApp();
    } catch (error) {
      showLoginError(error.message);
    }
  }

  function loadGoogleScript() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error("구글 로그인 스크립트를 불러오지 못했어요."));
      document.head.appendChild(script);
    });
  }

  async function setupGoogle() {
    const problem = configProblem();
    if (problem) {
      showLoginError(problem);
      return;
    }
    if (state.googleReady) return;
    try {
      await loadGoogleScript();
      window.google.accounts.id.initialize({
        client_id: CFG.GOOGLE_CLIENT_ID,
        callback: (response) => {
          if (response && response.credential) signIn(response.credential);
        },
        ux_mode: "popup",
      });
      window.google.accounts.id.renderButton($("#google-button"), {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "signin_with",
        locale: "ko",
      });
      state.googleReady = true;
    } catch (error) {
      showLoginError(error.message);
    }
  }

  /* ── 탭 ─────────────────────────────────────────────────── */

  function setTab(tab) {
    state.tab = tab;
    $$(".tab").forEach((node) => node.classList.toggle("is-active", node.dataset.tab === tab));
    $$(".panel").forEach((node) => node.classList.toggle("is-active", node.id === `tab-${tab}`));
    refreshActive(true);
  }

  function refreshActive() {
    if (!state.token) return;
    if (state.tab === "office") pollOffice().catch(() => {});
    else pollRoom().catch(() => {});
  }

  function startPolling() {
    stopPolling();
    state.officeTimer = setInterval(() => {
      if (state.tab === "office") pollOffice().catch(() => {});
    }, POLL_OFFICE_MS);
    state.roomTimer = setInterval(() => {
      if (state.tab === "room") pollRoom().catch(() => {});
    }, POLL_ROOM_MS);
  }

  function stopPolling() {
    clearInterval(state.officeTimer);
    clearInterval(state.roomTimer);
    state.officeTimer = null;
    state.roomTimer = null;
  }

  /* ── ack ────────────────────────────────────────────────── */

  async function ackItems(items) {
    const fresh = items.filter((item) => !item.acked);
    if (!fresh.length) return;
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh.map((i) => i.id) } });
      fresh.forEach((item) => {
        item.acked = true;
      });
    } catch (error) {
      // ack 실패는 화면 표시를 막지 않는다 (다음 폴링에서 다시 시도)
    }
  }

  /* ── 탭 1: 비서실 지시 ──────────────────────────────────── */

  async function pollOffice() {
    const data = await api(`/api/agent-chat/feed?source=${OFFICE_SOURCES}&limit=40`);
    // 지시 탭은 1회 질문만 보여 준다 (회의 중계 턴은 채팅방에서)
    state.officeItems = (data.items || []).filter((item) => !item.meeting_id);
    renderOffice();
    ackItems(state.officeItems.slice(-8));
  }

  function renderOffice() {
    const log = $("#office-log");
    log.replaceChildren();
    if (!state.officeItems.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent = "아직 지시가 없어요. 대상을 고르고 한 줄 적어 보내면, 답이 오면 여기에 쌓여요.";
      log.appendChild(empty);
      return;
    }
    [...state.officeItems].reverse().forEach((item) => log.appendChild(officeCard(item)));
  }

  function officeCard(item) {
    const card = document.createElement("article");
    card.className = "note";

    const head = document.createElement("div");
    head.className = "note-head";

    const from = senderOf(item);
    if (from !== "user") {
      const fromChip = document.createElement("span");
      fromChip.className = `chip from-${from}`;
      fromChip.textContent = `보낸 사람 · ${NAMES[from]}`;
      head.appendChild(fromChip);
    }

    const chip = document.createElement("span");
    const target = speakerOf(item.source);
    chip.className = `chip target-${target}`;
    chip.textContent = NAMES[target];
    head.appendChild(chip);

    const when = document.createElement("span");
    when.textContent = timeLabel(item.created_at);
    head.appendChild(when);
    card.appendChild(head);

    const body = document.createElement("div");
    body.className = "note-body";
    body.textContent = stripTurnHeader(item.message);
    card.appendChild(body);

    if (item.status === "done" && item.reply) {
      const reply = document.createElement("div");
      reply.className = "note-reply";
      reply.textContent = item.reply;
      card.appendChild(reply);
    } else {
      const waiting = document.createElement("p");
      waiting.className = "note-waiting";
      waiting.textContent =
        target === "pickle" ? "답변을 기다리는 중이에요 · 5분 안에 확인해요." : "답변을 기다리는 중이에요 · 보통 1분 안에 와요.";
      card.appendChild(waiting);
    }
    return card;
  }

  async function sendOffice() {
    const box = $("#office-message");
    const text = box.value.trim();
    if (!text) {
      toast("보낼 지시를 먼저 적어 주세요.");
      return;
    }
    const target = $("#office-target").value === "pickle" ? "pickle" : "muse";
    const button = $("#office-send");
    button.disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: {
          message: text,
          source: target === "pickle" ? "pickle" : "web",
          author: "user",
          meeting_turns: 1,
        },
      });
      box.value = "";
      toast(
        target === "pickle" ? "피클 · 시트러스에게 전달했어요." : "메타 뮤즈 · 카리나에게 전달했어요."
      );
      await pollOffice();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  }

  /* ── 탭 2: 에이전트 채팅방 ──────────────────────────────── */

  async function pollRoom() {
    const feed = $("#room-feed");
    const nearBottom =
      feed.scrollHeight - feed.scrollTop - feed.clientHeight < 140 || state.firstRoomRender;
    const data = await api(`/api/agent-chat/feed?source=${ROOM_SOURCES}&limit=60`);
    state.roomItems = data.items || [];
    renderRoom({ stickToBottom: nearBottom });
    ackItems(state.roomItems.slice(-10));
  }

  function renderRoom({ stickToBottom = false } = {}) {
    const feed = $("#room-feed");
    feed.replaceChildren();
    feed.classList.toggle("is-tidy", state.tidy);
    $("#room-undo").hidden = !state.tidy;
    $("#room-tidy").hidden = state.tidy;

    if (!state.roomItems.length) {
      const empty = document.createElement("p");
      empty.className = "empty";
      empty.textContent =
        "여기서는 두 AI가 같은 방에서 말해요. 주제를 보내면 뮤즈가 먼저 받고, 피클이 이어받아요.";
      feed.appendChild(empty);
      updateRoomStatus();
      state.firstRoomRender = false;
      return;
    }

    state.roomItems.forEach((item) => {
      const isRelayTurn = Number(item.turn_index) >= 2 || senderOf(item) === "relay";
      if (isRelayTurn) {
        feed.appendChild(relayBadge(item));
      } else {
        feed.appendChild(turnBubble(item));
      }
      if (item.status === "done" && item.reply) {
        feed.appendChild(answerBubble(item));
      } else if (item.status === "pending") {
        feed.appendChild(waitingBubble(item));
      }
    });

    updateRoomStatus();
    if (stickToBottom) feed.scrollTop = feed.scrollHeight;
    state.firstRoomRender = false;
  }

  function metaRow(item, kind) {
    const meta = document.createElement("div");
    meta.className = "meta";
    const name = document.createElement("span");
    name.className = `name name-${kind}`;
    name.textContent = NAMES[kind] || NAMES.user;
    meta.appendChild(name);
    if (Number(item.max_turns) > 1) {
      const badge = document.createElement("span");
      badge.className = "turn-badge";
      badge.textContent = `${item.turn_index}/${item.max_turns}`;
      meta.appendChild(badge);
    }
    return meta;
  }

  function messageShell(kind) {
    const wrap = document.createElement("div");
    wrap.className = `msg ${kind}`;
    const avatar = document.createElement("div");
    avatar.className = `avatar ${kind}`;
    avatar.textContent = AVATARS[kind] || "";
    const body = document.createElement("div");
    body.className = "msg-body";
    wrap.append(avatar, body);
    return { wrap, body };
  }

  function turnBubble(item) {
    // 1턴·일반 메시지 = 보낸 사람(author)의 말풍선. 머리말은 떼고 본문만.
    // author "pickle" → 왼쪽 민트, "muse" → 왼쪽 연보라, 그 외(없음 포함) → 오른쪽 노랑.
    const kind = senderOf(item);
    const { wrap, body } = messageShell(kind);
    body.appendChild(metaRow(item, kind));
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = stripTurnHeader(item.message);
    body.appendChild(bubble);
    return wrap;
  }

  function relayBadge(item) {
    // 2턴 이후 중계문(시스템이 중계하는 턴)은 말풍선 대신 가운데 한 줄 배지로 접는다.
    const badge = document.createElement("div");
    badge.className = "relay-badge";
    const target = NAMES[speakerOf(item.source)];
    const label = Number(item.max_turns) > 1 ? `회의 ${item.turn_index}/${item.max_turns}` : "중계";
    badge.textContent = `🤝 ${label} · ${target}에게 전달`;
    return badge;
  }

  function answerBubble(item) {
    // 답변 = 답한 쪽(source)의 말풍선. pickle → 민트, 그 외(web·agent-room) → 연보라.
    const kind = speakerOf(item.source);
    const { wrap, body } = messageShell(kind);
    body.appendChild(metaRow(item, kind));
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = String(item.reply || "");
    body.appendChild(bubble);
    return wrap;
  }

  function waitingBubble(item) {
    const kind = speakerOf(item.source);
    const { wrap, body } = messageShell(kind);
    body.appendChild(metaRow(item, kind));
    const bubble = document.createElement("div");
    bubble.className = "bubble waiting";
    bubble.textContent =
      kind === "pickle" ? "…확인하고 답할게요 (최대 5분)" : "…듣고 있어요 (보통 1분)";
    body.appendChild(bubble);
    return wrap;
  }

  function updateRoomStatus() {
    const node = $("#room-status");
    const items = state.roomItems;
    if (!items.length) {
      node.textContent = "아직 대화가 없어요";
      return;
    }
    const pending = [...items].reverse().find((item) => item.status === "pending");
    if (pending) {
      node.textContent = `다음 답변을 기다려요 · ${NAMES[speakerOf(pending.source)]}`;
      return;
    }
    const last = items[items.length - 1];
    if (last.meeting_id && Number(last.turns_left) === 0) {
      node.textContent = `회의 ${last.turn_index}/${last.max_turns} 종료 · 마지막 답변까지 받았어요`;
    } else {
      node.textContent = "답변 도착";
    }
  }

  function hasRunningMeeting() {
    return state.roomItems.some((item) => item.meeting_id && item.status === "pending");
  }

  async function sendRoom() {
    const box = $("#room-message");
    const text = box.value.trim();
    if (!text) {
      toast("보낼 내용을 먼저 적어 주세요.");
      return;
    }
    if (state.mode === "meeting" && hasRunningMeeting()) {
      toast("아직 진행 중인 회의가 있어요. 마지막 답변이 오면 새 회의를 시작할 수 있어요.");
      return;
    }
    const button = $("#room-send");
    button.disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: {
          message: text,
          source: "agent-room",
          author: "user",
          meeting_turns: state.mode === "meeting" ? state.turns : 1,
        },
      });
      box.value = "";
      state.firstRoomRender = true;
      await pollRoom();
      toast(
        state.mode === "meeting"
          ? `${state.turns}턴 회의를 시작했어요. 뮤즈가 먼저 받아요.`
          : "보냈어요. 답변을 기다려요."
      );
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  }

  function applyMode() {
    const meeting = state.mode === "meeting";
    $("#mode-single").classList.toggle("is-active", !meeting);
    $("#mode-meeting").classList.toggle("is-active", meeting);
    $("#turn-pills").hidden = !meeting;
    $$(".pill").forEach((pill) => {
      pill.classList.toggle("is-active", Number(pill.dataset.turns) === state.turns);
    });

    const guide = $("#composer-guide");
    const box = $("#room-message");
    const button = $("#room-send");
    if (meeting) {
      guide.textContent = `${state.turns}턴 회의 · 주제를 보내면 뮤즈 → 피클 순서로 ${state.turns}턴 이어서 대화해요. 마지막 답변이 화면에 뜨면 끝나요.`;
      box.placeholder = `${state.turns}턴 회의 주제를 입력하세요 (예: 12월 학급 운영 자동화)`;
      button.textContent = "회의 시작";
    } else {
      guide.textContent = "한 번 묻고 한 번 답해요 · 보통 1분 안에 답이 와요.";
      box.placeholder = "메타 뮤즈에게 한 번 물어보기";
      button.textContent = "보내기";
    }
  }

  function setMode(mode) {
    state.mode = mode === "meeting" ? "meeting" : "single";
    sessionStorage.setItem(KEYS.mode, state.mode);
    applyMode();
  }

  function setTurns(turns) {
    state.turns = [4, 6, 8, 10, 20].includes(Number(turns)) ? Number(turns) : 4;
    sessionStorage.setItem(KEYS.turns, String(state.turns));
    applyMode();
    if (state.mode === "meeting") {
      toast(`${state.turns}턴 회의로 설정했어요.`);
    }
  }

  /* ── 이벤트 연결 ────────────────────────────────────────── */

  function bind() {
    $$(".tab").forEach((tab) => tab.addEventListener("click", () => setTab(tab.dataset.tab)));
    $("#logout").addEventListener("click", () => logout(""));
    $("#office-send").addEventListener("click", sendOffice);
    $("#room-send").addEventListener("click", sendRoom);
    $("#mode-single").addEventListener("click", () => setMode("single"));
    $("#mode-meeting").addEventListener("click", () => setMode("meeting"));
    $$(".pill").forEach((pill) =>
      pill.addEventListener("click", () => setTurns(pill.dataset.turns))
    );
    $("#room-tidy").addEventListener("click", () => {
      state.tidy = true;
      renderRoom({ stickToBottom: false });
    });
    $("#room-undo").addEventListener("click", () => {
      state.tidy = false;
      renderRoom({ stickToBottom: false });
    });
    $("#dev-login").addEventListener("click", () => {
      const token = $("#dev-token").value.trim();
      if (!token) {
        showLoginError("ID 토큰을 붙여넣어 주세요.");
        return;
      }
      signIn(token);
    });
    ["#office-message", "#room-message"].forEach((selector) => {
      $(selector).addEventListener("keydown", (event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          (selector === "#room-message" ? sendRoom : sendOffice)();
        }
      });
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.token) refreshActive(true);
    });
  }

  function boot() {
    bind();
    if (state.token) {
      showApp();
    } else {
      showLogin();
      setupGoogle();
    }
    const problem = configProblem();
    if (problem) showLoginError(problem);
  }

  boot();
})();
