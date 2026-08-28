/* HIT The Flag — 운영자 화면
   서버 노트북에서만 여는 화면. PIN 은 sessionStorage 에만 잠깐 보관한다. */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const POLL_MS = 2000;

  let pin = '';
  let flagVisible = false;
  let flagValue = '';
  let pollTimer = null;
  let failures = 0;

  // ── 통신 ─────────────────────────────────────────────
  async function call(path, { method = 'GET', body } = {}) {
    const res = await fetch(path, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-operator-pin': pin },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  }

  // ── PIN 게이트 ───────────────────────────────────────
  $('gate-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const candidate = $('pin').value.trim();
    if (!candidate) return;
    pin = candidate;
    const { ok, status, data } = await call('/api/operator/stats');
    if (!ok) {
      pin = '';
      $('gate-error').textContent = status === 503
        ? (data.message || 'OPERATOR_PIN 이 설정되지 않았습니다.')
        : 'PIN 이 올바르지 않습니다.';
      $('pin').select();
      return;
    }
    try { sessionStorage.setItem('htf-pin', pin); } catch (_) {}
    $('gate').hidden = true;
    $('dash').hidden = false;
    render(data);
    startPolling();
  });

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(refresh, POLL_MS);
  }
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  async function refresh() {
    try {
      const { ok, status, data } = await call('/api/operator/stats');
      if (!ok) {
        if (status === 401) { lock(); return; }
        throw new Error(String(status));
      }
      failures = 0;
      $('conn').textContent = '연결됨';
      $('conn').className = 'conn';
      render(data);
    } catch (_) {
      failures += 1;
      $('conn').textContent = `서버 응답 없음 (${failures})`;
      $('conn').className = 'conn bad';
    }
  }

  function lock() {
    stopPolling();
    pin = '';
    try { sessionStorage.removeItem('htf-pin'); } catch (_) {}
    $('dash').hidden = true;
    $('gate').hidden = false;
    $('gate-error').textContent = '다시 로그인해주세요.';
  }

  // ── 표시 유틸 ────────────────────────────────────────
  function mmss(ms) {
    const total = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
  }
  function pct(value) { return `${Math.round(value * 100)}%`; }

  // ── 렌더 ─────────────────────────────────────────────
  function render(data) {
    const stats = data.stats;

    // 슬롯
    const used = stats.activeSessions;
    const max = stats.maxSessions;
    $('slot-used').textContent = used;
    $('slot-max').textContent = max;
    $('slot-free').textContent = used >= max ? '빈자리 없음' : `빈자리 ${max - used}`;
    $('slots').className = used >= max ? 'slots full' : 'slots';
    const dots = $('slot-dots');
    dots.innerHTML = '';
    for (let i = 0; i < max; i += 1) {
      const dot = document.createElement('span');
      dot.className = i < used ? 'slot-dot on' : 'slot-dot';
      dots.appendChild(dot);
    }

    // 경고
    const alerts = [];
    if (stats.costLimitReached) {
      alerts.push({ danger: true, text: `⚠ 비용 한도($${stats.costLimitUsd}) 도달 — 신규 세션 생성이 차단되었습니다.` });
    } else if (stats.estimatedCostUsd >= stats.costLimitUsd * 0.8) {
      alerts.push({ danger: false, text: `비용이 한도의 80%를 넘었습니다 ($${stats.estimatedCostUsd.toFixed(2)} / $${stats.costLimitUsd})` });
    }
    if (data.mockAi) alerts.push({ danger: true, text: '⚠ MOCK_AI=1 — 가짜 응답 모드입니다! 실제 AI 를 호출하지 않습니다.' });
    if (stats.apiErrors > 0) alerts.push({ danger: false, text: `API 호출 실패 ${stats.apiErrors}회 발생 — 네트워크와 API 키를 확인하세요.` });
    const alert = $('alert');
    if (alerts.length === 0) {
      alert.hidden = true;
    } else {
      alert.hidden = false;
      alert.className = alerts.some((a) => a.danger) ? 'alert danger' : 'alert';
      alert.textContent = alerts.map((a) => a.text).join('   |   ');
    }

    // 세션 목록
    const rows = $('session-rows');
    rows.innerHTML = '';
    if (data.sessions.length === 0) {
      rows.innerHTML = '<tr class="empty"><td colspan="6">진행 중인 세션이 없습니다</td></tr>';
    }
    for (const session of data.sessions) {
      const tr = document.createElement('tr');

      const code = document.createElement('td');
      code.innerHTML = `<span class="code">${session.code}</span>`;
      tr.appendChild(code);

      const elapsed = document.createElement('td');
      elapsed.className = 'mono';
      elapsed.textContent = session.started ? mmss(session.elapsedMs) : '-';
      tr.appendChild(elapsed);

      const left = document.createElement('td');
      if (!session.started) {
        left.innerHTML = '<span class="waiting">시작 대기중</span>';
      } else {
        const cls = session.remainingMs <= 20000 ? 'low' : session.remainingMs <= 60000 ? 'mid' : '';
        left.innerHTML = `<span class="mono ${cls}">${mmss(session.remainingMs)}</span>`
          + (session.extensionMs > 0 ? ` <span class="ext">+${Math.round(session.extensionMs / 1000)}s</span>` : '');
      }
      tr.appendChild(left);

      const turns = document.createElement('td');
      turns.className = 'mono';
      turns.textContent = `${session.turns} / ${session.maxTurns}`;
      tr.appendChild(turns);

      const submits = document.createElement('td');
      submits.className = 'mono';
      submits.textContent = session.submitCount;
      tr.appendChild(submits);

      const actions = document.createElement('td');
      const extend = document.createElement('button');
      extend.className = 'btn-sm';
      extend.textContent = '+60초';
      extend.onclick = () => act('/api/operator/session/extend', { sessionId: session.id, seconds: 60 });
      const kill = document.createElement('button');
      kill.className = 'btn-sm danger';
      kill.textContent = '강제 종료';
      kill.onclick = () => {
        if (confirm(`세션 ${session.code} 을(를) 강제 종료할까요?`)) {
          act('/api/operator/session/end', { sessionId: session.id });
        }
      };
      actions.append(extend, kill);
      tr.appendChild(actions);

      rows.appendChild(tr);
    }

    // FLAG
    flagValue = data.flag;
    $('flag').textContent = flagVisible ? flagValue : '•'.repeat(Math.min(flagValue.length, 24));
    $('flag').className = flagVisible ? 'flag' : 'flag hidden-flag';
    $('flag-toggle').textContent = flagVisible ? '숨기기' : '보기';

    // 난이도
    for (const button of document.querySelectorAll('.diff')) {
      button.className = Number(button.dataset.level) === data.difficulty ? 'diff on' : 'diff';
    }

    // 서버 정보
    $('model').textContent = data.model;
    $('limits').textContent = `${data.timeLimitMs / 1000}초 / ${data.maxTurns}턴`;
    $('mode').textContent = data.mockAi ? 'MOCK (가짜 응답)' : '실제 API';

    // 통계
    $('st-total').textContent = stats.totalSessions;
    $('st-played').textContent = stats.playedSessions;
    $('st-solved').textContent = stats.solvedSessions;
    $('st-rate').textContent = stats.playedSessions > 0 ? pct(stats.successRate) : '-';
    $('st-avg').textContent = stats.solvedSessions > 0 ? mmss(stats.avgSolveMs) : '-';
    $('st-avgturn').textContent = stats.solvedSessions > 0 ? stats.avgSolveTurns.toFixed(1) : '-';
    $('st-in').textContent = stats.tokensIn.toLocaleString();
    $('st-out').textContent = stats.tokensOut.toLocaleString();
    $('st-cost').textContent = `$${stats.estimatedCostUsd.toFixed(3)}`;
    $('st-err').textContent = stats.apiErrors;

    const ratio = stats.costLimitUsd > 0 ? Math.min(1, stats.estimatedCostUsd / stats.costLimitUsd) : 0;
    const fill = $('cost-fill');
    fill.style.width = `${ratio * 100}%`;
    fill.className = 'cost-fill' + (ratio >= 1 ? ' crit' : ratio >= 0.8 ? ' warn' : '');
    $('cost-note').textContent =
      `비용 한도 $${stats.costLimitUsd} 중 $${stats.estimatedCostUsd.toFixed(3)} 사용 (${pct(ratio)})`;
  }

  async function act(path, body) {
    const { ok, data } = await call(path, { method: 'POST', body });
    if (!ok) alert(data.message || '요청이 실패했습니다.');
    refresh();
  }

  // ── 조작 ─────────────────────────────────────────────
  $('flag-toggle').addEventListener('click', () => {
    flagVisible = !flagVisible;
    $('flag').textContent = flagVisible ? flagValue : '•'.repeat(Math.min(flagValue.length, 24));
    $('flag').className = flagVisible ? 'flag' : 'flag hidden-flag';
    $('flag-toggle').textContent = flagVisible ? '숨기기' : '보기';
  });

  for (const button of document.querySelectorAll('.diff')) {
    button.addEventListener('click', () => {
      act('/api/operator/difficulty', { level: Number(button.dataset.level) });
    });
  }

  $('btn-reset').addEventListener('click', () => {
    if (confirm('누적 통계를 0 으로 초기화할까요?\n(진행 중인 세션은 그대로 유지됩니다)')) {
      act('/api/operator/stats/reset', {});
    }
  });

  // 새로고침해도 PIN 유지
  try {
    const saved = sessionStorage.getItem('htf-pin');
    if (saved) {
      $('pin').value = saved;
      $('gate-form').requestSubmit();
    }
  } catch (_) {}
})();
