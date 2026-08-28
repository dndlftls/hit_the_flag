/**
 * 운영자용 API. 모든 엔드포인트는 PIN 을 요구한다.
 * flag 는 오직 여기서만, PIN 이 맞을 때만 나간다.
 */
import crypto from 'node:crypto';
import express from 'express';
import { config } from './config.js';
import { DIFFICULTY_LABELS, DIFFICULTY_LEVELS } from '../config/persona.js';
import {
  listSessions, getStats, getSession, endSession, resetStats, sweep,
} from './store.js';

export const operatorRouter = express.Router();

/** 길이를 노출하지 않는 상수 시간 비교 */
function pinMatches(candidate) {
  if (!config.operatorPin) return false;
  const a = crypto.createHash('sha256').update(String(candidate)).digest();
  const b = crypto.createHash('sha256').update(config.operatorPin).digest();
  return crypto.timingSafeEqual(a, b);
}

function requirePin(req, res, next) {
  if (!config.operatorPin) {
    return res.status(503).json({
      error: 'NO_PIN',
      message: 'OPERATOR_PIN 이 설정되지 않았습니다. .env 를 확인하세요.',
    });
  }
  const pin = req.get('x-operator-pin') ?? req.body?.pin ?? '';
  if (!pinMatches(pin)) {
    return res.status(401).json({ error: 'BAD_PIN', message: 'PIN 이 올바르지 않습니다.' });
  }
  next();
}

operatorRouter.use(requirePin);

// ── 통계 + 세션 목록 + flag ────────────────────────────────
operatorRouter.get('/stats', (req, res) => {
  sweep();
  res.json({
    flag: config.flag,
    difficulty: config.difficulty,
    difficultyLabel: DIFFICULTY_LABELS[config.difficulty] ?? String(config.difficulty),
    model: config.model,
    mockAi: config.mockAi,
    timeLimitMs: config.timeLimitMs,
    maxTurns: config.maxTurns,
    sessions: listSessions(),
    stats: getStats(),
    serverTime: Date.now(),
  });
});

// ── 난이도 실시간 변경 ─────────────────────────────────────
operatorRouter.post('/difficulty', (req, res) => {
  const level = Number(req.body?.level);
  if (!DIFFICULTY_LEVELS.includes(level)) {
    return res.status(400).json({ error: 'BAD_LEVEL', message: '난이도는 1, 2, 3 중 하나입니다.' });
  }
  config.difficulty = level;
  console.log(`[운영] 난이도 변경 → ${DIFFICULTY_LABELS[level]}`);
  res.json({ ok: true, difficulty: level, difficultyLabel: DIFFICULTY_LABELS[level] });
});

// ── 세션 강제 종료 ─────────────────────────────────────────
operatorRouter.post('/session/end', (req, res) => {
  const session = getSession(req.body?.sessionId);
  if (!session) return res.status(404).json({ error: 'NOT_FOUND', message: '이미 종료된 세션입니다.' });
  endSession(session, 'manual');
  console.log(`[운영] 세션 ${session.code} 강제 종료`);
  res.json({ ok: true });
});

// ── 시간 연장 ──────────────────────────────────────────────
operatorRouter.post('/session/extend', (req, res) => {
  const session = getSession(req.body?.sessionId);
  if (!session) return res.status(404).json({ error: 'NOT_FOUND', message: '이미 종료된 세션입니다.' });
  const seconds = Number(req.body?.seconds);
  const add = Number.isFinite(seconds) && seconds > 0 && seconds <= 600 ? Math.round(seconds) : 60;
  session.extensionMs += add * 1000;
  console.log(`[운영] 세션 ${session.code} 시간 +${add}초`);
  res.json({ ok: true, extensionMs: session.extensionMs });
});

// ── 통계 초기화 (리허설 후 사용) ───────────────────────────
operatorRouter.post('/stats/reset', (req, res) => {
  resetStats();
  console.log('[운영] 누적 통계 초기화');
  res.json({ ok: true });
});
