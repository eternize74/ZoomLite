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

// Speech Recognition
let recognition = null;
let isSTTEnabled = false;
let lastTranscriptId = 0;
let transcripts = []; // 전사 내용 저장 (회의록 생성용)

// Connection state tracking
let dataChannelState = 'closed'; // 'closed' | 'open'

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
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
    // Example TURN (replace with your TURN): 
    // { urls: 'turn:your.turn.server:3478', username: 'user', credential: 'pass' }
  ]
};

const $ = id => document.getElementById(id);

function updateConnectionStatus() {
  const indicator = $('connectionStatus');
  if (!indicator) return;

  if (pc && pc.connectionState === 'connected' && dataChannelState === 'open') {
    indicator.innerText = '🟢 연결됨';
    indicator.className = 'status-connected';
  } else if (pc && (pc.connectionState === 'connecting' || pc.connectionState === 'new')) {
    indicator.innerText = '🟡 연결 중...';
    indicator.className = 'status-connecting';
  } else {
    indicator.innerText = '🔴 연결 안 됨';
    indicator.className = 'status-disconnected';
  }
}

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
    // 호스트는 회의록 생성 버튼 표시
    $('generateMinutesBtn').style.display = 'inline-block';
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
    appendConversationItem('Peer left', 'chat', false, true);
    cleanupPeer();
  } else if (type === 'error') {
    appendConversationItem(payload.message, 'chat', false, true);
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

  // 대화창 초기화
  const container = $('conversationContainer');
  container.innerHTML = '<div class="placeholder-text">대화 및 자막 내용이 여기에 표시됩니다.</div>';

  $('createBtn').disabled = false;
  $('joinBtn').disabled = false;
  $('joinInput').disabled = false;
  $('leaveBtn').style.display = 'none';

  roomId = null;
  myRole = 'Guest';
  isSharingScreen = false;
  streamTypes.clear();
  remoteStreams.clear();
  transcripts = []; // 전사 내용 초기화

  // 회의록 생성 버튼 숨김
  $('generateMinutesBtn').style.display = 'none';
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
    appendConversationItem("mediaDevices API not supported in this browser/environment", 'chat', true, true);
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
    appendConversationItem('카메라/마이크 접근 실패', 'chat', true, true);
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
    appendConversationItem('화면 공유 실패 또는 취소됨', 'chat', true, true);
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

  if (!dataChannel) {
    alert('데이터 채널이 생성되지 않았습니다. 잠시 후 다시 시도해주세요.');
    return;
  }

  if (dataChannel.readyState !== 'open') {
    alert(`채팅 연결이 되어있지 않습니다. 상태: ${dataChannel.readyState}`);
    console.warn('DataChannel state:', dataChannel.readyState);
    return;
  }

  try {
    const msg = { text, role: myRole };
    dataChannel.send(JSON.stringify(msg));

    // 통합 대화창에 추가
    appendConversationItem(text, 'chat', true, true);

    input.value = '';
  } catch (error) {
    console.error('Failed to send chat:', error);
    alert('메시지 전송 실패: ' + error.message);
  }
}

$('fileInput').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  sendFile(file);
};

// Helper function to setup data channel event handlers
function setupDataChannel(channel, label) {
  channel.onopen = () => {
    console.log(`${label} channel opened`);
    if (label === 'chat') {
      dataChannelState = 'open';
      updateConnectionStatus();
    }
  };

  channel.onclose = () => {
    console.log(`${label} channel closed`);
    if (label === 'chat') {
      dataChannelState = 'closed';
      updateConnectionStatus();
    }
  };

  channel.onerror = (err) => {
    console.error(`${label} channel error:`, err);
  };

  // Set message handler for chat channel
  if (label === 'chat') {
    channel.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (data.type === 'transcript') {
          // STT message
          appendConversationItem(data.text, 'stt', false, true);
        } else if (data.text && data.role) {
          // Chat message
          appendConversationItem(data.text, 'chat', false, true);
        } else {
          // Fallback
          appendConversationItem(e.data, 'chat', false, true);
        }
      } catch (err) {
        appendConversationItem(e.data, 'chat', false, true);
      }
    };
  }
}

// STT Toggle
$('toggleSTTBtn').onclick = () => {
  if (isSTTEnabled) {
    stopSTT();
  } else {
    startSTT();
  }
};

