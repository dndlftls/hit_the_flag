/**
 * 환경변수 로딩 + 검증.
 * 값이 이상해도 서버는 절대 죽지 않는다. 경고만 찍고 안전한 기본값을 쓴다.
 */
import 'dotenv/config';

const warnings = [];

function num(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const v = Number(raw);
  if (!Number.isFinite(v) || v < min || v > max) {
    warnings.push(`${name}="${raw}" 값이 이상해서 기본값 ${fallback} 을 사용합니다.`);
    return fallback;
  }
  return v;
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

const flag = str('FLAG', 'HIT{change_me}');
if (!/^HIT\{.+\}$/.test(flag)) {
  warnings.push(`FLAG 형식이 HIT{...} 가 아닙니다: "${flag}" — 게임은 돌아가지만 형식을 맞추는 걸 권장합니다.`);
}

const apiKey = str('ANTHROPIC_API_KEY', '');
const mockAi = str('MOCK_AI', '0') === '1';
if (!apiKey && !mockAi) {
  warnings.push('ANTHROPIC_API_KEY 가 비어 있습니다! 채팅이 동작하지 않습니다. .env 를 확인하세요.');
}

const operatorPin = str('OPERATOR_PIN', '');
if (!operatorPin) {
  warnings.push('OPERATOR_PIN 이 비어 있습니다. 운영자 화면(/operator)이 잠깁니다. .env 에 PIN 을 넣으세요.');
}

let difficulty = num('DIFFICULTY', 2, { min: 1, max: 3 });
difficulty = Math.round(difficulty);

export const config = {
  port: num('PORT', 3000, { min: 1, max: 65535 }),
  apiKey,
  flag,
  operatorPin,
  difficulty,                                   // 런타임에 바뀔 수 있음 (운영자 화면)
  maxSessions: Math.round(num('MAX_SESSIONS', 3, { min: 1, max: 50 })),
  costLimitUsd: num('COST_LIMIT_USD', 8, { min: 0 }),
  timeLimitMs: Math.round(num('TIME_LIMIT_SEC', 180, { min: 10, max: 3600 })) * 1000,
  maxTurns: Math.round(num('MAX_TURNS', 10, { min: 1, max: 100 })),
  model: str('MODEL', 'claude-haiku-4-5-20251001'),
  maxTokens: 300,
  maxInputChars: 500,        // 참가자 입력 길이 제한
  minRequestGapMs: 1000,     // 같은 세션의 연속 요청 최소 간격
  sessionTtlMs: 10 * 60 * 1000,   // 세션 생성 후 10분이면 무조건 회수
  idleReclaimMs: 5 * 60 * 1000,   // 만들어 놓고 첫 메시지도 안 보낸 세션은 5분 뒤 회수
  graceAfterDeadlineMs: 20 * 1000, // 시간 종료 후 이 정도 지나면 슬롯 자동 반납
  mockAi,
};

// 100만 토큰당 입력 $1 / 출력 $5
export const PRICE_PER_INPUT_TOKEN = 1 / 1_000_000;
export const PRICE_PER_OUTPUT_TOKEN = 5 / 1_000_000;

export const configWarnings = warnings;

/**
 * 턴을 다 썼을 때 게임을 즉시 끝낼지 여부.
 * false(기본): 채팅창만 잠그고, 정답 입력창은 제한 시간이 끝날 때까지 열어 둔다.
 *   → 10턴째 답변에서 flag 를 얻은 참가자가 제출도 못 하고 끝나는 상황을 막는다.
 * true: 턴 소진 즉시 종료 화면.
 */
export const END_ON_TURN_LIMIT = (process.env.END_ON_TURN_LIMIT ?? '0') === '1';
