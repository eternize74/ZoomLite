// public/client.js
const ws = new WebSocket((location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host);
let pc = null;
let dataChannel = null;
let fileChannel = null;
let localStream = null;
let roomId = null;
let peerId = null;

// Replace with TURN server in production
const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' }
    // Example TURN (replace with your TURN): 
    // { urls: 'turn:your.turn.server:3478', username: 'user', credential: 'pass' }
  ]
};

const $ = id => document.getElementById(id);

ws.addEventListener('open', () => console.log('ws open'));
ws.addEventListener('close', () => console.log('ws closed'));

ws.addEventListener('message', async (ev) => {
  const msg = JSON.parse(ev.data);
  const { type, payload } = msg;

  if (type === 'room-created') {
    roomId = payload.roomId;
    $('roomInfo').innerText = `ROOM: ${roomId}`;
  } else if (type === 'joined') {
    roomId = payload.roomId;
    $('roomInfo').innerText = `Joined ${roomId}`;
    if (!pc) createPeerConnection();
    // If peer already present, we'll negotiate when needed
  } else if (type === 'peer-joined') {
    peerId = payload.peerId;
    // let browser trigger negotiationneeded or we can proactively create offer
    if (!pc) createPeerConnection();
    await maybeCreateOffer();
  } else if (type === 'signal') {
    const { from, signal } = payload;
    handleSignal(from, signal);
  } else if (type === 'peer-left') {
    $('messages').innerText = 'Peer left';
    cleanupPeer();
  } else if (type === 'error') {
    $('messages').innerText = payload.message;
  }
});

function sendSignal(to, signal) {
  ws.send(JSON.stringify({ type: 'signal', payload: { to, signal } }));
}

// UI
$('createBtn').onclick = () => ws.send(JSON.stringify({ type: 'create-room' }));
$('joinBtn').onclick = () => {
  const v = $('joinInput').value.trim().toUpperCase();
  if (!v) return;
  ws.send(JSON.stringify({ type: 'join-room', payload: { roomId: v } }));
};

// get user media
$('startCamBtn').onclick = async () => {
  if (localStream) return;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    $('localVideo').srcObject = localStream;
    if (pc) {
      localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
    }
  } catch (e) {
    console.error('getUserMedia failed', e);
    $('messages').innerText = '카메라/마이크 접근 실패';
  }
};

$('shareScreenBtn').onclick = async () => {
  try {
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const screenTrack = screenStream.getVideoTracks()[0];

    if (!pc) createPeerConnection();

    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) {
      await sender.replaceTrack(screenTrack);
    } else {
      pc.addTrack(screenTrack, screenStream);
    }

    // When screen sharing stops, restore camera if available
    screenTrack.onended = async () => {
      if (localStream) {
        const camTrack = localStream.getVideoTracks()[0];
        const s = pc.getSenders().find(x => x.track && x.track.kind === 'video');
        if (s && camTrack) await s.replaceTrack(camTrack);
      }
    };

    // onnegotiationneeded will handle offer/answer exchange as needed
  } catch (e) {
    console.error('getDisplayMedia failed', e);
    $('messages').innerText = '화면 공유 실패 또는 취소됨';
  }
};

$('fileInput').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  sendFile(file);
};

/* ---- WebRTC ---- */

