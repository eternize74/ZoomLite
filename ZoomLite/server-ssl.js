// server.js
const fs = require('fs');
const express = require('express');
const https = require('https');
const WebSocket = require('ws');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();

// SSL 인증서와 키 불러오기
const options = {
    key: fs.readFileSync('openssl/server.key'),
    cert: fs.readFileSync('openssl/server.crt')
};

app.use(express.static(path.join(__dirname, 'public')));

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
