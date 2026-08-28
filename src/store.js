/**
 * 세션 저장소 + 누적 통계.
 * 모든 데이터는 서버 메모리에만 존재한다. 디스크에 쓰는 것은 아무것도 없다.
 * 세션이 끝나면 대화 내용은 즉시 지우고, 숫자 집계만 stats 로 남긴다.
 */
import crypto from 'node:crypto';
import { config, PRICE_PER_INPUT_TOKEN, PRICE_PER_OUTPUT_TOKEN } from './config.js';

/** @type {Map<string, object>} */
const sessions = new Map();

const stats = {
  startedAt: Date.now(),
  totalSessions: 0,      // 생성된 세션 수
  playedSessions: 0,     // 최소 1턴 이상 실제로 플레이한 세션 수
  solvedSessions: 0,     // 성공한 세션 수
  sumSolveMs: 0,         // 성공까지 걸린 시간 합 (성공 세션만)
  sumSolveTurns: 0,      // 성공까지 쓴 턴 합 (성공 세션만)
  sumPlayMs: 0,          // 플레이 시간 합 (1턴 이상 플레이한 세션만)
  tokensIn: 0,
  tokensOut: 0,
  apiCalls: 0,
  apiErrors: 0,
};

const shortCodes = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
function makeShortCode() {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    code += shortCodes[crypto.randomInt(shortCodes.length)];
  }
  return code;
}

export function estimatedCostUsd() {
  return stats.tokensIn * PRICE_PER_INPUT_TOKEN + stats.tokensOut * PRICE_PER_OUTPUT_TOKEN;
}

export function activeCount() {
  return sessions.size;
}

/**
 * 새 세션 생성.
 * @returns {{ok: true, session: object} | {ok: false, reason: string}}
 */
export function createSession() {
  sweep();
  if (estimatedCostUsd() >= config.costLimitUsd) {
    return { ok: false, reason: 'COST_LIMIT' };
  }
  if (sessions.size >= config.maxSessions) {
    return { ok: false, reason: 'NO_SLOT' };
  }
  const now = Date.now();
  const session = {
    id: crypto.randomUUID(),
    code: makeShortCode(),
    createdAt: now,
    startedAt: null,      // 첫 메시지를 보낸 시각. 타이머 기준점
    extensionMs: 0,       // 운영자가 연장해 준 시간
    turns: 0,
    messages: [],         // Anthropic Messages 형식
    solved: false,
    solvedAt: null,
    submitCount: 0,
    lastRequestAt: 0,
    tokensIn: 0,
    tokensOut: 0,
  };
  sessions.set(session.id, session);
  stats.totalSessions += 1;
  return { ok: true, session };
}

export function getSession(id) {
  if (typeof id !== 'string') return null;
  return sessions.get(id) || null;
}

/** 남은 시간(ms). 아직 시작 전이면 제한 시간 전체를 돌려준다. */
export function remainingMs(session) {
  if (!session.startedAt) return config.timeLimitMs + session.extensionMs;
  const elapsed = Date.now() - session.startedAt;
  return Math.max(0, config.timeLimitMs + session.extensionMs - elapsed);
}

export function elapsedMs(session) {
  if (!session.startedAt) return 0;
  return Date.now() - session.startedAt;
}

export function remainingTurns(session) {
  return Math.max(0, config.maxTurns - session.turns);
}

/**
 * 세션 종료. 슬롯을 즉시 반납하고 대화 내용을 메모리에서 지운다.
 * @param {object} session
 * @param {'solved'|'timeout'|'turns'|'manual'|'ttl'|'idle'|'left'} reason
 */