function startSTT() {
  // Check browser support
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    alert('이 브라우저는 음성 인식을 지원하지 않습니다. Chrome 또는 Edge를 사용해주세요.');
    return;
  }

  recognition = new SpeechRecognition();
  recognition.lang = 'ko-KR';
  recognition.continuous = true;
  recognition.interimResults = true;

  recognition.onresult = (event) => {
    const result = event.results[event.results.length - 1];
    const transcript = result[0].transcript;
    const isFinal = result.isFinal;

    // Display locally
    appendTranscript(transcript, true, isFinal);

    // Send to remote peer if final
    if (isFinal && dataChannel && dataChannel.readyState === 'open') {
      dataChannel.send(JSON.stringify({
        type: 'transcript',
        text: transcript,
        role: myRole
      }));
    }
  };

  recognition.onerror = (event) => {
    console.error('Speech recognition error:', event.error);
    if (event.error === 'no-speech') {
      // Just continue, this is normal
      return;
    }
    if (event.error === 'not-allowed') {
      alert('마이크 권한이 필요합니다. 브라우저 설정에서 마이크 권한을 허용해주세요.');
      stopSTT();
    }
  };

  recognition.onend = () => {
    // Auto-restart if still enabled
    if (isSTTEnabled) {
      try {
        recognition.start();
      } catch (e) {
        console.warn('Failed to restart recognition:', e);
      }
    }
  };

  try {
    recognition.start();
    isSTTEnabled = true;
    $('toggleSTTBtn').innerText = '🎤 자막 끄기';
    // $('transcriptContainer') removed, conversationContainer is always visible or managed elsewhere
  } catch (e) {
    console.error('Failed to start recognition:', e);
    alert('음성 인식을 시작할 수 없습니다: ' + e.message);
  }
}

function stopSTT() {
  if (recognition) {
    recognition.stop();
    recognition = null;
  }
  isSTTEnabled = false;
  $('toggleSTTBtn').innerText = '🎤 자막 켜기';
}

// Helper to generate unique IDs
function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).substr(2);
}

/**
 * 대화 내용 추가 (STT 또는 채팅)
 * @param {string} text - 대화 내용
 * @param {string} type - 'stt' | 'chat'
 * @param {boolean} isLocal - 본인 여부
 * @param {boolean} isFinal - STT 최종 결과 여부 (채팅은 항상 true)
 */
function appendConversationItem(text, type, isLocal = true, isFinal = true) {
  const container = $('conversationContainer');
  const placeholder = container.querySelector('.placeholder-text');
  if (placeholder) placeholder.style.display = 'none';

  // 1. Interim STT 처리 (기존 항목 업데이트)
  if (type === 'stt' && !isFinal && isLocal) {
    const lastItem = container.lastElementChild;
    if (lastItem && lastItem.dataset.type === 'stt' && lastItem.dataset.interim === 'true' && lastItem.classList.contains('local')) {
      const contentDiv = lastItem.querySelector('.content');
      contentDiv.innerText = text;
      return;
    }
  }

  // 2. 새로운 항목 생성
  const item = document.createElement('div');
  item.className = `conversation-item ${type} ${isLocal ? 'local' : 'remote'}`;
  item.dataset.type = type;
  item.dataset.interim = !isFinal;

  if (isFinal) {
    const id = generateId();
    item.dataset.id = id;

    // 데이터 저장
    transcripts.push({
      id: id,
      type: type, // 'stt' or 'chat'
      speaker: isLocal ? myRole : (myRole === 'Host' ? 'Guest' : 'Host'),
      text: text,
      timestamp: Date.now()
    });
  }

  // 3. 내부 요소 구성
  const header = document.createElement('span');
  header.className = 'header';
  const speakerName = isLocal ? '나' : (myRole === 'Host' ? 'Guest' : 'Host');
  header.innerText = `${speakerName} (${type === 'stt' ? '자막' : '채팅'}):`;

  const content = document.createElement('div');
  content.className = `content ${!isFinal ? 'interim' : ''}`;
  content.innerText = text;

  // 최종 결과만 편집 가능
  if (isFinal) {
    content.contentEditable = true;

    // 편집 이벤트 리스너: 내용 수정 시 데이터 업데이트
    content.addEventListener('blur', (e) => {
      const newText = e.target.innerText.trim();
      const itemId = item.dataset.id;

      // 데이터 배열 업데이트
      const dataIndex = transcripts.findIndex(t => t.id === itemId);
      if (dataIndex !== -1) {
        if (newText) {
          transcripts[dataIndex].text = newText;
          console.log(`[수정됨] ID: ${itemId}, Text: ${newText}`);
        } else {
          // 내용이 비어있으면 삭제할지 고민, 일단 유지
          // transcripts.splice(dataIndex, 1);
          // item.remove();
        }
      }
    });

    // 엔터키 입력 시 줄바꿈 대신 포커스 아웃 (선택사항)
    content.addEventListener('keydown', (e) => {
      // Shift+Enter는 줄바꿈 허용, Enter는 편집 종료
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        content.blur();
      }
    });
  }

  item.appendChild(header);
  item.appendChild(content);
  container.appendChild(item);

  // 4. 스크롤 하단 이동
  container.scrollTop = container.scrollHeight;

  // 5. STT Interim 정리 (이전의 interim 항목 있다면 제거)
  if (type === 'stt' && isFinal && isLocal) {
    const items = container.querySelectorAll('.conversation-item.stt.local[data-interim="true"]');
    items.forEach(el => {
      if (el !== item) el.remove();
    });
  }
}

