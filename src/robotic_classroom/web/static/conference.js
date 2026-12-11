(() => {
  'use strict';
  const Z = window.Zee, video = Z.$('remoteVideo'), connect = Z.$('connect'), disconnect = Z.$('disconnect'), mic = Z.$('sendMic');
  const camera = Z.$('sendCamera'), preview = Z.$('localPreview');
  const roomAudio = Z.$('receiveRoomAudio');
  roomAudio.onchange = () => {
    video.muted = !roomAudio.checked;
    Z.text('roomAudioHint', roomAudio.checked
      ? 'Room sound is on. Use headphones when testing near the robot or another participant.'
      : 'Room sound is muted on this device. Video and microphone sharing are unchanged.');
  };
  let current = null, generation = 0;
  const micAvailable = () => Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia);
  if (!micAvailable()) {
    mic.disabled = true;
    camera.disabled = true;
    Z.text('micHint', 'Sending your microphone needs trusted HTTPS and browser permission. You can still receive robot audio.');
  }
  function status(message, state = 'idle') {
    Z.text('status', message); Z.text('connectionState', Z.human(state));
    Z.badge('sessionBadge', state === 'connected' ? 'Connected' : state === 'connecting' ? 'Connecting' : state === 'failed' ? 'Connection issue' : 'Not connected',
      state === 'connected' ? 'success' : state === 'failed' ? 'warning' : 'neutral');
  }
  function buttons(active) {
    const busy = active && current?.peer.connectionState !== 'connected';
    connect.disabled = active; disconnect.disabled = !active; mic.disabled = busy || !micAvailable();
    camera.disabled = busy || !micAvailable();
    Z.text('connect', active ? 'Connecting…' : 'Connect');
  }
  function waitForIce(peer) {
    if (peer.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise(resolve => {
      const done = () => { clearTimeout(timer); peer.removeEventListener('icegatheringstatechange', check); resolve(); };
      const check = () => { if (peer.iceGatheringState === 'complete' || peer.signalingState === 'closed') done(); };
      const timer = setTimeout(done, 5500); peer.addEventListener('icegatheringstatechange', check);
    });
  }
  async function closeResources(session, keepalive = false) {
    if (!session) return;
    clearTimeout(session.connectionTimer);
    session.cancelled = true; session.localStream?.getTracks().forEach(track => track.stop());
    if (preview.srcObject === session.localStream) {
      preview.srcObject = null; preview.hidden = true; Z.text('localCameraState', 'Off');
    }
    if (Z.sessionId === session.id) Z.sessionId = null;
    session.peer.ontrack = null; session.peer.onconnectionstatechange = null; session.peer.close();
    if (session.id) {
      const id = session.id; session.id = null;
      await Z.api(`/api/conference/sessions/${encodeURIComponent(id)}`, {
        method: 'DELETE', headers: session.headers, keepalive,
      }).catch(() => {});
    }
  }
  const mediaConstraints = kind => ({
    audio: kind === 'audio' ? {echoCancellation: true, noiseSuppression: true, autoGainControl: true} : false,
    video: kind === 'video' ? {facingMode: 'user', width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 10, max: 15}} : false,
  });
  function mediaError(error) {
    if (error.name === 'NotAllowedError') return 'Permission was denied. Allow camera or microphone access in this browser’s site settings, then try the switch again.';
    if (error.name === 'NotFoundError') return 'No camera or microphone was found on this device.';
    if (error.name === 'NotReadableError') return 'The camera or microphone is busy. Close other apps using it, then try again.';
    return error.message;
  }
  function captureMedia(constraints) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        reject(new Error('Camera or microphone permission is still pending. Allow access in your browser’s site settings, then try the switch again.'));
      }, 25000);
      navigator.mediaDevices.getUserMedia(constraints).then(stream => {
        if (settled) { stream.getTracks().forEach(track => track.stop()); return; }
        settled = true; clearTimeout(timer); resolve(stream);
      }, error => {
        if (settled) return;
        settled = true; clearTimeout(timer); reject(error);
      });
    });
  }
  async function changeSharing(kind, toggle) {
    const session = current;
    if (!session || session.peer.connectionState !== 'connected') return;
    const operation = session.mediaOperations[kind] = (session.mediaOperations[kind] || 0) + 1;
    const stale = () => current !== session || session.cancelled || session.mediaOperations[kind] !== operation;
    let captured = null;
    try {
      const previous = session.localStream.getTracks().find(track => track.kind === kind);
      if (toggle.checked) {
        const hint = `Waiting for ${kind === 'video' ? 'camera' : 'microphone'} permission. Allow access when your browser asks. Switch off to cancel.`;
        status(hint, 'connected');
        if (kind === 'video') { Z.text('cameraHint', hint); Z.text('localCameraState', 'Waiting for permission'); }
        captured = await captureMedia(mediaConstraints(kind));
        if (stale()) { captured.getTracks().forEach(track => track.stop()); return; }
        const track = captured.getTracks().find(track => track.kind === kind);
        if (!track) throw new Error('The device did not provide the requested media.');
        await session.senders[kind].replaceTrack(track);
        if (stale()) { captured.getTracks().forEach(item => item.stop()); return; }
        session.localStream.addTrack(track);
      } else await session.senders[kind].replaceTrack(null);
      if (previous) { session.localStream.removeTrack(previous); previous.stop(); }
      if (kind === 'video') {
        preview.srcObject = toggle.checked ? session.localStream : null;
        preview.hidden = !toggle.checked;
        if (toggle.checked) preview.play().catch(() => {});
        Z.text('localCameraState', toggle.checked ? 'Sharing with the room' : 'Off');
        Z.text('cameraHint', toggle.checked ? 'Your camera is sharing. Switch off to stop.' : 'Camera is off. Switch on to share.');
      } else Z.text('localMicState', toggle.checked ? 'Sending' : 'Off');
      status(toggle.checked ? `${kind === 'video' ? 'Camera' : 'Microphone'} sharing enabled.` : `${kind === 'video' ? 'Camera' : 'Microphone'} sharing stopped.`, 'connected');
    } catch (error) {
      captured?.getTracks().forEach(track => track.stop());
      if (stale()) return;
      toggle.checked = session.localStream.getTracks().some(track => track.kind === kind);
      if (kind === 'video') {
        Z.text('localCameraState', toggle.checked ? 'Sharing with the room' : 'Off');
        Z.text('cameraHint', mediaError(error));
      }
      status(mediaError(error), 'connected');
    } finally { if (current === session) toggle.disabled = !micAvailable(); }
  }
  mic.onchange = () => changeSharing('audio', mic);
  camera.onchange = () => changeSharing('video', camera);
  function candidateSummary(sdp) {
    const candidates = (sdp || '').split(/\r?\n/).filter(line => line.startsWith('a=candidate:'));
    return {count: candidates.length, mdns: candidates.filter(line => /\.local\s/.test(line)).length};
  }
  function connectionFailureMessage(session) {
    const local = session.localCandidates;
    if (local?.count && local.mdns === local.count && !session.hasIceServers) {
      return 'The browser supplied only private .local network names, and no media route connected. The network may block local name discovery. Try Chrome or Edge on the same network; a TURN relay may be needed.';
    }
    return 'No working media route connected. Check whether the network permits WebRTC traffic between this computer and the Pi. A TURN relay may be needed. The page and access token are working.';
  }
  async function failSession(session, message) {
    if (current !== session || session.cancelled) return;
    generation++; current = null;
    video.srcObject = null; video.hidden = true; Z.$('sessionEmpty').hidden = false;
    buttons(false); Z.text('videoState', 'Connection failed'); Z.text('roomAudioState', 'Connection failed');
    Z.text('localMicState', 'Off'); status(message, 'failed');
    await closeResources(session);
  }
  async function leave() {
    generation++; const session = current; current = null;
    video.srcObject = null; video.hidden = true; Z.$('sessionEmpty').hidden = false;
    buttons(false); Z.text('videoState', 'Waiting'); Z.text('roomAudioState', 'Waiting'); Z.text('localMicState', 'Off');
    await closeResources(session); status('Session closed. You can reconnect whenever you are ready.');
  }
  connect.onclick = async () => {
    if (current) return;
    const attempt = ++generation; buttons(true); Z.clearNotice(); status('Preparing your classroom connection…', 'connecting');
    let session = null;
    const check = () => { if (attempt !== generation || session?.cancelled) throw new Error('Connection cancelled.'); };
    try {
      const config = await Z.api('/api/conference/client-config'); check();
      if (config.backend === 'mock') throw new Error('This device uses simulated conferencing. Connect the real robot to start live media.');
      if (!config.running || !config.enabled) throw new Error('The conference service is unavailable. Check system readiness.');
      if (!window.RTCPeerConnection) throw new Error('This browser does not support WebRTC. Use a current Chrome, Edge or Firefox browser.');
      const peer = new RTCPeerConnection({iceServers: config.iceServers});
      session = {peer, id: null, localStream: new MediaStream(), cancelled: false, headers: Z.headers(), mediaOperations: {}, senders: {
        video: peer.addTransceiver('video', {direction: 'sendrecv'}).sender,
        audio: peer.addTransceiver('audio', {direction: 'sendrecv'}).sender,
      }}; current = session;
      session.connectionTimer = setTimeout(() => void failSession(session, connectionFailureMessage(session)), 30000);
      const remote = new MediaStream(); video.srcObject = remote;
      peer.ontrack = event => {
        if (current !== session || session.cancelled) return;
        if (!remote.getTracks().includes(event.track)) remote.addTrack(event.track);
        if (event.track.kind === 'video') { video.hidden = false; Z.$('sessionEmpty').hidden = true; Z.text('videoState', 'Receiving'); }
        if (event.track.kind === 'audio') Z.text('roomAudioState', 'Receiving');
        video.play().catch(() => status('Connected. Press play on the video to allow room audio.', peer.connectionState));
      };
      peer.onconnectionstatechange = () => {
        if (current !== session || session.cancelled) return;
        const state = peer.connectionState;
        status(state === 'connected' ? 'You are connected to the classroom.' : state === 'failed' ? 'The media connection failed. Leave and reconnect; check private network access if it persists.' : `Connection: ${Z.human(state)}.`, state);
        if (state === 'connected') { clearTimeout(session.connectionTimer); buttons(true); Z.text('connect', 'Connected'); }
        if (state === 'failed') void failSession(session, connectionFailureMessage(session));
      };
      if (mic.checked || camera.checked) {
        if (!micAvailable()) throw new Error('Camera and microphone sharing require trusted HTTPS and browser permission.');
        const stream = await captureMedia({
          audio: mic.checked ? {echoCancellation: true, noiseSuppression: true, autoGainControl: true} : false,
          video: camera.checked ? {facingMode: 'user', width: {ideal: 640}, height: {ideal: 480}, frameRate: {ideal: 10, max: 15}} : false,
        });
        if (attempt !== generation || session.cancelled) { stream.getTracks().forEach(track => track.stop()); check(); }
        session.localStream = stream;
        for (const track of stream.getTracks()) await session.senders[track.kind].replaceTrack(track);
        if (camera.checked) {
          preview.srcObject = stream; preview.hidden = false; preview.play().catch(() => {});
          Z.text('localCameraState', 'Sharing with the room');
        }
      }
      Z.text('localMicState', mic.checked ? 'Sending' : 'Off');
      check(); await peer.setLocalDescription(await peer.createOffer()); await waitForIce(peer); check();
      session.localCandidates = candidateSummary(peer.localDescription.sdp);
      session.hasIceServers = Boolean(config.iceServers?.length);
      Z.text('iceDetails', `${session.localCandidates.count} browser addresses (${session.localCandidates.mdns} private names); ${session.hasIceServers ? 'ICE servers configured' : 'direct connection only'}`);
      if (!session.localCandidates.count) {
        throw new Error('Your browser supplied no network addresses for the media connection. Try Chrome or Edge. If you want to send audio, enabling your microphone and granting permission may help Firefox expose a usable address. No media session was opened.');
      }
      const answer = await Z.api('/api/conference/offer', {method: 'POST', headers: session.headers,
        body: JSON.stringify({type: peer.localDescription.type, sdp: peer.localDescription.sdp}), timeout: 20000});
      session.id = answer.session_id;
      Z.sessionId = session.id;
      if (attempt !== generation || session.cancelled) { await closeResources(session); check(); }
      await peer.setRemoteDescription({type: answer.type, sdp: answer.sdp}); check();
      const serverCandidates = candidateSummary(answer.sdp);
      Z.text('iceDetails', `${session.localCandidates.count} browser / ${serverCandidates.count} robot addresses; ${session.localCandidates.mdns} private browser names; ${session.hasIceServers ? 'ICE servers configured' : 'direct connection only'}`);
      status('Connecting media to the classroom…', peer.connectionState);
      clearTimeout(session.connectionTimer);
      if (peer.connectionState !== 'connected') {
        session.connectionTimer = setTimeout(() => {
          if (peer.connectionState !== 'connected') void failSession(session, connectionFailureMessage(session));
        }, 30000);
      }
      if (!config.publish_audio) Z.text('roomAudioState', 'Disabled on device');
    } catch (error) {
      await closeResources(session);
      if (attempt !== generation) return;
      current = null; video.srcObject = null; video.hidden = true; Z.$('sessionEmpty').hidden = false;
      buttons(false); Z.text('localMicState', 'Off'); status(mediaError(error), 'failed');
      if (error.status === 401) Z.errorNotice(error);
    }
  };
  disconnect.onclick = leave;
  Z.$('fullscreen').onclick = async () => {
    try { if (video.hidden) return; if (document.fullscreenElement) await document.exitFullscreen(); else await video.requestFullscreen(); }
    catch (_) { status('Full screen is unavailable in this browser view. Open the app in a full browser.'); }
  };
  window.addEventListener('pagehide', () => {
    generation++; const session = current; current = null; void closeResources(session, true);
  });
})();
