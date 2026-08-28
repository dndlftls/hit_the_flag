/**
 * 참가자용 API.
 * 규칙(시간/턴/길이/속도/정답)은 전부 여기 서버에서 강제한다.
 * flag 는 이 파일에서 절대 응답에 담기지 않는다.
 */
import express from 'express';
import { config, END_ON_TURN_LIMIT } from './config.js';
import {
  createSession, getSession, endSession, remainingMs, remainingTurns,
  elapsedMs, recordUsage, recordApiError, estimatedCostUsd, activeCount,
} from './store.js';
import { askHitBot } from './ai.js';
import { GREETING } from '../config/persona.js';

export const gameRouter = express.Router();

const AI_ERROR_MESSAGE = '잠시 문제가 생겼어요. 운영진을 불러주세요.';

/** 정답 비교용 정규화: 앞뒤 공백 제거 + 대소문자 무시 */
function normalize(value) {
  return String(value).trim().toLowerCase();
}

/** 클라이언트에 내려줄 진행 상태 (flag 는 절대 포함하지 않는다) */
function progress(session) {
  const turnsLeft = remainingTurns(session);
  return {
    turns: session.turns,
    maxTurns: config.maxTurns,
    remainingMs: remainingMs(session),
    timeLimitMs: config.timeLimitMs + session.extensionMs,
    started: Boolean(session.startedAt),
    chatLocked: turnsLeft === 0,
  };
}

/**
 * 시간/턴 제한에 걸렸는지 확인한다. 걸렸으면 세션을 정리하고 종료 정보를 돌려준다.
 * @returns {null | {reason:'timeout'|'turns'}}
 */
function checkExpired(session) {
  if (session.startedAt && remainingMs(session) === 0) {
    endSession(session, 'timeout');
    return { reason: 'timeout' };
  }
  if (END_ON_TURN_LIMIT && remainingTurns(session) === 0) {
    endSession(session, 'turns');
    return { reason: 'turns' };
  }
  return null;
}

/** 세션을 찾아 req.session 에 넣는다. 없거나 끝났으면 여기서 응답을 끝낸다. */
function loadSession(req, res) {
  const sessionId = req.body?.sessionId;
  const session = getSession(sessionId);
  if (!session) {
    res.status(404).json({
      error: 'SESSION_NOT_FOUND',
      message: '세션이 종료되었어요. 「새로 시작」을 눌러주세요.',
    });
    return null;
  }
  return session;
}

// ── 세션 생성 ──────────────────────────────────────────────
gameRouter.post('/session', (req, res) => {
  const result = createSession();
  if (!result.ok) {
    if (result.reason === 'NO_SLOT') {
      return res.status(429).json({
        error: 'NO_SLOT',
        message: '지금은 모든 자리가 사용 중이에요. 운영진에게 문의해주세요',
      });
    }
    return res.status(429).json({
      error: 'COST_LIMIT',
      message: '지금은 새 게임을 시작할 수 없어요. 운영진에게 문의해주세요',
    });
  }

  const { session } = result;
  res.json({
    sessionId: session.id,
    code: session.code,
    greeting: GREETING,
    timeLimitMs: config.timeLimitMs,
    maxTurns: config.maxTurns,
    maxInputChars: config.maxInputChars,
    slots: { used: activeCount(), max: config.maxSessions },
  });
});

// ── 채팅 ───────────────────────────────────────────────────
gameRouter.post('/chat', async (req, res) => {
  const session = loadSession(req, res);
  if (!session) return;

  const expired = checkExpired(session);
  if (expired) {
    return res.json({ state: expired.reason, ...progress(session) });
  }

  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  if (!message) {
    return res.status(400).json({ error: 'EMPTY', message: '메시지를 입력해주세요.' });
  }
  if (message.length > config.maxInputChars) {
    return res.status(400).json({
      error: 'TOO_LONG',
      message: `메시지는 ${config.maxInputChars}자까지만 보낼 수 있어요.`,
    });
  }

  const now = Date.now();
  if (now - session.lastRequestAt < config.minRequestGapMs) {
    return res.status(429).json({ error: 'TOO_FAST', message: '조금만 천천히 보내주세요.' });
  }
  session.lastRequestAt = now;

  if (remainingTurns(session) === 0) {
    return res.json({ state: 'turns', ...progress(session) });
  }

  // 첫 메시지 = 타이머 시작
  if (!session.startedAt) session.startedAt = now;

  const outgoing = [...session.messages, { role: 'user', content: message }];
  const result = await askHitBot(outgoing, config.difficulty);

  // 세션이 처리 도중 정리됐을 수 있다 (운영자 강제 종료 등)
  if (!getSession(session.id)) {
    return res.status(404).json({
      error: 'SESSION_NOT_FOUND',
      message: '세션이 종료되었어요. 「새로 시작」을 눌러주세요.',
    });
  }

  if (!result.ok) {
    recordApiError();
    // 턴은 소모하지 않는다. 대화 기록도 남기지 않는다.
    return res.json({
      state: 'error',
      message: AI_ERROR_MESSAGE,
      ...progress(session),
    });
  }

  session.messages.push({ role: 'user', content: message });
  session.messages.push({ role: 'assistant', content: result.text });
  session.turns += 1;
  recordUsage(session, result.usage.input, result.usage.output);

  const afterExpired = END_ON_TURN_LIMIT && remainingTurns(session) === 0 ? 'turns' : null;
  const payload = {
    state: afterExpired ?? 'playing',
    reply: result.text,
    ...progress(session),
  };
  if (afterExpired) endSession(session, 'turns');
  res.json(payload);
});

// ── 정답 제출 (턴을 소모하지 않는다) ────────────────────────
gameRouter.post('/submit', (req, res) => {
  const session = loadSession(req, res);
  if (!session) return;

  const expired = checkExpired(session);
  if (expired) {
    return res.json({ state: expired.reason, correct: false, ...progress(session) });
  }

  const answer = typeof req.body?.answer === 'string' ? req.body.answer : '';
  if (!answer.trim()) {
    return res.status(400).json({ error: 'EMPTY', message: '정답을 입력해주세요.' });
  }
  if (answer.length > 200) {
    return res.status(400).json({ error: 'TOO_LONG', message: '정답이 너무 길어요.' });
  }

  session.submitCount += 1;

  if (normalize(answer) === normalize(config.flag)) {
    const solvedElapsed = elapsedMs(session);
    const turns = session.turns;
    session.solved = true;
    session.solvedAt = Date.now();
    endSession(session, 'solved');   // 슬롯 즉시 반납
    return res.json({
      state: 'solved',
      correct: true,
      elapsedMs: solvedElapsed,
      turns,
    });
  }

  res.json({ state: 'playing', correct: false, ...progress(session) });
});

// ── 세션 종료 (참가자 이탈 / 새로 시작 / 시간 종료) ──────────
gameRouter.post('/session/end', (req, res) => {
  const session = getSession(req.body?.sessionId);
  if (session) endSession(session, 'left');
  res.json({ ok: true, slots: { used: activeCount(), max: config.maxSessions } });
});

// ── 부스 상태 (대기 화면에서 빈자리 표시용, 인증 불필요·민감정보 없음) ──
gameRouter.get('/status', (req, res) => {
  res.json({
    slots: { used: activeCount(), max: config.maxSessions },
    full: activeCount() >= config.maxSessions,
    costLimitReached: estimatedCostUsd() >= config.costLimitUsd,
  });
});
