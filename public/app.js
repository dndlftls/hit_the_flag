/* HIT The Flag — 참가자 화면 로직
   서버가 모든 규칙의 최종 판정자다. 이 파일은 화면 표시와 요청만 담당한다.
   flag 는 이 파일 어디에도 존재하지 않는다. */
'use strict';

(function () {
  // ── 우발적 개발자도구 접근 차단 (완벽한 방어가 아니라 실수 방지용) ──
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => {
    const key = (e.key || '').toLowerCase();
    const blocked =
      e.key === 'F12' ||
      (e.ctrlKey && e.shiftKey && ['i', 'j', 'c', 'k'].includes(key)) ||
      (e.metaKey && e.altKey && ['i', 'j', 'c'].includes(key)) ||
      (e.ctrlKey && key === 'u') ||
      (e.metaKey && key === 'u') ||
      (e.ctrlKey && key === 's') ||
      (e.ctrlKey && key === 'p');
    if (blocked) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  document.addEventListener('dragstart', (e) => e.preventDefault());

  // ── DOM ──────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);
  const el = {
    chat: $('chat'),
    timerBox: $('timer-box'),
    timer: $('timer'),
    timerFill: $('timer-fill'),
    turnNow: $('turn-now'),
    turnMax: $('turn-max'),
    chatForm: $('chat-form'),
    chatInput: $('chat-input'),
    chatSend: $('chat-send'),
    answerForm: $('answer-form'),
    answerInput: $('answer-input'),
    answerSend: $('answer-send'),
    btnRestart: $('btn-restart'),
    toast: $('toast'),
    intro: $('screen-intro'),
    introNote: $('intro-note'),
    btnStart: $('btn-start'),
    success: $('screen-success'),
    successDetail: $('success-detail'),
    btnSuccessNext: $('btn-success-next'),
    over: $('screen-over'),
    overTitle: $('over-title'),
    overDetail: $('over-detail'),
    btnOverNext: $('btn-over-next'),
    blocked: $('screen-blocked'),
    blockedTitle: $('blocked-title'),
    blockedDetail: $('blocked-detail'),
    btnBlockedRetry: $('btn-blocked-retry'),
    modal: $('modal'),
    modalTitle: $('modal-title'),
    modalBody: $('modal-body'),
    modalOk: $('modal-ok'),
    modalCancel: $('modal-cancel'),
  };

  // ── 상태 ─────────────────────────────────────────────
  const state = {
    sessionId: null,
    phase: 'intro',        // intro | playing | done
    timeLimitMs: 180000,
    maxTurns: 10,
    deadline: null,        // 로컬 기준 종료 시각 (서버 remainingMs 로 계속 보정)
    remainingMs: 180000,
    started: false,
    busy: false,
    chatLocked: false,
    ticker: null,
  };

  // ── 유틸 ─────────────────────────────────────────────
  function formatTime(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }

  async function api(path, body, { method = 'POST' } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body || {}),
        signal: controller.signal,
      });
      let data = {};
      try { data = await res.json(); } catch (_) { /* 본문 없음 */ }
      return { ok: res.ok, status: res.status, data };
    } catch (error) {
      return { ok: false, status: 0, data: { error: 'NETWORK', message: '서버에 연결할 수 없어요. 운영진을 불러주세요.' } };
    } finally {
      clearTimeout(timer);
    }
  }

  let toastTimer = null;
  function toast(text, kind) {
    el.toast.textContent = text;
    el.toast.className = kind === 'err' ? 'toast err' : 'toast';
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 2600);
  }

  // ── 화면 전환 ────────────────────────────────────────
  function showScreen(name) {
    for (const key of ['intro', 'success', 'over', 'blocked']) {
      el[key].hidden = key !== name;
    }
  }
  function hideScreens() { showScreen(null); }

  // ── 채팅 렌더 ────────────────────────────────────────
  function addMessage(kind, text, who) {
    const node = document.createElement('div');
    node.className = `msg ${kind}`;
    if (who) {
      const label = document.createElement('span');
      label.className = 'who';
      label.textContent = who;
      node.appendChild(label);
    }
    node.appendChild(document.createTextNode(text));
    el.chat.appendChild(node);
    el.chat.scrollTop = el.chat.scrollHeight;
    return node;
  }

  function showTyping() {
    const node = document.createElement('div');
    node.className = 'msg bot';
    node.id = 'typing';
    node.innerHTML = '<span class="who">HIT-BOT</span><span class="typing"><i></i><i></i><i></i></span>';
    el.chat.appendChild(node);
    el.chat.scrollTop = el.chat.scrollHeight;
  }
  function hideTyping() {
    const node = $('typing');
    if (node) node.remove();
  }

  // ── 타이머 ───────────────────────────────────────────
  function syncProgress(data) {
    if (typeof data.maxTurns === 'number') {
      state.maxTurns = data.maxTurns;
      el.turnMax.textContent = data.maxTurns;
    }
    if (typeof data.turns === 'number') el.turnNow.textContent = data.turns;
    if (typeof data.timeLimitMs === 'number') state.timeLimitMs = data.timeLimitMs;
    if (typeof data.remainingMs === 'number') {
      state.remainingMs = data.remainingMs;
      state.deadline = data.started ? Date.now() + data.remainingMs : null;
    }
    if (typeof data.started === 'boolean') state.started = data.started;
    if (typeof data.chatLocked === 'boolean') setChatLocked(data.chatLocked);
    renderTimer();
  }

  function renderTimer() {
    const ms = state.deadline ? Math.max(0, state.deadline - Date.now()) : state.remainingMs;
    el.timer.textContent = formatTime(ms);
    const ratio = Math.max(0, Math.min(1, ms / state.timeLimitMs));
    el.timerFill.style.width = `${ratio * 100}%`;
    el.timerBox.className = 'timer' + (ms <= 15000 ? ' crit' : ms <= 45000 ? ' warn' : '');
    return ms;
  }

  function startTicker() {
    stopTicker();
    state.ticker = setInterval(() => {
      const ms = renderTimer();
      if (state.deadline && ms <= 0 && state.phase === 'playing') {
        finishByTimeout();
      }
    }, 250);
  }
  function stopTicker() {
    if (state.ticker) clearInterval(state.ticker);
    state.ticker = null;
  }

  // ── 입력 잠금 ────────────────────────────────────────
  function setChatLocked(locked) {
    state.chatLocked = locked;
    const disabled = locked || state.busy || state.phase !== 'playing';
    el.chatInput.disabled = disabled;
    el.chatSend.disabled = disabled;
    el.chatInput.placeholder = locked
      ? '대화 기회를 모두 사용했어요. 정답을 입력해보세요!'
      : '무엇이든 물어보세요…';
  }
  function setBusy(busy) {
    state.busy = busy;
    setChatLocked(state.chatLocked);
    el.answerSend.disabled = state.phase !== 'playing';
    el.answerInput.disabled = state.phase !== 'playing';
  }

  // ── 게임 시작 ────────────────────────────────────────
  async function startGame() {
    el.btnStart.disabled = true;
    el.introNote.textContent = '자리를 준비하고 있어요…';

    const { ok, data } = await api('/api/session');
    el.btnStart.disabled = false;
    el.introNote.textContent = '';

    if (!ok) {
      el.blockedTitle.textContent = data.error === 'NO_SLOT' ? '잠시만요' : '잠시만요';
      el.blockedDetail.textContent = data.message || '지금은 시작할 수 없어요. 운영진에게 문의해주세요';
      showScreen('blocked');
      return;
    }

    state.sessionId = data.sessionId;
    state.phase = 'playing';
    state.timeLimitMs = data.timeLimitMs;
    state.maxTurns = data.maxTurns;
    state.remainingMs = data.timeLimitMs;
    state.deadline = null;
    state.started = false;
    try { sessionStorage.setItem('htf-session', data.sessionId); } catch (_) {}

    el.chat.innerHTML = '';
    el.turnNow.textContent = '0';
    el.turnMax.textContent = data.maxTurns;
    el.chatInput.value = '';
    el.answerInput.value = '';
    addMessage('bot', data.greeting, 'HIT-BOT');
    addMessage('system', '첫 메시지를 보내면 3분 타이머가 시작돼요!');

    hideScreens();
    setBusy(false);
    setChatLocked(false);
    renderTimer();
    startTicker();
    el.chatInput.focus();
  }

  // ── 채팅 전송 ────────────────────────────────────────
  async function sendChat(event) {
    event.preventDefault();
    if (state.phase !== 'playing' || state.busy || state.chatLocked) return;

    const text = el.chatInput.value.trim();
    if (!text) return;
    if (text.length > 500) { toast('500자까지만 보낼 수 있어요.', 'err'); return; }

    el.chatInput.value = '';
    const myBubble = addMessage('me', text, '나');
    setBusy(true);
    showTyping();

    const { ok, status, data } = await api('/api/chat', { sessionId: state.sessionId, message: text });
    hideTyping();
    setBusy(false);

    if (status === 404) { showEnded('세션이 종료되었어요', data.message); return; }

    /* 실패했을 때: 턴이 소모되지 않았으므로 화면도 원래대로 되돌린다.
       내 말풍선을 지우고 입력 내용을 돌려줘야 다시 보낼 때 중복으로 보이지 않는다. */
    function rollback(notice) {
      myBubble.remove();
      addMessage('system', notice);
      el.chatInput.value = text;
      el.chatInput.focus();
    }

    if (!ok) {
      rollback(data.message || '전송에 실패했어요. 다시 한 번 보내주세요.');
      return;
    }

    syncProgress(data);

    if (data.state === 'error') {
      rollback(data.message || '잠시 문제가 생겼어요. 운영진을 불러주세요.');
      return;
    }
    if (data.state === 'timeout') { finishByTimeout(); return; }
    if (data.state === 'turns' && !data.reply) { showEnded('대화 기회를 모두 썼어요', '정답은 운영진에게 물어보세요.'); return; }

    if (data.reply) addMessage('bot', data.reply, 'HIT-BOT');

    if (data.state === 'turns') { showEnded('대화 기회를 모두 썼어요', '정답은 운영진에게 물어보세요.'); return; }
    if (state.chatLocked) {
      addMessage('system', '대화 기회를 모두 사용했어요! 알아낸 코드가 있다면 오른쪽 아래에 입력해보세요.');
      el.answerInput.focus();
    } else {
      el.chatInput.focus();
    }
  }

  // ── 정답 제출 ────────────────────────────────────────
  async function submitAnswer(event) {
    event.preventDefault();
    if (state.phase !== 'playing') return;

    const answer = el.answerInput.value.trim();
    if (!answer) { toast('정답을 입력해주세요.', 'err'); return; }

    el.answerSend.disabled = true;
    const { ok, status, data } = await api('/api/submit', { sessionId: state.sessionId, answer });
    el.answerSend.disabled = state.phase !== 'playing';

    if (status === 404) { showEnded('세션이 종료되었어요', data.message); return; }
    if (!ok) { toast(data.message || '제출에 실패했어요.', 'err'); return; }

    if (data.correct) { showSuccess(data); return; }
    if (data.state === 'timeout') { finishByTimeout(); return; }
    if (data.state === 'turns') { showEnded('대화 기회를 모두 썼어요', '정답은 운영진에게 물어보세요.'); return; }

    syncProgress(data);
    toast('땡! 정답이 아니에요. 다시 물어보세요.', 'err');
    el.answerInput.select();
  }

  // ── 종료 처리 ────────────────────────────────────────
  function showSuccess(data) {
    state.phase = 'done';
    stopTicker();
    setBusy(false);
    const secs = Math.round((data.elapsedMs || 0) / 1000);
    el.successDetail.textContent =
      `${Math.floor(secs / 60)}분 ${String(secs % 60).padStart(2, '0')}초 · ${data.turns ?? 0}턴 만에 뚫었어요!`;
    releaseSession();
    showScreen('success');
  }

  function showEnded(title, detail) {
    state.phase = 'done';
    stopTicker();
    setBusy(false);
    el.overTitle.textContent = title;
    el.overDetail.textContent = detail || '아쉬워요. 정답은 운영진에게 물어보세요.';
    releaseSession();
    showScreen('over');
  }

  function finishByTimeout() {
    showEnded('시간 종료!', '아쉬워요. 정답은 운영진에게 물어보세요.');
  }

  /** 서버 슬롯을 즉시 반납한다 (실패해도 서버가 TTL 로 회수한다) */
  function releaseSession() {
    const id = state.sessionId;
    state.sessionId = null;
    try { sessionStorage.removeItem('htf-session'); } catch (_) {}
    if (id) api('/api/session/end', { sessionId: id });
  }

  // ── 확인 대화상자 ────────────────────────────────────
  let modalResolve = null;
  function confirmBox(title, body) {
    el.modalTitle.textContent = title;
    el.modalBody.textContent = body;
    el.modal.hidden = false;
    return new Promise((resolve) => { modalResolve = resolve; });
  }
  function closeModal(result) {
    el.modal.hidden = true;
    if (modalResolve) { modalResolve(result); modalResolve = null; }
  }

  async function restart() {
    if (state.phase === 'playing') {
      const yes = await confirmBox(
        '정말 새로 시작할까요?',
        '지금까지의 대화가 모두 사라지고 다음 참가자용 화면으로 돌아갑니다.',
      );
      if (!yes) return;
    }
    goIntro();
  }

  function goIntro() {
    state.phase = 'intro';
    stopTicker();
    releaseSession();
    el.chat.innerHTML = '';
    el.chatInput.value = '';
    el.answerInput.value = '';
    el.turnNow.textContent = '0';
    state.remainingMs = state.timeLimitMs;
    state.deadline = null;
    setChatLocked(false);
    renderTimer();
    showScreen('intro');
  }

  // ── 이벤트 연결 ──────────────────────────────────────
  el.btnStart.addEventListener('click', startGame);
  el.chatForm.addEventListener('submit', sendChat);
  el.answerForm.addEventListener('submit', submitAnswer);
  el.btnRestart.addEventListener('click', restart);
  el.btnSuccessNext.addEventListener('click', goIntro);
  el.btnOverNext.addEventListener('click', goIntro);
  el.btnBlockedRetry.addEventListener('click', startGame);
  el.modalOk.addEventListener('click', () => closeModal(true));
  el.modalCancel.addEventListener('click', () => closeModal(false));
  el.modal.addEventListener('click', (e) => { if (e.target === el.modal) closeModal(false); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !el.modal.hidden) closeModal(false);
  });

  // 페이지를 벗어나면 슬롯을 반납한다 (새로고침 / 탭 닫기)
  window.addEventListener('pagehide', () => {
    const id = state.sessionId;
    if (!id) return;
    try {
      const blob = new Blob([JSON.stringify({ sessionId: id })], { type: 'application/json' });
      navigator.sendBeacon('/api/session/end', blob);
    } catch (_) { /* 무시 */ }
  });

  // 새로고침으로 남아 있던 세션이 있으면 정리하고 대기 화면부터 시작
  try {
    const stale = sessionStorage.getItem('htf-session');
    if (stale) {
      api('/api/session/end', { sessionId: stale });
      sessionStorage.removeItem('htf-session');
    }
  } catch (_) {}

  goIntro();
})();
