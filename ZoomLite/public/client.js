// public/client.js
const ws = new WebSocket((location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host);
let pc = null;
let dataChannel = null;
let fileChannel = null;
let localStream = null;
let roomId = null;
let peerId = null;
let myRole = 'Guest'; // Default role
let isSharingScreen = false;

// Stream management
const streamTypes = new Map(); // streamId -> 'camera' | 'screen'
const remoteStreams = new Map(); // streamId -> MediaStream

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
    myRole = 'Host';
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
$('joinInput').addEventListener('input', (e) => {
  e.target.value = e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
});
$('joinInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    $('joinBtn').click();
  }
});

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
    $('startCamBtn').innerText = '📷 카메라 켜기';
  }

  // Stop screen share if active
  const screenVideo = $('screenVideo');
  if (screenVideo.srcObject) {
    const tracks = screenVideo.srcObject.getTracks();
    tracks.forEach(t => t.stop());
    screenVideo.srcObject = null;
    screenVideo.style.display = 'none';
    $('screenPlaceholder').style.display = 'block';
    updateFullscreenBtn();
  }

  $('localVideo').srcObject = null;
  $('remoteVideo').srcObject = null;
  $('screenVideo').srcObject = null;
  $('screenVideo').style.display = 'none';
  $('screenPlaceholder').style.display = 'block';
  $('roomInfo').innerText = '';
  $('messages').innerHTML = '<div style="align-self: center; background: none; color: #888;">대화 내용이 여기에 표시됩니다.</div>';

  $('createBtn').disabled = false;
  $('joinBtn').disabled = false;
  $('joinInput').disabled = false;
  $('leaveBtn').style.display = 'none';

  roomId = null;
  myRole = 'Guest';
  isSharingScreen = false;
  streamTypes.clear();
  remoteStreams.clear();
}

// Fullscreen Toggle
$('fullscreenBtn').onclick = () => {
  const elem = $('main-screen') || document.querySelector('.main-screen');
  if (!document.fullscreenElement) {
    elem.requestFullscreen().catch(err => {
      console.error(`Error attempting to enable fullscreen: ${err.message}`);
    });
  } else {
    document.exitFullscreen();
  }
};

// Update fullscreen button visibility based on screen share state
function updateFullscreenBtn() {
  const screenVideo = $('screenVideo');
  const btn = $('fullscreenBtn');
  if (screenVideo.style.display !== 'none') {
    btn.style.display = 'block';
  } else {
    btn.style.display = 'none';
  }
}

// get user media
$('startCamBtn').onclick = async () => {
  if (localStream) {
    // Toggle Camera
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      $('startCamBtn').innerText = videoTrack.enabled ? '📷 카메라 끄기' : '📷 카메라 켜기';
    }
    return;
  }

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
    $('startCamBtn').innerText = '📷 카메라 끄기';

    // Send stream info
    sendSignal(null, { type: 'stream-info', streamId: localStream.id, contentType: 'camera' });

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

    // Show screen share in local video (optional, maybe in main area?)
    // For now, let's show it in the main area for the sender too
    // Update: User wants text indication instead of mirror (avoids infinity mirror)
    isSharingScreen = true;
    $('screenVideo').style.display = 'none';
    $('screenPlaceholder').innerText = '화면 공유 중입니다...';
    $('screenPlaceholder').style.display = 'block';
    updateFullscreenBtn();

    // Send stream info
    sendSignal(null, { type: 'stream-info', streamId: screenStream.id, contentType: 'screen' });

    if (!pc) {
      console.log('Creating PC for screen share');
      createPeerConnection();
    }

    // Add track as a NEW track (separate stream)
    console.log('Adding screen track as separate stream');
    const sender = pc.addTrack(screenTrack, screenStream);

    // When screen sharing stops
    screenTrack.onended = async () => {
      console.log('Screen share ended');
      isSharingScreen = false;
      $('screenVideo').srcObject = null;
      $('screenVideo').style.display = 'none';
      $('screenPlaceholder').innerText = '화면 공유 대기 중...';
      $('screenPlaceholder').style.display = 'block';
      updateFullscreenBtn();

      // Remove track from PC
      try {
        pc.removeTrack(sender);
      } catch (e) { console.warn(e); }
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
    const msg = { text, role: myRole };
    dataChannel.send(JSON.stringify(msg));
    appendMessage(`${text}`, true, myRole);
    input.value = '';
  } else {
    alert('채팅 연결이 되어있지 않습니다.');
  }
}

