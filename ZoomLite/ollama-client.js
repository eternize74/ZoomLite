// ollama-client.js
/**
 * Ollama API 클라이언트 모듈
 * 회의록 생성을 위한 LLM API 호출 기능 제공
 */

const axios = require('axios');

// Ollama 서버 설정 (필요시 환경변수로 변경 가능)
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'gemma3:latest';

/**
 * 회의록 생성 프롬프트 템플릿
 * @param {Array} transcripts - 전사 내용 배열
 * @param {string} roomId - 회의실 ID
 * @returns {string} - 생성된 프롬프트
 */
function createMinutesPrompt(transcripts, roomId) {
    // 전사 내용을 문자열로 포맷팅
    const transcriptText = transcripts.map((t, index) => {
        const time = new Date(t.timestamp).toLocaleTimeString('ko-KR');
        return `[${time}] ${t.speaker}: ${t.text}`;
    }).join('\n');

    const now = new Date();
    const dateStr = now.toLocaleDateString('ko-KR');
    const timeStr = now.toLocaleTimeString('ko-KR');

    // 참가자 목록 추출
    const participants = [...new Set(transcripts.map(t => t.speaker))].join(', ');

    return `당신은 회의록 작성 전문가입니다. 다음 회의 전사 내용을 바탕으로 구조화된 회의록을 마크다운 형식으로 작성해주세요.

[회의 정보]
- 회의실 ID: ${roomId}
- 일시: ${dateStr} ${timeStr}
- 참가자: ${participants}

[전사 내용]
${transcriptText}

다음 형식으로 작성해주세요:

# 회의록

## 회의 정보
- 일시: ${dateStr} ${timeStr}
- 회의실 ID: ${roomId}
- 참가자: ${participants}

## 주요 논의 내용
(전사 내용에서 주요 논의 사항을 정리해주세요. 중요한 포인트를 3-5개 정도 간결하게 정리)

## 결정 사항
(회의에서 결정된 사항이 있다면 정리. 없으면 "특별한 결정 사항 없음"으로 표시)

## 향후 계획
(다음 단계나 향후 계획이 언급되었다면 정리. 없으면 "특별한 향후 계획 언급 없음"으로 표시)

## 기타 사항
(기타 중요한 사항이 있다면 정리)

주의: 반드시 마크다운 형식으로 작성하고, 전사 내용을 그대로 복사하지 말고 요약하여 작성해주세요.`;
}

/**
 * Ollama API를 호출하여 회의록 생성
 * @param {Array} transcripts - 전사 내용 배열
 * @param {string} roomId - 회의실 ID
 * @returns {Promise<string>} - 생성된 회의록
 */
async function generateMinutes(transcripts, roomId) {
    try {
        // 전사 내용이 비어있는지 확인
        if (!transcripts || transcripts.length === 0) {
            throw new Error('전사 내용이 없습니다. STT 기능을 활성화하고 대화를 진행한 후 다시 시도해주세요.');
        }

        const prompt = createMinutesPrompt(transcripts, roomId);

        console.log(`[Ollama] 회의록 생성 요청 시작 (Room: ${roomId}, Transcripts: ${transcripts.length}개)`);

        const response = await axios.post(`${OLLAMA_URL}/api/generate`, {
            model: OLLAMA_MODEL,
            prompt: prompt,
            stream: false,
            options: {
                temperature: 0.7,  // 창의성과 일관성의 균형
                top_p: 0.9,
                max_tokens: 2000   // 충분한 토큰으로 긴 회의록 생성 가능
            }
        }, {
            timeout: 120000  // 2분 타임아웃 (LLM 응답 대기)
        });

        if (response.data && response.data.response) {
            console.log('[Ollama] 회의록 생성 완료');
            return response.data.response;
        } else {
            throw new Error('Ollama API 응답 형식이 올바르지 않습니다.');
        }
    } catch (error) {
        console.error('[Ollama] 회의록 생성 실패:', error.message);

        // 에러 타입별 상세 메시지
        if (error.code === 'ECONNREFUSED') {
            throw new Error(`Ollama 서버에 연결할 수 없습니다. ${OLLAMA_URL}에서 Ollama가 실행 중인지 확인해주세요.`);
        } else if (error.code === 'ETIMEDOUT') {
            throw new Error('Ollama API 응답 시간이 초과되었습니다. 다시 시도해주세요.');
        } else if (error.response) {
            throw new Error(`Ollama API 오류: ${error.response.status} - ${error.response.statusText}`);
        } else {
            throw error;
        }
    }
}

/**
 * Ollama 서버 상태 확인
 * @returns {Promise<boolean>} - 서버 정상 여부
 */
async function checkOllamaStatus() {
    try {
        const response = await axios.get(`${OLLAMA_URL}/api/tags`, {
            timeout: 5000
        });
        return response.status === 200;
    } catch (error) {
        console.error('[Ollama] 서버 상태 확인 실패:', error.message);
        return false;
    }
}

module.exports = {
    generateMinutes,
    checkOllamaStatus,
    OLLAMA_URL,
    OLLAMA_MODEL
};
