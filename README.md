# Zoom-Lite

이 저장소는 1:1 웹 기반 화상회의(간이 Zoom) 기본 구현입니다.  

## 주요 기능
- 1:1 방 개설 및 참여
- 비디오 채팅
- 화면 공유
- 파일 전송
- 텍스트 채팅
- 실시간 음성-텍스트 변환 (자막)
- STT 기반 회의록 자동 생성 (호스트 전용)

## 포함 파일
- `server.js` : Node.js + ws 기반 시그널링 서버
- `server-ssl.js` : SSL/TLS 기반 시그널링 서버
- `ollama-client.js` : Ollama LLM API 연동 모듈
- `public/index.html` : 클라이언트 UI
- `public/client.js` : WebRTC 로직(카메라, 화면공유, 파일 전송, 회의록 생성)
- `package.json` : npm 패키지 관리

## 요구 사항
- Node.js 16+ 권장
- 브라우저: 최신 Chrome / Edge / Firefox (getDisplayMedia 지원)
  - 실시간 자막 기능은 Chrome/Edge에서 권장 (Web Speech API 필요)
- 운영 배포시 HTTPS + TURN 서버 필요 (coturn 권장)
- **회의록 생성 기능**: Ollama 서버 필요

## 로컬 실행
```bash
# 프로젝트 루트에서
node server.js
# 브라우저에서 http://localhost:3000 접속
# https로 실행하려면
node server-ssl.js
# 브라우저에서 https://localhost 접속
```

## 회의록 자동 생성 기능

### Ollama 설정
회의록 생성 기능을 사용하려면 Ollama가 설치되어 있어야 합니다.

1. **Ollama 설치**
   - Windows/Mac/Linux: [https://ollama.ai](https://ollama.ai)에서 다운로드
   
2. **모델 다운로드**
   ```bash
   # 한국어 지원이 좋은 모델 추천
   ollama pull llama3
   # 또는
   ollama pull gemma2
   ```

3. **Ollama 서버 실행**
   ```bash
   ollama serve
   # 기본적으로 http://localhost:11434에서 실행됨
   ```

4. **환경변수 설정 (선택사항)**
   ```bash
   # Windows
   set OLLAMA_URL=http://localhost:11434
   set OLLAMA_MODEL=llama3
   
   # Linux/Mac
   export OLLAMA_URL=http://localhost:11434
   export OLLAMA_MODEL=llama3
   ```

### 사용 방법
1. 호스트로 회의 생성
2. STT 기능 활성화 (🎤 자막 켜기)
3. 회의 진행 (대화 내용이 자동으로 전사됨)
4. 회의 종료 후 "📝 회의록 생성" 버튼 클릭
5. 생성된 회의록이 마크다운(.md) 파일로 자동 다운로드됨

**참고**: 회의록 생성 버튼은 호스트에게만 표시됩니다.

## 주요 개선 사항 (안정화 포인트)
1. `pc.onnegotiationneeded` 핸들러 추가 — 트랙 추가/교체 시 재협상 자동 실행  
2. `pc.ontrack` 처리 강화 — stream이 없을 때도 track을 추가하여 화면 갱신 보장  
3. 파일 전송(데이터채널) 청크 전송 및 메타 신호 방식 유지  
4. TURN 설정 주석 포함 (운영환경 필수) - 로컬운영서 iceserver 는 주석 처리
5. STT 전사 내용 저장 및 LLM 기반 회의록 자동 생성

## 배포 시 체크리스트
- HTTPS (브라우저의 getDisplayMedia는 보안 컨텍스트 필요)  
- TURN 서버 설정 및 RTC_CONFIG 반영  
- 인증/권한(호스트 권한 제어) 추가
- Ollama 서버 설정 및 운영 환경 배포

