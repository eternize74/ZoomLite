// public/client.js
const ws = new WebSocket((location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host);
let pc = null;
let dataChannel = null;
let fileChannel = null;
let localStream = null;
let roomId = null;
let peerId = null;

// Perfect Negotiation variables
let makingOffer = false;
let ignoreOffer = false;
let isPolite = false;

// Replace with TURN server in production
const RTC_CONFIG = {
  iceServers: [
    //{ urls: 'stun:stun.l.google.com:19302' }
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
    $('leaveBtn').style.display = 'inline-block';
  } else if (type === 'joined') {
    roomId = payload.roomId;
    $('roomInfo').innerText = `Joined ${roomId}`;
    $('leaveBtn').style.display = 'inline-block';
    isPolite = true; // The joiner is polite
    if (!pc) createPeerConnection();
  } else if (type === 'peer-joined') {
    peerId = payload.peerId;
    isPolite = false; // The existing peer is impolite
    if (!pc) createPeerConnection();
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
$('createBtn').onclick = () => {
  ws.send(JSON.stringify({ type: 'create-room' }));
  $('createBtn').disabled = true;
  $('joinBtn').disabled = true;
  $('joinInput').disabled = true;
};
$('joinBtn').onclick = () => {
  const v = $('joinInput').value.trim().toUpperCase();
  if (!v) return;
  ws.send(JSON.stringify({ type: 'join-room', payload: { roomId: v } }));
  $('createBtn').disabled = true;
  $('joinBtn').disabled = true;
  $('joinInput').disabled = true;
};

$('leaveBtn').onclick = () => {
  leaveRoom();
};

function leaveRoom() {
  ws.send(JSON.stringify({ type: 'leave' }));
  cleanupPeer();

  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }

  $('localVideo').srcObject = null;
  $('remoteVideo').srcObject = null;
  $('roomInfo').innerText = '';
  $('messages').innerHTML = '<div style="align-self: center; background: none; color: #888;">대화 내용이 여기에 표시됩니다.</div>';

  $('createBtn').disabled = false;
  $('joinBtn').disabled = false;
  $('joinInput').disabled = false;
  $('leaveBtn').style.display = 'none';

  roomId = null;
}

// get user media
$('startCamBtn').onclick = async () => {
  if (localStream) return;

  if (navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    navigator.mediaDevices.enumerateDevices()
      .then(devices => console.log(devices))
      .catch(err => console.error(err));
  } else {
    $('messages').innerText = "mediaDevices API not supported in this browser/environment";
    return;
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  const videoDevice = devices.find(d => d.kind === 'videoinput');
  const audioDevice = devices.find(d => d.kind === 'audioinput');
  console.log(devices);

  // 권한 이름 매핑 (브라우저별 지원 여부 다를 수 있음)
  const permissionNames = ['camera', 'microphone'];

  // 1. 권한 상태 확인
  for (const name of permissionNames) {
    if (navigator.permissions) {
      const status = await navigator.permissions.query({ name });
      console.log(`${name} 권한 상태:`, status.state);

      if (status.state === 'denied') {
        alert(`${name} 권한이 차단되어 있습니다. 브라우저 설정에서 변경하세요.`);
        return; // 차단 상태면 요청 불가
      }
    } else {
      console.warn("이 브라우저는 navigator.permissions API를 완전히 지원하지 않습니다.");
    }
  }

  try {
    // 2. 권한 요청 (허용 안 된 경우)
    const constraints = {
      video: videoDevice ? { deviceId: { ideal: videoDevice.deviceId } } : true,
      audio: audioDevice ? audioDevice.length > 0 ? { deviceId: { ideal: audioDevice.deviceId } } : true : false
    };
    localStream = await navigator.mediaDevices.getUserMedia(constraints);

    // 3. 비디오 태그에 스트림 연결
    $('localVideo').srcObject = localStream;

    // 4. WebRTC 연결에 스트림 추가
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
    console.log('Starting screen share...');
    const screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const screenTrack = screenStream.getVideoTracks()[0];
    console.log('Got screen stream:', screenStream.id);

    // Show screen share in local video
    $('localVideo').srcObject = screenStream;

    if (!pc) {
      console.log('Creating PC for screen share');
      createPeerConnection();
    }

    const sender = pc.getSenders().find(s => s.track && s.track.kind === 'video');
    if (sender) {
      console.log('Replacing track with screen track');
      await sender.replaceTrack(screenTrack);
    } else {
      console.log('Adding screen track');
      pc.addTrack(screenTrack, screenStream);
    }

    // When screen sharing stops, restore camera if available
    screenTrack.onended = async () => {
      console.log('Screen share ended');
      if (localStream) {
        console.log('Restoring camera track');
        $('localVideo').srcObject = localStream; // Restore local camera view
        const camTrack = localStream.getVideoTracks()[0];
        const s = pc.getSenders().find(x => x.track && x.track.kind === 'video');
        if (s && camTrack) await s.replaceTrack(camTrack);
      } else {
        console.log('No camera to restore');
        $('localVideo').srcObject = null;
      }
    };
  } catch (e) {
    console.error('getDisplayMedia failed', e);
    $('messages').innerText = '화면 공유 실패 또는 취소됨';
  }
};

// Chat
$('sendBtn').onclick = sendChat;
$('chatInput').onkeydown = (e) => {
  if (e.key === 'Enter') sendChat();
};

function sendChat() {
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;

  if (dataChannel && dataChannel.readyState === 'open') {
    dataChannel.send(text);
    appendMessage(text, true);
    input.value = '';
  } else {
    alert('채팅 연결이 되어있지 않습니다.');
  }
}

function appendMessage(msg, isMe = false) {
  const el = document.createElement('div');
  el.innerText = msg;
  if (isMe) el.classList.add('me');
  $('messages').appendChild(el);
  $('messages').scrollTop = $('messages').scrollHeight;
}

$('fileInput').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  sendFile(file);
};

/* ---- WebRTC ---- */

function createPeerConnection() {
  pc = new RTCPeerConnection(RTC_CONFIG);

  // Ensure negotiationneeded handler exists for addTrack/replaceTrack cases
  // Ensure negotiationneeded handler exists for addTrack/replaceTrack cases
  pc.onnegotiationneeded = async () => {
    try {
      makingOffer = true;
      await pc.setLocalDescription();
      sendSignal(null, { type: 'sdp', sdp: pc.localDescription });
    } catch (e) {
      console.error('negotiationneeded failed', e);
    } finally {
      makingOffer = false;
    }
  };

  // data channel for chat
  dataChannel = pc.createDataChannel('chat');
  dataChannel.onopen = () => console.log('chat channel open');
  dataChannel.onmessage = (e) => {
    appendMessage(`Peer: ${e.data}`);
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
    console.log('Track received:', event.track.kind, event.streams);
    const remoteVideo = $('remoteVideo');
    // If the stream is new, set it; otherwise try to add track into existing srcObject
    const stream = event.streams && event.streams[0];
    if (stream) {
      // prefer using the stream object directly
      if (remoteVideo.srcObject !== stream) {
        console.log('Setting remote video srcObject to new stream');
        remoteVideo.srcObject = stream;
      }
    } else {
      // Fallback: ensure remoteVideo has a MediaStream and add the track
      console.log('Adding track to existing/new MediaStream');
      if (!remoteVideo.srcObject) remoteVideo.srcObject = new MediaStream();
      remoteVideo.srcObject.addTrack(event.track);
    }
  };

  pc.ondatachannel = (ev) => {
    const ch = ev.channel;
    if (ch.label === 'chat') {
      console.log('Received remote data channel "chat"');
      dataChannel = ch;
      ch.onmessage = (e) => {
        appendMessage(e.data, false);
      };
      ch.onopen = () => console.log('Remote chat channel open');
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

// maybeCreateOffer is no longer needed with Perfect Negotiation pattern
// as negotiationneeded handles it.
async function maybeCreateOffer() {
  // Deprecated
}

async function handleSignal(from, signal) {
  try {
    if (signal.type === 'sdp') {
      const description = new RTCSessionDescription(signal.sdp);

      // Perfect Negotiation Logic
      const offerCollision = (description.type === "offer") &&
        (makingOffer || pc.signalingState !== "stable");

      ignoreOffer = !isPolite && offerCollision;
      if (ignoreOffer) {
        console.log("Ignoring colliding offer");
        return;
      }

      if (offerCollision) {
        await pc.setLocalDescription({ type: "rollback" });
      }

      await pc.setRemoteDescription(description);

      if (description.type === "offer") {
        await pc.setLocalDescription(); // auto-creates answer
        sendSignal(from, { type: 'sdp', sdp: pc.localDescription });
      }
    } else if (signal.type === 'ice') {
      try {
        await pc.addIceCandidate(signal.candidate);
      } catch (e) {
        if (!ignoreOffer) console.warn(e);
      }
    }
  } catch (e) {
    console.error('handleSignal error', e);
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