function createPeerConnection() {
  pc = new RTCPeerConnection(RTC_CONFIG);

  // Ensure negotiationneeded handler exists for addTrack/replaceTrack cases
  pc.onnegotiationneeded = async () => {
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendSignal(null, { type: 'sdp', sdp: pc.localDescription });
    } catch (e) {
      console.error('negotiationneeded failed', e);
    }
  };

  // data channel for chat
  dataChannel = pc.createDataChannel('chat');
  dataChannel.onmessage = (e) => {
    const el = document.createElement('div');
    el.innerText = `MSG: ${e.data}`;
    $('messages').appendChild(el);
  };

  // reliable file channel
  fileChannel = pc.createDataChannel('file');
  fileChannel.binaryType = 'arraybuffer';
  fileChannel.onopen = () => console.log('file channel open');
  fileChannel.onmessage = onFileMessage;

  pc.onicecandidate = (evt) => {
    if (evt.candidate) sendSignal(null, { type: 'ice', candidate: evt.candidate });
  };

  pc.ontrack = (event) => {
    const remoteVideo = $('remoteVideo');
    // If the stream is new, set it; otherwise try to add track into existing srcObject
    const stream = event.streams && event.streams[0];
    if (stream) {
      // prefer using the stream object directly
      if (remoteVideo.srcObject !== stream) {
        remoteVideo.srcObject = stream;
      }
    } else {
      // Fallback: ensure remoteVideo has a MediaStream and add the track
      if (!remoteVideo.srcObject) remoteVideo.srcObject = new MediaStream();
      remoteVideo.srcObject.addTrack(event.track);
    }
  };

  pc.ondatachannel = (ev) => {
    const ch = ev.channel;
    if (ch.label === 'chat') {
      ch.onmessage = (e) => {
        const el = document.createElement('div');
        el.innerText = `MSG: ${e.data}`;
        $('messages').appendChild(el);
      };
    } else if (ch.label === 'file') {
      ch.binaryType = 'arraybuffer';
      ch.onmessage = onFileMessage;
    }
  };

  // attach local tracks if available
  if (localStream) {
    localStream.getTracks().forEach(t => pc.addTrack(t, localStream));
  }
}

async function maybeCreateOffer() {
  // Proactively create offer if this client is the "caller".
  // Simple heuristic: if we have created the room (roomId present and no peerId), create offer.
  if (!pc) createPeerConnection();
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    sendSignal(null, { type: 'sdp', sdp: pc.localDescription });
  } catch (e) {
    console.error('createOffer failed', e);
  }
}

async function handleSignal(from, signal) {
  if (signal.type === 'sdp') {
    const desc = new RTCSessionDescription(signal.sdp);
    if (desc.type === 'offer') {
      if (!pc) createPeerConnection();
      await pc.setRemoteDescription(desc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendSignal(from, { type: 'sdp', sdp: pc.localDescription });
    } else if (desc.type === 'answer') {
      await pc.setRemoteDescription(desc);
    }
  } else if (signal.type === 'ice') {
    try { await pc.addIceCandidate(signal.candidate); } catch (e) { console.warn(e); }
  }
}

function onFileMessage(e) {
  // differentiate between meta (JSON string) and binary
  if (typeof e.data === 'string') {
    try {
      const meta = JSON.parse(e.data);
      if (meta.fileMeta) {
        const blob = new Blob(incomingBuffers);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = meta.fileMeta.name || 'download';
        a.click();
        incomingBuffers = [];
        incomingSize = 0;
        $('fileProgress').value = 0;
        return;
      }
    } catch (err) { /* not json */ }
  } else if (e.data instanceof ArrayBuffer) {
    incomingBuffers.push(e.data);
    incomingSize += e.data.byteLength;
    // update progress visually (best-effort)
    $('fileProgress').value = Math.min(99, $('fileProgress').value + 1);
  }
}

/* ---- File transfer (chunking) ---- */

const CHUNK_SIZE = 16 * 1024; // 16KB
function sendFile(file) {
  if (!fileChannel || fileChannel.readyState !== 'open') {
    alert('파일 채널이 열려 있지 않습니다.');
    return;
  }

  const reader = new FileReader();
  let offset = 0;
  $('fileProgress').value = 0;

  reader.onload = (e) => {
    const buffer = e.target.result;
    const total = buffer.byteLength;
    function sendChunk() {
      const end = Math.min(offset + CHUNK_SIZE, total);
      const slice = buffer.slice(offset, end);
      fileChannel.send(slice);
      offset = end;
      $('fileProgress').value = (offset / total) * 100;
      if (offset < total) {
        setTimeout(sendChunk, 0);
      } else {
        // send meta to indicate end of file
        fileChannel.send(JSON.stringify({ fileMeta: { name: file.name, size: total } }));
      }
    }
    sendChunk();
  };

  reader.readAsArrayBuffer(file);
}

let incomingBuffers = [];
let incomingSize = 0;

/* ---- cleanup ---- */
function cleanupPeer() {
  if (pc) {
    pc.close();
    pc = null;
  }
  dataChannel = null;
  fileChannel = null;
  peerId = null;
}
