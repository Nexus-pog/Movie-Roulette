(function initRealtimeModule(global) {
  'use strict';

  global.CR = global.CR || {};
  if (global.CR.realtime && typeof global.CR.realtime.createRoomRealtimeClient === 'function') {
    return;
  }

  const HEARTBEAT_INTERVAL_MS = 25000;
  const RECONNECT_BASE_MS = 1000;
  const RECONNECT_MAX_MS = 15000;
  const SYSTEM_EVENTS = new Set([
    'phx_reply',
    'phx_error',
    'phx_close',
    'presence_state',
    'presence_diff',
    'presence',
    'heartbeat',
    'system',
    'postgres_changes',
    'access_token',
  ]);

  function normalizeTopic(rawTopic) {
    const clean = typeof rawTopic === 'string' ? rawTopic.trim() : '';
    if (!clean) return '';
    return clean.startsWith('realtime:') ? clean : `realtime:${clean}`;
  }

  function extractMetas(entry) {
    if (!entry || typeof entry !== 'object') return [];
    if (Array.isArray(entry.metas)) {
      return entry.metas.filter((meta) => meta && typeof meta === 'object');
    }
    return [entry];
  }

  /**
   * Create a Phoenix Channels vsn=1.0.0 WebSocket client for Supabase Realtime Broadcast and Presence.
   * @param {object} options
   */
  function createRoomRealtimeClient({
    wsUrl,
    apiKey,
    topic,
    userKey,
    meta = {},
    WebSocketImpl,
    onBroadcast,
    onPresence,
    onStatusChange,
  } = {}) {
    const cleanWsUrl = typeof wsUrl === 'string' ? wsUrl.trim() : '';
    const cleanApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const rawTopic = typeof topic === 'string' ? topic.trim() : '';
    const fullTopic = normalizeTopic(rawTopic);
    const cleanUserKey =
      typeof userKey === 'string' && userKey.trim()
        ? userKey.trim()
        : `viewer-${Math.random().toString(36).slice(2, 10)}`;
    const resolvedMeta = meta && typeof meta === 'object' ? { ...meta } : {};
    const SocketCtor =
      typeof WebSocketImpl === 'function'
        ? WebSocketImpl
        : typeof globalThis !== 'undefined' && typeof globalThis.WebSocket === 'function'
          ? globalThis.WebSocket
          : typeof global.WebSocket === 'function'
            ? global.WebSocket
            : null;

    let ws = null;
    let closed = false;
    let status = 'idle';
    let refSeq = 0;
    let joinRef = null;
    let heartbeatTimer = null;
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    const presenceMap = new Map();

    function nextRef() {
      refSeq += 1;
      return String(refSeq);
    }

    function setStatus(nextStatus, detail) {
      if (status === nextStatus && detail === undefined) return;
      status = nextStatus;
      if (typeof onStatusChange === 'function') {
        onStatusChange(nextStatus, detail);
      }
    }

    function clearHeartbeatTimer() {
      if (heartbeatTimer !== null) {
        if (typeof clearInterval === 'function') {
          clearInterval(heartbeatTimer);
        }
        heartbeatTimer = null;
      }
    }

    function clearReconnectTimer() {
      if (reconnectTimer !== null) {
        if (typeof clearTimeout === 'function') {
          clearTimeout(reconnectTimer);
        }
        reconnectTimer = null;
      }
    }

    function isSocketOpen(sock) {
      if (!sock) return false;
      const openVal = typeof SocketCtor?.OPEN === 'number' ? SocketCtor.OPEN : 1;
      return sock.readyState === undefined || sock.readyState === openVal;
    }

    function isSocketConnectingOrOpen(sock) {
      if (!sock) return false;
      const connectingVal = typeof SocketCtor?.CONNECTING === 'number' ? SocketCtor.CONNECTING : 0;
      const openVal = typeof SocketCtor?.OPEN === 'number' ? SocketCtor.OPEN : 1;
      return sock.readyState === connectingVal || sock.readyState === openVal;
    }

    function sendFrame(frame) {
      if (closed || !isSocketOpen(ws)) return false;
      try {
        ws.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    }

    function sendHeartbeat() {
      return sendFrame({
        topic: 'phoenix',
        event: 'heartbeat',
        payload: {},
        ref: nextRef(),
      });
    }

    function sanitizePresenceText(raw, maxLen = 24) {
      if (typeof raw !== 'string') return '';
      return raw
        .replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
    }

    function normalizePresence() {
      const members = [];
      for (const [key, metas] of presenceMap.entries()) {
        if (!Array.isArray(metas) || metas.length === 0) continue;
        const primary = metas[0] && typeof metas[0] === 'object' ? metas[0] : {};
        const isHost = Boolean(primary.isHost || primary.role === 'host');
        const safeKey = sanitizePresenceText(String(key || ''), 48) || 'guest';
        const name = sanitizePresenceText(primary.name, 24) || safeKey.slice(0, 24);
        const role = primary.role === 'host' && isHost ? 'host' : 'guest';
        members.push({
          key: safeKey,
          name,
          isHost,
          role,
          meta: primary,
          metas,
        });
      }
      members.sort((a, b) => {
        if (a.isHost !== b.isHost) return a.isHost ? -1 : 1;
        return a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
      });
      return {
        count: members.length,
        members,
      };
    }

    function emitPresence() {
      if (typeof onPresence === 'function') {
        onPresence(normalizePresence());
      }
    }

    function applyPresenceState(payload) {
      presenceMap.clear();
      if (payload && typeof payload === 'object') {
        for (const [key, entry] of Object.entries(payload)) {
          const metas = extractMetas(entry);
          if (metas.length > 0) {
            presenceMap.set(key, metas);
          }
        }
      }
      emitPresence();
    }

    function applyPresenceDiff(payload) {
      if (!payload || typeof payload !== 'object') return;
      const joins = payload.joins && typeof payload.joins === 'object' ? payload.joins : {};
      const leaves = payload.leaves && typeof payload.leaves === 'object' ? payload.leaves : {};

      for (const [key, entry] of Object.entries(joins)) {
        const incoming = extractMetas(entry);
        if (incoming.length === 0) continue;
        const existing = presenceMap.get(key) || [];
        if (incoming.some((m) => m.phx_ref)) {
          const byRef = new Map();
          for (const m of existing) {
            if (m.phx_ref) byRef.set(m.phx_ref, m);
          }
          for (const m of incoming) {
            if (m.phx_ref) byRef.set(m.phx_ref, m);
          }
          presenceMap.set(key, Array.from(byRef.values()));
        } else {
          presenceMap.set(key, incoming);
        }
      }

      for (const [key, entry] of Object.entries(leaves)) {
        const leaving = extractMetas(entry);
        const leavingRefs = new Set(leaving.map((m) => m.phx_ref).filter(Boolean));
        if (leavingRefs.size === 0) {
          presenceMap.delete(key);
        } else {
          const remaining = (presenceMap.get(key) || []).filter(
            (m) => !leavingRefs.has(m.phx_ref),
          );
          if (remaining.length === 0) {
            presenceMap.delete(key);
          } else {
            presenceMap.set(key, remaining);
          }
        }
      }

      emitPresence();
    }

    function scheduleReconnect() {
      if (closed || reconnectTimer !== null) return;
      const delayMs = Math.min(
        RECONNECT_MAX_MS,
        RECONNECT_BASE_MS * Math.pow(2, reconnectAttempts),
      );
      reconnectAttempts += 1;
      setStatus('reconnecting');
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (!closed) {
          openSocket();
        }
      }, delayMs);
    }

    function teardownActiveSocket({ triggerReconnect = false } = {}) {
      clearHeartbeatTimer();
      const activeSock = ws;
      if (activeSock) {
        activeSock.onopen = null;
        activeSock.onmessage = null;
        activeSock.onerror = null;
        activeSock.onclose = null;
        ws = null;
        try {
          activeSock.close?.();
        } catch {
          // Ignore close error
        }
      }
      if (triggerReconnect && !closed) {
        scheduleReconnect();
      }
    }

    function handleMessage(evt) {
      if (closed) return;
      let msg;
      try {
        msg = typeof evt?.data === 'string' ? JSON.parse(evt.data) : evt?.data;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.topic && msg.topic !== 'phoenix' && msg.topic !== fullTopic) {
        return;
      }

      const eventName = typeof msg.event === 'string' ? msg.event : '';
      if (eventName === 'phx_reply') {
        if (msg.ref === joinRef) {
          if (msg.payload?.status === 'ok') {
            reconnectAttempts = 0;
            setStatus('connected');
            sendFrame({
              topic: fullTopic,
              event: 'presence',
              payload: {
                type: 'presence',
                event: 'track',
                payload: resolvedMeta,
              },
              ref: nextRef(),
            });
          } else {
            setStatus('error', msg.payload?.response || msg.payload);
          }
        }
        return;
      }

      if (eventName === 'presence_state') {
        applyPresenceState(msg.payload);
        return;
      }

      if (eventName === 'presence_diff') {
        applyPresenceDiff(msg.payload);
        return;
      }

      if (eventName === 'broadcast') {
        const innerEvent = typeof msg.payload?.event === 'string' ? msg.payload.event : '';
        const innerPayload =
          msg.payload && Object.prototype.hasOwnProperty.call(msg.payload, 'payload')
            ? msg.payload.payload
            : msg.payload;
        if (innerEvent && typeof onBroadcast === 'function') {
          onBroadcast(innerEvent, innerPayload);
        }
        return;
      }

      if (eventName === 'phx_error' || eventName === 'phx_close') {
        teardownActiveSocket({ triggerReconnect: true });
        return;
      }

      if (eventName && !SYSTEM_EVENTS.has(eventName) && typeof onBroadcast === 'function') {
        onBroadcast(eventName, msg.payload);
      }
    }

    function openSocket() {
      if (closed || isSocketConnectingOrOpen(ws)) return;
      clearReconnectTimer();
      setStatus(reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

      const separator = cleanWsUrl.includes('?') ? '&' : '?';
      const socketUrl = `${cleanWsUrl}${separator}apikey=${encodeURIComponent(cleanApiKey)}&vsn=1.0.0`;

      let sock;
      try {
        sock = new SocketCtor(socketUrl);
      } catch (err) {
        setStatus('error', err?.message || 'WebSocket initialization failed');
        scheduleReconnect();
        return;
      }

      ws = sock;
      sock.onopen = () => {
        if (closed || ws !== sock) {
          try {
            sock.close?.();
          } catch {
            // Ignore close errors
          }
          return;
        }
        clearHeartbeatTimer();
        heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
        setStatus('joining');
        joinRef = nextRef();
        sendFrame({
          topic: fullTopic,
          event: 'phx_join',
          payload: {
            config: {
              broadcast: { self: true, ack: false },
              presence: { key: cleanUserKey },
            },
          },
          ref: joinRef,
        });
      };

      sock.onmessage = handleMessage;

      sock.onerror = () => {
        if (!closed && ws === sock && status === 'connecting') {
          setStatus('error');
        }
      };

      sock.onclose = () => {
        if (ws !== sock) return;
        teardownActiveSocket({ triggerReconnect: !closed });
      };
    }

    function sendBroadcast(eventName, payload = {}) {
      const cleanEvent = typeof eventName === 'string' ? eventName.trim() : '';
      if (!cleanEvent || status !== 'connected') return false;
      return sendFrame({
        topic: fullTopic,
        event: 'broadcast',
        payload: {
          type: 'broadcast',
          event: cleanEvent,
          payload,
        },
        ref: nextRef(),
      });
    }

    function close() {
      if (closed) return;
      closed = true;
      clearReconnectTimer();
      if (ws && isSocketOpen(ws)) {
        try {
          ws.send(
            JSON.stringify({
              topic: fullTopic,
              event: 'phx_leave',
              payload: {},
              ref: nextRef(),
            }),
          );
        } catch {
          // Ignore leave send error on teardown
        }
      }
      teardownActiveSocket({ triggerReconnect: false });
      presenceMap.clear();
      setStatus('closed');
    }

    function getState() {
      return {
        status,
        topic: fullTopic,
        rawTopic,
        userKey: cleanUserKey,
        connected: status === 'connected',
        reconnectAttempts,
        presence: normalizePresence(),
      };
    }

    if (!cleanWsUrl || !cleanApiKey || !fullTopic || !SocketCtor) {
      setStatus('unavailable');
      return {
        sendBroadcast: () => false,
        close: () => {
          closed = true;
          setStatus('closed');
        },
        getState,
      };
    }

    openSocket();

    return {
      sendBroadcast,
      close,
      getState,
    };
  }

  global.CR.realtime = { createRoomRealtimeClient };
})(typeof window !== 'undefined' ? window : globalThis);