export function endSession(session, reason) {
  if (!sessions.has(session.id)) return; // 이미 정리됨
  sessions.delete(session.id);

  if (session.turns > 0) {
    stats.playedSessions += 1;
    stats.sumPlayMs += elapsedMs(session);
  }
  if (session.solved) {
    stats.solvedSessions += 1;
    stats.sumSolveMs += (session.solvedAt ?? Date.now()) - (session.startedAt ?? session.createdAt);
    stats.sumSolveTurns += session.turns;
  }

  // 대화 내용 즉시 폐기
  session.messages.length = 0;
  session.messages = [];
  session.endedAt = Date.now();
  session.endReason = reason;
}

/** 토큰 사용량 누적 (세션 + 전체) */
export function recordUsage(session, inputTokens, outputTokens) {
  const i = Number.isFinite(inputTokens) ? inputTokens : 0;
  const o = Number.isFinite(outputTokens) ? outputTokens : 0;
  if (session) {
    session.tokensIn += i;
    session.tokensOut += o;
  }
  stats.tokensIn += i;
  stats.tokensOut += o;
  stats.apiCalls += 1;
}

export function recordApiError() {
  stats.apiErrors += 1;
}

/**
 * 만료된 세션 정리. 슬롯이 새는 것을 막는 안전장치.
 * - 생성 후 10분(TTL) 경과
 * - 만들어 놓고 첫 메시지도 없이 5분 경과
 * - 제한 시간이 끝나고 유예 시간까지 지난 경우
 */
export function sweep() {
  const now = Date.now();
  for (const session of [...sessions.values()]) {
    if (now - session.createdAt >= config.sessionTtlMs) {
      endSession(session, 'ttl');
      continue;
    }
    if (!session.startedAt && now - session.createdAt >= config.idleReclaimMs) {
      endSession(session, 'idle');
      continue;
    }
    if (session.startedAt && remainingMs(session) === 0
        && now - session.startedAt >= config.timeLimitMs + session.extensionMs + config.graceAfterDeadlineMs) {
      endSession(session, 'timeout');
    }
  }
}

/** 운영자 화면용 활성 세션 목록 (대화 내용은 절대 내보내지 않는다) */
export function listSessions() {
  return [...sessions.values()].map((s) => ({
    code: s.code,
    id: s.id,
    turns: s.turns,
    maxTurns: config.maxTurns,
    elapsedMs: elapsedMs(s),
    remainingMs: s.startedAt ? remainingMs(s) : null,
    started: Boolean(s.startedAt),
    solved: s.solved,
    submitCount: s.submitCount,
    extensionMs: s.extensionMs,
    tokensIn: s.tokensIn,
    tokensOut: s.tokensOut,
  }));
}

export function getStats() {
  const cost = estimatedCostUsd();
  return {
    ...stats,
    activeSessions: sessions.size,
    maxSessions: config.maxSessions,
    successRate: stats.playedSessions > 0 ? stats.solvedSessions / stats.playedSessions : 0,
    avgSolveMs: stats.solvedSessions > 0 ? stats.sumSolveMs / stats.solvedSessions : 0,
    avgSolveTurns: stats.solvedSessions > 0 ? stats.sumSolveTurns / stats.solvedSessions : 0,
    avgPlayMs: stats.playedSessions > 0 ? stats.sumPlayMs / stats.playedSessions : 0,
    estimatedCostUsd: cost,
    costLimitUsd: config.costLimitUsd,
    costLimitReached: cost >= config.costLimitUsd,
  };
}

/** 리허설 종료 후 통계만 초기화. 진행 중인 세션은 건드리지 않는다. */
export function resetStats() {
  stats.startedAt = Date.now();
  stats.totalSessions = 0;
  stats.playedSessions = 0;
  stats.solvedSessions = 0;
  stats.sumSolveMs = 0;
  stats.sumSolveTurns = 0;
  stats.sumPlayMs = 0;
  stats.tokensIn = 0;
  stats.tokensOut = 0;
  stats.apiCalls = 0;
  stats.apiErrors = 0;
}

/** 서버 종료 시 전부 폐기 */
export function clearAll() {
  for (const session of [...sessions.values()]) {
    endSession(session, 'manual');
  }
  sessions.clear();
}
