"""Run the browser controller against synthetic DOM/RTC objects with Node."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "src/robotic_classroom/web/static/conference.js"
HARNESS = r"""
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const nodes = new Map();
const mode = process.argv[2];
let stopped = 0, requested, resolveCapture;
const cameraTrack = {kind:'video', stop:() => stopped++};
const micTrack = {kind:'audio', stop:() => stopped++};
const tracks = [];
const stream = {getTracks:() => tracks.slice(), addTrack:track => tracks.push(track),
  removeTrack:track => tracks.splice(tracks.indexOf(track), 1)};
function node(id) {
  if (!nodes.has(id)) nodes.set(id, {textContent:'', disabled:false, hidden:false, checked:false});
  return nodes.get(id);
}
const timers = new Map(); let timerId = 0;
globalThis.setTimeout = fn => { timers.set(++timerId, fn); return timerId; };
globalThis.clearTimeout = id => timers.delete(id);
globalThis.window = globalThis;
window.isSecureContext = true;
window.addEventListener = () => {};
node('localPreview').play = async () => {};
node('sendCamera').checked = mode.startsWith('camera');
Object.defineProperty(globalThis, 'navigator', {value: {
  userAgent:'Firefox/155.0', mediaDevices: {getUserMedia: async constraints => {
    requested = constraints;
    if (mode === 'live_pending' || mode === 'live_timeout') return new Promise(resolve => {resolveCapture = resolve;});
    if (mode === 'camera_denied') throw new Error('Camera permission denied');
    if (mode === 'camera') { tracks.push(cameraTrack); return stream; }
    if (mode === 'live_toggle' || mode === 'live_denied' || mode === 'leave_during_capture') {
      if (mode === 'live_denied') { const error = new Error('denied'); error.name = 'NotAllowedError'; throw error; }
      if (mode === 'leave_during_capture') await node('disconnect').onclick();
      return {getTracks:() => [constraints.video ? cameraTrack : micTrack]};
    }
    throw new Error('Unexpected microphone access');
  }},
}, configurable:true});
globalThis.MediaStream = class {
  constructor() { this.tracks = []; }
  getTracks() { return this.tracks.slice(); }
  addTrack(track) { this.tracks.push(track); }
  removeTrack(track) { this.tracks.splice(this.tracks.indexOf(track), 1); }
};
let peer, offers = 0, closes = [];
const senders = {};
globalThis.RTCPeerConnection = class {
  constructor() { peer = this; this.iceGatheringState = 'complete'; this.connectionState = 'new'; }
  addTransceiver(kind, options) {
    assert.equal(options.direction, 'sendrecv');
    const sender = {track:null, replaceTrack:async track => { sender.track = track; }};
    senders[kind] = sender;
    return {sender};
  }
  addTrack(track) { assert.equal(track, cameraTrack); }
  async createOffer() { return {type:'offer', sdp:process.argv[2] === 'no_candidates' ? 'v=0' : 'v=0\r\na=candidate:1 1 udp 100 192.0.2.1 5000 typ host\r\n'}; }
  async setLocalDescription(value) { this.localDescription = value; }
  async setRemoteDescription() { this.connectionState = 'connecting'; }
  close() { this.connectionState = 'closed'; this.closed = true; }
};
window.Zee = {
  $:node, text:(id,value) => {node(id).textContent = value;},
  human:value => value[0].toUpperCase()+value.slice(1), badge:()=>{},
  clearNotice:()=>{}, errorNotice:()=>{}, headers:()=>({}),
  api:async (path, options={}) => {
    if (path.endsWith('client-config')) return {backend:'aiortc',running:true,enabled:true,iceServers:[],publish_audio:true};
    if (path.endsWith('/offer')) return {session_id:'synthetic-session-'+(++offers),type:'answer',sdp:'synthetic-answer'};
    if (options.method === 'DELETE') { closes.push(path); return {}; }
    throw new Error('Unexpected API request');
  },
};
vm.runInThisContext(fs.readFileSync(process.argv[1], 'utf8'));
(async () => {
  node('receiveRoomAudio').checked = false;
  node('receiveRoomAudio').onchange();
  assert.equal(node('remoteVideo').muted, true);
  node('receiveRoomAudio').checked = true;
  node('receiveRoomAudio').onchange();
  assert.equal(node('remoteVideo').muted, false);
  await node('connect').onclick();
  if (mode === 'camera_denied') {
    assert.equal(offers, 0);
    assert.equal(peer.closed, true);
    assert.equal(node('connect').disabled, false);
    assert.match(node('status').textContent, /Camera permission denied/);
    return;
  }
  if (mode === 'camera') {
    assert.equal(requested.audio, false);
    assert.equal(requested.video.facingMode, 'user');
    assert.equal(node('localPreview').srcObject, stream);
    assert.equal(node('localCameraState').textContent, 'Sharing with the room');
    await node('disconnect').onclick();
    assert.equal(stopped, 1);
    assert.equal(node('localPreview').srcObject, null);
    assert.equal(node('localCameraState').textContent, 'Off');
    assert.equal(closes.length, 1);
    return;
  }
  if (process.argv[2] === 'no_candidates') {
    assert.equal(offers, 0);
    assert.equal(peer.closed, true);
    assert.equal(node('connect').disabled, false);
    assert.match(node('status').textContent, /no network addresses/);
    assert.match(node('iceDetails').textContent, /0 browser addresses/);
    return;
  }
  assert.equal(node('connect').disabled, true);
  if (['live_toggle', 'live_denied', 'leave_during_capture', 'live_pending', 'live_timeout'].includes(mode)) {
    peer.connectionState = 'connected'; peer.onconnectionstatechange();
    assert.equal(node('sendCamera').disabled, false);
    assert.equal(node('sendMic').disabled, false);
    node('sendCamera').checked = true;
    const sharing = node('sendCamera').onchange();
    if (mode === 'live_pending' || mode === 'live_timeout') {
      assert.equal(node('sendCamera').disabled, false);
      assert.match(node('cameraHint').textContent, /Waiting for camera permission/);
      if (mode === 'live_pending') {
        node('sendCamera').checked = false;
        await node('sendCamera').onchange();
      } else {
        assert.equal(timers.size, 1);
        [...timers.values()][0]();
        await sharing;
        assert.equal(node('sendCamera').checked, false);
        assert.match(node('cameraHint').textContent, /permission is still pending/);
      }
      resolveCapture({getTracks:() => [cameraTrack]});
      await sharing;
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(stopped, 1);
      assert.equal(senders.video.track, null);
      assert.equal(node('sendCamera').disabled, false);
      await node('disconnect').onclick();
      return;
    }
    await sharing;
    if (mode === 'leave_during_capture') {
      assert.equal(stopped, 1);
      assert.equal(senders.video.track, null);
      return;
    }
    if (mode === 'live_denied') {
      assert.equal(node('sendCamera').checked, false);
      assert.equal(peer.connectionState, 'connected');
      assert.match(node('status').textContent, /Permission was denied/);
      return;
    }
    assert.equal(senders.video.track, cameraTrack);
    node('sendMic').checked = true;
    await node('sendMic').onchange();
    assert.equal(senders.audio.track, micTrack);
    assert.equal(node('localMicState').textContent, 'Sending');
    assert.equal(offers, 1);
    node('sendCamera').checked = false;
    await node('sendCamera').onchange();
    assert.equal(senders.video.track, null);
    assert.equal(senders.audio.track, micTrack);
    assert.equal(node('localPreview').hidden, true);
    await node('disconnect').onclick();
    assert.equal(stopped, 2);
    return;
  }
  if (process.argv[2] === 'failed') {
    peer.connectionState = 'failed'; peer.onconnectionstatechange();
  } else {
    assert.equal(timers.size, 1); [...timers.values()][0]();
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peer.closed, true);
  assert.equal(timers.size, 0);
  assert.equal(node('connect').disabled, false);
  assert.equal(node('connect').textContent, 'Connect');
  assert.equal(node('disconnect').disabled, true);
  assert.equal(node('localMicState').textContent, 'Off');
  assert.equal(node('videoState').textContent, 'Connection failed');
  assert.match(node('status').textContent, /No working media route/);
  assert.equal(closes.length, 1);
  await node('connect').onclick();
  assert.equal(offers, 2);
  await node('disconnect').onclick();
  assert.equal(closes.length, 2);
})().catch(error => {console.error(error); process.exitCode = 1;});
"""


@pytest.mark.parametrize("failure", ["failed", "timeout", "no_candidates", "camera", "camera_denied",
                                    "live_toggle", "live_denied", "leave_during_capture",
                                    "live_pending", "live_timeout"])
def test_failed_media_releases_session_and_allows_retry(failure):
    node = os.environ.get("ZEE_TEST_NODE") or shutil.which("node")
    if not node:
        pytest.skip("Node is needed for JavaScript controller verification")
    result = subprocess.run([node, "-e", HARNESS, str(SCRIPT), failure],
                            check=False, text=True, capture_output=True, timeout=10)
    assert result.returncode == 0, result.stderr
