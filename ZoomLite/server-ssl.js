// server.js
const fs = require('fs');
const express = require('express');
const https = require('https');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const ollamaClient = require('./ollama-client');

const app = express();

// SSL 인증서와 키 불러오기
const options = {
    key: fs.readFileSync('openssl/server.key'),
    cert: fs.readFileSync('openssl/server.crt')
};

// JSON 파싱 미들웨어 (회의록 생성 API용)
app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// 회의록 생성 API 엔드포인트
app.post('/api/generate-minutes', async (req, res) => {
    try {
        const { roomId, transcripts } = req.body;

        // 입력 검증
        if (!roomId || !transcripts) {
            return res.status(400).json({
                success: false,
                error: '회의실 ID와 전사 내용이 필요합니다.'
            });
        }

        if (!Array.isArray(transcripts) || transcripts.length === 0) {
            return res.status(400).json({
                success: false,
                error: '전사 내용이 비어있습니다. STT 기능을 활성화하고 대화를 진행해주세요.'
            });
        }

        console.log(`[API] 회의록 생성 요청 - Room: ${roomId}, Transcripts: ${transcripts.length}개`);

        // Ollama를 통해 회의록 생성
        const minutes = await ollamaClient.generateMinutes(transcripts, roomId);

        res.json({
            success: true,
            minutes: minutes,
            timestamp: new Date().toISOString()
        });

        console.log(`[API] 회의록 생성 완료 - Room: ${roomId}`);
    } catch (error) {
        console.error('[API] 회의록 생성 실패:', error.message);
        res.status(500).json({
            success: false,
            error: error.message || '회의록 생성 중 오류가 발생했습니다.'
        });
    }
});

// Ollama 서버 상태 확인 API
app.get('/api/ollama-status', async (req, res) => {
    try {
        const isRunning = await ollamaClient.checkOllamaStatus();
        res.json({
            success: true,
            running: isRunning,
            url: ollamaClient.OLLAMA_URL,
            model: ollamaClient.OLLAMA_MODEL
        });
    } catch (error) {
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

// 회의록 파일 다운로드 API
app.post('/api/download-minutes', (req, res) => {
    try {
        const { minutes, filename } = req.body;

        if (!minutes || !filename) {
            return res.status(400).json({
                success: false,
                error: '회의록 내용과 파일명이 필요합니다.'
            });
        }

        console.log(`[API] 회의록 다운로드 - 파일명: ${filename}`);

        // UTF-8 BOM 추가 (한글 깨짐 방지)
        const BOM = '\uFEFF';
        const content = BOM + minutes;

        // 응답 헤더 설정
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(content);

        console.log(`[API] 회의록 다운로드 완료 - ${filename}`);
    } catch (error) {
        console.error('[API] 회의록 다운로드 실패:', error.message);
        res.status(500).json({
            success: false,
            error: error.message
        });
    }
});

const server = https.createServer(options, app);
const wss = new WebSocket.Server({ server });

/**
 * rooms: Map<roomId, { creator: ws, peers: Map<socketId, ws> }>
 */
const rooms = new Map();

function send(ws, type, payload) {
    try {
        ws.send(JSON.stringify({ type, payload }));
    } catch (e) {
        console.warn('send error', e);
    }
}

wss.on('connection', (ws) => {
    ws.id = uuidv4();

    ws.on('message', (msg) => {
        let data;
        try { data = JSON.parse(msg); } catch (e) { return; }
        const { type, payload } = data;

        if (type === 'create-room') {
            const roomId = (Math.random().toString(36).substr(2, 6)).toUpperCase();
            rooms.set(roomId, { creator: ws, peers: new Map([[ws.id, ws]]) });
            ws.roomId = roomId;
            send(ws, 'room-created', { roomId });
            console.log(`room-created: ${roomId}`);
            return;
        }

        if (type === 'join-room') {
            const { roomId } = payload;
            const room = rooms.get(roomId);
            if (!room) {
                send(ws, 'error', { message: 'ROOM_NOT_FOUND' });
                return;
            }
            room.peers.set(ws.id, ws);
            ws.roomId = roomId;

            // Notify existing peers that a new peer joined
            room.peers.forEach((peer, id) => {
                if (peer !== ws) send(peer, 'peer-joined', { peerId: ws.id });
            });
            send(ws, 'joined', { roomId });
            console.log(`peer-joined: ${roomId}`);
            return;
        }

        // relay SDP / ICE messages to other peer(s) in same room
        if (type === 'signal') {
            const { to, signal } = payload;
            const room = rooms.get(ws.roomId);
            if (!room) return;
            if (to) {
                const target = room.peers.get(to);
                if (target) send(target, 'signal', { from: ws.id, signal });
            } else {
                room.peers.forEach((peer, id) => {
                    if (id !== ws.id) send(peer, 'signal', { from: ws.id, signal });
                });
            }
            return;
        }

        if (type === 'leave') {
            const room = rooms.get(ws.roomId);
            if (room) {
                room.peers.delete(ws.id);
                room.peers.forEach((peer) => send(peer, 'peer-left', { peerId: ws.id }));
                if (room.peers.size === 0) rooms.delete(ws.roomId);
            }
            ws.roomId = null;
            return;
        }
    });

    ws.on('close', () => {
        const room = rooms.get(ws.roomId);
        if (room) {
            room.peers.delete(ws.id);
            room.peers.forEach((peer) => {
                try { send(peer, 'peer-left', { peerId: ws.id }); } catch (e) { }
            });
            if (room.peers.size === 0) rooms.delete(ws.roomId);
        }
    });
});

const PORT = process.env.PORT || 443;
server.listen(PORT, () => console.log(`Signaling server listening on ${PORT}`));