function appendMessage(msg, isMe = false, role = '') {
  const el = document.createElement('div');
  const roleLabel = role ? `[${role}] ` : '';
  el.innerText = `${roleLabel}${msg}`;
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
    try {
      const data = JSON.parse(e.data);
      if (data.text && data.role) {
        appendMessage(data.text, false, data.role);
      } else {
        appendMessage(e.data, false);
      }
    } catch (err) {
      appendMessage(`Peer: ${e.data}`, false);
    }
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
    const stream = event.streams && event.streams[0];
    if (!stream) return;

    remoteStreams.set(stream.id, stream);
    updateRemoteVideos();

    stream.onremovetrack = () => {
      // Wait a bit to see if stream is really gone or just track removed
      setTimeout(() => {
        if (stream.getTracks().length === 0) {
          remoteStreams.delete(stream.id);
          updateRemoteVideos();
        }
      }, 100);
    };
  };

  pc.ondatachannel = (ev) => {
    const ch = ev.channel;
    if (ch.label === 'chat') {
      console.log('Received remote data channel "chat"');
      dataChannel = ch;
      ch.onmessage = (e) => {
        try {
          const data = JSON.parse(e.data);
          if (data.text && data.role) {
            appendMessage(data.text, false, data.role);
          } else {
            appendMessage(e.data, false);
          }
        } catch (err) {
          appendMessage(e.data, false);
        }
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
    } else if (signal.type === 'stream-info') {
      console.log('Received stream info:', signal.streamId, signal.contentType);
      streamTypes.set(signal.streamId, signal.contentType);
      updateRemoteVideos();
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
  streamTypes.clear();
  remoteStreams.clear();
}

function updateRemoteVideos() {
  const remoteVideo = $('remoteVideo');
  const screenVideo = $('screenVideo');
  const screenPlaceholder = $('screenPlaceholder');

  let cameraStream = null;
  let screenStream = null;

  // Assign streams based on metadata
  remoteStreams.forEach((stream, id) => {
    const type = streamTypes.get(id);
    if (type === 'screen') {
      screenStream = stream;
    } else if (type === 'camera') {
      cameraStream = stream;
    } else {
      // Fallback if no metadata yet: 
      // If we have a screen stream already, this is camera.
      // If we have a camera stream already, this is screen.
      // If neither, assume camera first?
      if (!cameraStream) cameraStream = stream;
      else if (!screenStream) screenStream = stream;
    }
  });

  // Update DOM
  if (cameraStream) {
    if (remoteVideo.srcObject !== cameraStream) {
      remoteVideo.srcObject = cameraStream;
    }
  } else {
    remoteVideo.srcObject = null;
  }

  // If I am sharing screen, don't overwrite my status text with remote screen logic
  if (isSharingScreen) return;

  if (screenStream) {
    if (screenVideo.srcObject !== screenStream) {
      screenVideo.srcObject = screenStream;
      screenVideo.style.display = 'block';
      $('screenPlaceholder').style.display = 'none';
    }
  } else {
    screenVideo.srcObject = null;
    screenVideo.style.display = 'none';
    $('screenPlaceholder').innerText = '화면 공유 대기 중...';
    $('screenPlaceholder').style.display = 'block';
  }
  updateFullscreenBtn();
}