// 하위 호환성을 위해 기존 함수명을 유지하되 새 로직으로 연결
function appendTranscript(text, isLocal = true, isFinal = true) {
  appendConversationItem(text, 'stt', isLocal, isFinal);
}

/* ---- WebRTC ---- */

function createPeerConnection() {
  pc = new RTCPeerConnection(RTC_CONFIG);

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

  // Connection state monitoring
  pc.onconnectionstatechange = () => {
    console.log('Connection state:', pc.connectionState);
    updateConnectionStatus();

    if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
      console.warn('Connection failed or disconnected');
    }
  };

  pc.oniceconnectionstatechange = () => {
    console.log('ICE connection state:', pc.iceConnectionState);
  };

  // data channel for chat
  dataChannel = pc.createDataChannel('chat');
  setupDataChannel(dataChannel, 'chat');

  // reliable file channel
  fileChannel = pc.createDataChannel('file');
  fileChannel.binaryType = 'arraybuffer';
  setupDataChannel(fileChannel, 'file');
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
    console.log('Received remote data channel:', ch.label);

    if (ch.label === 'chat') {
      dataChannel = ch;
      setupDataChannel(ch, 'chat');
    } else if (ch.label === 'file') {
      fileChannel = ch;
      ch.binaryType = 'arraybuffer';
      setupDataChannel(ch, 'file');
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

/* ---- 회의록 생성 ---- */

/**
 * 회의록 생성 버튼 클릭 핸들러
 * 호스트만 사용 가능, STT 전사 내용을 서버로 전송하여 회의록 생성
 */
async function generateMeetingMinutes() {
  // 권한 확인
  if (myRole !== 'Host') {
    alert('회의록 생성은 호스트만 사용할 수 있습니다.');
    return;
  }

  // 회의실 확인
  if (!roomId) {
    alert('회의에 참가한 후 사용해주세요.');
    return;
  }

  // 전사 내용 확인
  if (transcripts.length === 0) {
    alert('전사 내용이 없습니다.\nSTT 기능을 활성화하고 대화를 진행한 후 다시 시도해주세요.');
    return;
  }

  const btn = $('generateMinutesBtn');
  const originalText = btn.innerText;

  try {
    // 로딩 상태
    btn.disabled = true;
    btn.innerText = '⏳ 회의록 생성 중...';

    console.log(`[회의록] 생성 요청 - Room: ${roomId}, Transcripts: ${transcripts.length}개`);

    // 서버에 회의록 생성 요청
    const response = await fetch('/api/generate-minutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        roomId: roomId,
        transcripts: transcripts
      })
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.error || '회의록 생성 실패');
    }

    console.log('[회의록] 생성 완료');

    // 회의록 모달로 표시
    showMinutesModal(data.minutes, roomId);

    // alert('회의록이 생성되었습니다!');
  } catch (error) {
    console.error('[회의록] 생성 실패:', error);
    alert(`회의록 생성 실패:\n${error.message}`);
  } finally {
    // 버튼 복원
    btn.disabled = false;
    btn.innerText = originalText;
  }
}

