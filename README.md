# Zoom-Lite (안정화된 화면공유 포함)

이 저장소는 1:1 웹 기반 화상회의(간이 Zoom) 기본 구현입니다.  
화면 공유 시 상대방에게 표시되지 않는 문제를 해결하여, `onnegotiationneeded` 기반의 안정적 재협상 흐름을 적용했습니다.

## 포함 파일
- `server.js` : Node.js + ws 기반 시그널링 서버
- `public/index.html` : 클라이언트 UI
- `public/client.js` : WebRTC 로직(카메라, 화면공유, 파일 전송)
- `package.json`

## 요구 사항
- Node.js 16+ 권장
- 브라우저: 최신 Chrome / Edge / Firefox (getDisplayMedia 지원)
- 운영 배포시 HTTPS + TURN 서버 필요 (coturn 권장)

## 로컬 실행
```bash
# 프로젝트 루트에서
npm install
npm start
# 브라우저에서 http://localhost:3000 접속
```

## 주요 개선 사항 (안정화 포인트)
1. `pc.onnegotiationneeded` 핸들러 추가 — 트랙 추가/교체 시 재협상 자동 실행  
2. `pc.ontrack` 처리 강화 — stream이 없을 때도 track을 추가하여 화면 갱신 보장  
3. 파일 전송(데이터채널) 청크 전송 및 메타 신호 방식 유지  
4. TURN 설정 주석 포함 (운영환경 필수)

## 배포 시 체크리스트
- HTTPS (브라우저의 getDisplayMedia는 보안 컨텍스트 필요)  
- TURN 서버 설정 및 RTC_CONFIG 반영  
- 인증/권한(호스트 권한 제어) 추가

