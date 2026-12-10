/* ──────────────────────────────────────────────────────────────────────────
   Messaging transport (extracted from mode1.html).

   Owns the cross-tab BroadcastChannel (+ localStorage fallback) and the room
   connection. The app's message dispatcher (handleIncoming) and the reconnect
   policy are injected via configure(); everything else is internal. The page's
   own sendMessage / broadcastCurrentStyle / connectWs / sendWs keep their names
   and simply delegate here, so existing call sites are unchanged.

   Exposed as window.App.bus.
   ────────────────────────────────────────────────────────────────────────── */
(function initMessagingModule() {
  window.App = window.App || { modules: {} };

  const channelName = "tiktok-room-control";
  const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(channelName) : null;
  const fallbackKey = "tiktok-room-control-message";

  let ws = null;
  let onMessage = null;
  let shouldReconnect = () => true;

  function connectWs(roomId) {
    if (!roomId) return;
    const Connection = window.LiveGifterRoomConnection;
    if (ws && (ws.readyState === Connection.OPEN || ws.readyState === Connection.CONNECTING)) return;
    ws = new Connection();
    ws.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (onMessage) onMessage(msg);
      } catch (err) {
        // ignore
      }
    });
    ws.addEventListener("close", () => {
      setTimeout(() => {
        if (shouldReconnect()) connectWs(roomId);
      }, 2000);
    });
  }

  function sendWs(message) {
    if (ws && ws.readyState === window.LiveGifterRoomConnection.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  function closeWs() {
    try { if (ws) ws.close(); } catch (err) { /* ignore */ }
  }

  function post(payload) {
    if (channel) {
      channel.postMessage(payload);
    } else {
      localStorage.setItem(fallbackKey, JSON.stringify(payload));
    }
  }

  function send(payload) {
    const message = { ...payload, ts: Date.now() };
    post(message);
    sendWs(message);
  }

  window.App.bus = {
    // Exposed so the page's existing broadcastCurrentStyle/initChannel can keep
    // referencing the raw channel + fallback key without behaviour change.
    channel,
    fallbackKey,
    configure(opts) {
      if (opts && typeof opts.onMessage === "function") onMessage = opts.onMessage;
      if (opts && typeof opts.shouldReconnect === "function") shouldReconnect = opts.shouldReconnect;
    },
    connectWs,
    sendWs,
    closeWs,
    post,
    send,
  };
})();