/**
 * 회의록을 모달 창에 표시
 * @param {string} minutes - 회의록 내용
 * @param {string} roomId - 회의실 ID
 */
function showMinutesModal(minutes, roomId) {
  const modal = $('minutesModal');
  const textarea = $('minutesTextarea');

  // 회의록 내용 설정
  textarea.value = minutes;

  // 모달 표시
  modal.style.display = 'block';

  // roomId 저장 (저장 시 사용)
  modal.dataset.roomId = roomId;

  console.log('[회의록] 모달 표시');
}

/**
 * 회의록 저장 (서버를 통한 다운로드)
 */
async function saveMinutes() {
  const modal = $('minutesModal');
  const textarea = $('minutesTextarea');
  const roomId = modal.dataset.roomId;
  const minutes = textarea.value;

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const timeStr = now.toTimeString().slice(0, 5).replace(':', '-'); // HH-MM
  const filename = `회의록_${roomId}_${dateStr}_${timeStr}.md`;

  try {
    console.log('[회의록] 서버를 통한 다운로드 시작...');

    // 서버에 다운로드 요청
    const response = await fetch('/api/download-minutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        minutes: minutes,
        filename: filename
      })
    });

    if (!response.ok) {
      throw new Error('서버 다운로드 실패');
    }

    // Blob으로 받아서 다운로드
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = filename;

    document.body.appendChild(a);
    a.click();

    setTimeout(() => {
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    }, 100);

    console.log(`[회의록] 다운로드 완료: ${filename}`);
    alert(`회의록이 다운로드되었습니다!\n파일명: ${filename}\n\n다운로드 폴더를 확인해주세요.`);

    closeMinutesModal();
  } catch (error) {
    console.error('[회의록] 다운로드 실패:', error);
    alert(`다운로드 실패: ${error.message}\n\n"📋 복사" 버튼을 사용해주세요.`);
  }
}

/**
 * 모달 닫기
 */
function closeMinutesModal() {
  const modal = $('minutesModal');
  modal.style.display = 'none';
  console.log('[회의록] 모달 닫기');
}

/**
 * 클립보드에 텍스트 복사
 * @param {string} text - 복사할 텍스트
 * @param {string} filename - 파일명 (안내용)
 */
function copyToClipboard(text, filename) {
  navigator.clipboard.writeText(text)
    .then(() => {
      alert(`회의록이 클립보드에 복사되었습니다!\n\n메모장을 열고 붙여넣기(Ctrl+V)한 후\n"${filename}" 이름으로 저장하세요.`);
      closeMinutesModal();
    })
    .catch(err => {
      console.error('[클립보드] 복사 실패:', err);
      alert('클립보드 복사 실패. 텍스트를 직접 선택하여 복사해주세요.');
    });
}

// 회의록 생성 버튼 이벤트 리스너 (DOMContentLoaded 후 등록)
document.addEventListener('DOMContentLoaded', () => {
  const btn = $('generateMinutesBtn');
  if (btn) {
    btn.onclick = generateMeetingMinutes;
  }

  // 모달 버튼 이벤트 리스너
  const saveBtn = $('saveMinutesBtn');
  const copyBtn = $('copyMinutesBtn');
  const cancelBtn = $('cancelMinutesBtn');
  const closeBtn = $('closeModal');
  const modal = $('minutesModal');

  if (saveBtn) {
    saveBtn.onclick = saveMinutes;
  }

  if (copyBtn) {
    copyBtn.onclick = () => {
      const textarea = $('minutesTextarea');
      const roomId = modal.dataset.roomId;
      const now = new Date();
      const dateStr = now.toISOString().slice(0, 10);
      const timeStr = now.toTimeString().slice(0, 5).replace(':', '-');
      const filename = `회의록_${roomId}_${dateStr}_${timeStr}.md`;
      copyToClipboard(textarea.value, filename);
    };
  }

  if (cancelBtn) {
    cancelBtn.onclick = closeMinutesModal;
  }

  if (closeBtn) {
    closeBtn.onclick = closeMinutesModal;
  }

  // 모달 외부 클릭 시 닫기
  if (modal) {
    modal.onclick = (e) => {
      if (e.target === modal) {
        closeMinutesModal();
      }
    };
  }
});

