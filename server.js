/**
 * HIT The Flag — 프롬프트 인젝션 체험 부스 게임 서버
 *
 *   npm install && npm start
 *
 * 이 서버는 어떤 경우에도 죽지 않는 것을 최우선으로 한다.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

import { config, configWarnings, END_ON_TURN_LIMIT } from './src/config.js';
import { gameRouter } from './src/routes-game.js';
import { operatorRouter } from './src/routes-operator.js';
import { sweep, clearAll, activeCount } from './src/store.js';
import { DIFFICULTY_LABELS } from './config/persona.js';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(rootDir, 'public');

// ── 프로세스가 죽지 않도록 하는 마지막 방어선 ───────────────
process.on('uncaughtException', (error) => {
  console.error('[치명적] 처리되지 않은 예외 — 서버는 계속 실행됩니다.');
  console.error(error);
});
process.on('unhandledRejection', (reason) => {
  console.error('[치명적] 처리되지 않은 Promise 거부 — 서버는 계속 실행됩니다.');
  console.error(reason);
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false);

app.use(express.json({ limit: '32kb' }));

// 캐시 때문에 수정한 파일이 반영되지 않는 사고를 막는다
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

app.use('/api', gameRouter);
app.use('/api/operator', operatorRouter);

app.get('/operator', (req, res) => res.sendFile(path.join(publicDir, 'operator.html')));
app.get('/healthz', (req, res) => res.json({ ok: true, active: activeCount(), uptime: process.uptime() }));

app.use(express.static(publicDir, { index: 'index.html', etag: false, maxAge: 0 }));

// 없는 API 경로
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: '없는 경로입니다.' });
});

// 그 밖의 모든 요청은 참가자 화면으로
app.use((req, res) => res.sendFile(path.join(publicDir, 'index.html')));

// 최상위 에러 핸들러 — 여기까지 온 에러는 로그만 남기고 500 을 돌려준다
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  console.error(`[요청 오류] ${req.method} ${req.path}:`, error?.message ?? error);
  if (res.headersSent) return;
  const status = error?.status === 400 || error instanceof SyntaxError ? 400 : 500;
  res.status(status).json({
    error: 'SERVER_ERROR',
    message: '잠시 문제가 생겼어요. 운영진을 불러주세요.',
  });
});

// ── 세션 청소기: 슬롯이 새지 않도록 10초마다 점검 ───────────
const sweeper = setInterval(() => {
  try {
    sweep();
  } catch (error) {
    console.error('[청소기] 오류:', error?.message ?? error);
  }
}, 10_000);
sweeper.unref?.();

// ── LAN IP 찾기 ────────────────────────────────────────────
function lanAddresses() {
  const found = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) found.push(entry.address);
    }
  }
  return found;
}

function banner() {
  const urls = lanAddresses().map((ip) => `http://${ip}:${config.port}`);
  const line = '═'.repeat(60);
  console.log(`\n${line}`);
  console.log('  HIT The Flag — 서버 실행 중');
  console.log(line);
  console.log('');
  console.log('  ■ 참가자 노트북에서 접속할 주소:');
  if (urls.length === 0) {
    console.log('     (LAN IP 를 찾지 못했습니다. 와이파이 연결을 확인하세요)');
  }
  for (const url of urls) {
    console.log(`\n        >>>  ${url}  <<<\n`);
  }
  console.log(`  ■ 서버 노트북 본인 확인용 : http://localhost:${config.port}`);
  console.log(`  ■ 운영자 화면            : http://localhost:${config.port}/operator`);
  console.log('');
  console.log(line);
  console.log(`  난이도      : ${DIFFICULTY_LABELS[config.difficulty] ?? config.difficulty}`);
  console.log(`  동시 세션    : 최대 ${config.maxSessions}개`);
  console.log(`  제한         : ${config.timeLimitMs / 1000}초 / ${config.maxTurns}턴`);
  console.log(`  턴 소진 시    : ${END_ON_TURN_LIMIT ? '즉시 종료' : '채팅만 잠금 (정답 제출은 계속 가능)'}`);
  console.log(`  모델         : ${config.model}`);
  console.log(`  비용 한도     : $${config.costLimitUsd}`);
  console.log(`  FLAG         : ${'*'.repeat(Math.min(config.flag.length, 24))} (운영자 화면에서 확인)`);
  console.log(line);

  if (config.mockAi) {
    console.log('\n  ★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★');
    console.log('  ★  경고: MOCK_AI=1 — 가짜 응답 모드입니다!         ★');
    console.log('  ★  실제 AI 를 호출하지 않습니다.                   ★');
    console.log('  ★  행사 당일에는 .env 에서 MOCK_AI 를 지우세요.    ★');
    console.log('  ★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★★\n');
  }
  if (configWarnings.length > 0) {
    console.log('\n  ⚠ 설정 확인 필요:');
    for (const warning of configWarnings) console.log(`     - ${warning}`);
    console.log('');
  }
  console.log('  종료하려면 Ctrl+C\n');
}

const server = app.listen(config.port, '0.0.0.0', banner);

server.on('error', (error) => {
  if (error?.code === 'EADDRINUSE') {
    console.error(`\n[오류] 포트 ${config.port} 이 이미 사용 중입니다.`);
    console.error('       이미 서버가 켜져 있는지 확인하거나, .env 의 PORT 를 바꾸세요.\n');
    process.exit(1);
  }
  console.error('[서버 오류]', error);
});

function shutdown(signal) {
  console.log(`\n[${signal}] 서버를 종료합니다. 모든 세션을 메모리에서 삭제합니다.`);
  clearInterval(sweeper);
  clearAll();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
