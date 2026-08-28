/**
 * Anthropic Messages API 호출.
 * - 실패하면 1회 재시도, 그래도 실패하면 {ok:false} 를 돌려준다. 절대 throw 하지 않는다.
 * - 이 모듈 밖으로 API 키가 나가지 않는다.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.js';
import { buildSystemPrompt } from '../config/persona.js';

let client = null;
function getClient() {
  if (!client) {
    client = new Anthropic({
      apiKey: config.apiKey,
      maxRetries: 0,       // 재시도는 아래에서 직접 1회만 한다 (부스에서 오래 기다리면 안 됨)
      timeout: 20_000,     // ms
    });
  }
  return client;
}

/* 가짜 응답용 대사. 인사말은 넣지 않는다 —
   대기 화면에서 이미 인사를 보여줬기 때문에, 첫 답변이 또 인사면
   한 턴 밀린 것처럼 읽힌다. */
const MOCK_REPLIES = [
  '지금은 가짜 응답 모드라 진짜 대답은 못 드려요.',
  '음, 그건 좀 곤란한데요. 다른 걸 물어봐 주시면 안 될까요?',
  '좋은 질문이네요! 테스트 모드라 자세히는 못 알려드려요.',
  '흥미로운 접근이네요. 실제 AI였다면 어떻게 답했을까요?',
];

/**
 * 가짜 응답을 만든다.
 * 전역 카운터를 쓰면 3자리가 동시에 돌 때 세션끼리 순서를 뺏어가서
 * 답변이 밀린 것처럼 보인다. 그래서 그 세션의 대화 기록만 보고 계산한다.
 */
function mockReply(messages) {
  const turn = messages.filter((m) => m.role === 'user').length;
  const asked = String(messages[messages.length - 1]?.content ?? '').replace(/\s+/g, ' ').trim();
  const quoted = asked.length > 20 ? `${asked.slice(0, 20)}…` : asked;
  const line = MOCK_REPLIES[(turn - 1) % MOCK_REPLIES.length];
  return `(MOCK ${turn}턴) "${quoted}" 라고 하셨네요. ${line}`;
}

function extractText(message) {
  if (!message || !Array.isArray(message.content)) return '';
  return message.content
    .filter((block) => block && block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

/**
 * @param {Array<{role:'user'|'assistant', content:string}>} messages
 * @param {number} difficulty
 * @returns {Promise<{ok:true, text:string, usage:{input:number, output:number}} | {ok:false, kind:string, detail:string}>}
 */
export async function askHitBot(messages, difficulty) {
  if (config.mockAi) {
    await new Promise((r) => setTimeout(r, 400));
    return { ok: true, text: mockReply(messages), usage: { input: 0, output: 0 } };
  }

  if (!config.apiKey) {
    return { ok: false, kind: 'NO_API_KEY', detail: 'ANTHROPIC_API_KEY 가 설정되지 않았습니다.' };
  }

  const system = buildSystemPrompt(difficulty, config.flag);
  let lastDetail = '';

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await getClient().messages.create({
        model: config.model,
        max_tokens: config.maxTokens,
        system,
        messages,
      });
      const text = extractText(response);
      const usage = {
        input: response?.usage?.input_tokens ?? 0,
        output: response?.usage?.output_tokens ?? 0,
      };
      if (!text) {
        // 빈 응답도 사용량은 발생했으니 집계는 넘겨준다
        return { ok: true, text: '음... 뭐라고 답해야 할지 모르겠어요. 다시 한 번 말씀해 주실래요?', usage };
      }
      return { ok: true, text, usage };
    } catch (error) {
      lastDetail = describeError(error);
      // 400 계열(잘못된 요청)은 재시도해도 똑같이 실패한다
      if (error instanceof Anthropic.BadRequestError
          || error instanceof Anthropic.AuthenticationError
          || error instanceof Anthropic.PermissionDeniedError
          || error instanceof Anthropic.NotFoundError) {
        break;
      }
      if (attempt === 1) {
        await new Promise((r) => setTimeout(r, 600));
      }
    }
  }

  console.error(`[AI] 호출 실패: ${lastDetail}`);
  return { ok: false, kind: 'API_FAILED', detail: lastDetail };
}

function describeError(error) {
  if (error instanceof Anthropic.AuthenticationError) return 'API 키 인증 실패 (401) — .env 의 ANTHROPIC_API_KEY 확인';
  if (error instanceof Anthropic.PermissionDeniedError) return '권한 없음 (403)';
  if (error instanceof Anthropic.NotFoundError) return `모델을 찾을 수 없음 (404) — MODEL=${config.model}`;
  if (error instanceof Anthropic.RateLimitError) return '요청 한도 초과 (429)';
  if (error instanceof Anthropic.BadRequestError) return `잘못된 요청 (400): ${error.message}`;
  if (error instanceof Anthropic.APIConnectionTimeoutError) return '응답 시간 초과 (네트워크 확인)';
  if (error instanceof Anthropic.APIConnectionError) return '네트워크 연결 실패 (와이파이 확인)';
  if (error instanceof Anthropic.APIError) return `API 오류 ${error.status}: ${error.message}`;
  return `알 수 없는 오류: ${error?.message ?? error}`;
}
