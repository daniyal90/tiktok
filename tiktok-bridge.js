
function normalizeUser(raw) {
  return String(raw || '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
}

function loadConnectorModule() {
  try {
    return require('tiktok-live-connector');
  } catch (_) {
    return null;
  }
}

function extractFirstUrl(val) {
  if (!val) return '';

  if (typeof val === 'string') {
    const cleaned = val.trim();
    return /^https?:\/\//i.test(cleaned) ? cleaned : '';
  }

  if (Array.isArray(val)) {
    for (const item of val) {
      const found = extractFirstUrl(item);
      if (found) return found;
    }
    return '';
  }

  if (typeof val === 'object') {
    const keys = [
      'url',
      'url_list',
      'urls',
      'avatarUrl',
      'avatar_url'
    ];

    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(val, k)) {
        const found = extractFirstUrl(val[k]);
        if (found) return found;
      }
    }
  }

  return '';
}

function pickAvatarUrl(data) {
  if (!data || typeof data !== 'object') return '';

  const u = data.user || data.sender || data.author || data.gifter || {};

  const candidates = [
    data.avatarUrl,
    data.avatar_url,
    data.profilePictureUrl,
    data.profile_picture_url,
    u.profilePictureUrl,
    u.profile_picture_url,
    u.avatarUrl,
    u.avatar_url,
    u.avatarLarger,
    u.avatarMedium,
    u.avatarThumb,
    u.avatar_larger,
    u.avatar_medium,
    u.avatar_thumb
  ];

  for (const c of candidates) {
    const found = extractFirstUrl(c);
    if (found) return found;
  }

  return '';
}

// Actual TikTok username extraction
function pickUsername(data, fallback = '') {
  if (!data || typeof data !== 'object') {
    return fallback;
  }

  const u =
    data.user ||
    data.sender ||
    data.author ||
    data.gifter ||
    {};

  const raw =
    u.uniqueId ||
    u.unique_id ||
    u.displayId ||
    u.display_id ||
    data.uniqueId ||
    data.unique_id ||
    data.displayId ||
    data.display_id ||
    u.nickname ||
    data.nickname ||
    fallback;

  return normalizeUser(raw) || fallback;
}

class TikTokBridge {
  constructor(onEvent) {
    this.onEvent =
      typeof onEvent === 'function' ? onEvent : () => {};

    this.username = '';
    this.isLive = false;
    this.isConnecting = false;
    this.status = 'offline_standby';
    this.roomId = '';
    this.lastError = '';
    this.connection = null;
  }

  detachListeners(conn) {
    if (!conn || typeof conn.removeAllListeners !== 'function') {
      return;
    }

    try {
      conn.removeAllListeners();
    } catch (_) {}
  }

  async cleanupConnection() {
    const active = this.connection;
    this.connection = null;

    if (!active) return;

    this.detachListeners(active);

    if (typeof active.disconnect === 'function') {
      try {
        await active.disconnect();
      } catch (_) {}
    }
  }

  bindStreamEvents(conn, targetUser) {

    // GIFT EVENTS
    const pushGift = (data) => {
      if (!data) return;

      const giftDetails =
        data.giftDetails ||
        data.extendedGiftInfo ||
        {};

      const giftId =
        data.giftId ||
        data.gift_id ||
        giftDetails.id ||
        (giftDetails.name
          ? String(giftDetails.name)
              .toLowerCase()
              .replace(/\s+/g, '_')
          : 'gift');

      const giftName =
        giftDetails.name ||
        data.giftName ||
        String(giftId);

      const count =
        Number(data.repeatCount) ||
        Number(data.giftCount) ||
        Number(data.count) ||
        1;

      const user = pickUsername(data, '');
      const avatarUrl = pickAvatarUrl(data);

      this.onEvent({
        type: 'gift',
        gift: giftId,
        giftId,
        giftName,
        user,
        username: user,
        avatarUrl,
        count,
        repeatEnd:
          data.repeatEnd !== undefined
            ? !!data.repeatEnd
            : true,
        host: targetUser
      });
    };

    // CHAT EVENTS
    const pushChat = (data) => {
      if (!data || !data.comment) return;

      const user = pickUsername(data, '');
      const avatarUrl = pickAvatarUrl(data);

      this.onEvent({
        type: 'chat',
        user,
        username: user,
        avatarUrl,
        comment: String(data.comment),
        host: targetUser
      });
    };

    // USER PRESENCE EVENTS
    const pushUserPresence = (eventType, data) => {
      if (!data) return;

      const user = pickUsername(data, '');
      const avatarUrl = pickAvatarUrl(data);

      if (!user && !avatarUrl) return;

      this.onEvent({
        type: eventType,
        user,
        username: user,
        avatarUrl,
        host: targetUser
      });
    };

    // Register events
    conn.on('gift', pushGift);
    conn.on('WebcastGiftMessage', pushGift);

    conn.on('chat', pushChat);
    conn.on('WebcastChatMessage', pushChat);

    conn.on('member', (data) =>
      pushUserPresence('member', data)
    );

    conn.on('like', (data) =>
      pushUserPresence('like', data)
    );

    conn.on('social', (data) =>
      pushUserPresence('social', data)
    );

    conn.on('roomUser', (data) =>
      pushUserPresence('roomUser', data)
    );

    // DISCONNECTED
    conn.on('disconnected', () => {
      if (this.connection === conn) {
        this.isLive = false;
        this.isConnecting = false;
        this.roomId = '';
        this.status = 'offline_standby';
      }
    });

    // STREAM END
    conn.on('streamEnd', () => {
      if (this.connection === conn) {
        this.isLive = false;
        this.isConnecting = false;
        this.roomId = '';
        this.status = 'offline_standby';
      }
    });

    // ERROR
    conn.on('error', (err) => {
      this.lastError =
        err && err.message
          ? err.message
          : 'TikTok stream error';
    });
  }

  // CONNECT TIKTOK LIVE
  async connect(rawUsername) {
    const cleanUser =
      normalizeUser(rawUsername) ||
      this.username ||
      '';

    this.username = cleanUser;
    this.isConnecting = true;
    this.lastError = '';

    await this.cleanupConnection();

    if (!cleanUser) {
      this.isLive = false;
      this.isConnecting = false;
      this.status = 'offline_standby';

      return {
        ok: true,
        ...this.getState()
      };
    }

    const mod = loadConnectorModule();

    const ConnectorClass =
      mod &&
      (
        mod.TikTokLiveConnection ||
        mod.WebcastPushConnection
      );

    if (!ConnectorClass) {
      this.isLive = false;
      this.isConnecting = false;
      this.status = 'offline_standby';

      this.lastError =
        'tiktok-live-connector package not installed';

      return {
        ok: true,
        ...this.getState()
      };
    }

    const conn = new ConnectorClass(cleanUser, {
      enableExtendedGiftInfo: true,
      fetchRoomInfoOnConnect: true
    });

    this.connection = conn;

    this.bindStreamEvents(conn, cleanUser);

    try {
      const state = await conn.connect();

      this.isLive = true;
      this.isConnecting = false;
      this.status = 'connected';

      this.roomId = String(
        (state && state.roomId) ||
        conn.roomId ||
        ''
      );

      this.lastError = '';

      const hostAvatar =
        pickAvatarUrl(state) ||
        pickAvatarUrl(conn.roomInfo) ||
        pickAvatarUrl(conn.roomState) ||
        '';

      if (hostAvatar) {
        this.onEvent({
          type: 'status',
          status: 'connected',
          isLive: true,
          host: cleanUser,
          username: cleanUser,
          avatarUrl: hostAvatar,
          roomId: this.roomId
        });
      }

      return {
        ok: true,
        ...this.getState(),
        avatarUrl: hostAvatar
      };

    } catch (err) {
      await this.cleanupConnection();

      this.isLive = false;
      this.isConnecting = false;
      this.roomId = '';
      this.status = 'offline_standby';

      this.lastError =
        err && err.message
          ? err.message
          : 'Failed to retrieve Room ID from all sources.';

      return {
        ok: true,
        ...this.getState()
      };
    }
  }

  // DISCONNECT
  async disconnect() {
    await this.cleanupConnection();

    this.isLive = false;
    this.isConnecting = false;
    this.roomId = '';
    this.status = 'offline_standby';

    this.onEvent({
      type: 'status',
      status: 'offline_standby',
      isLive: false,
      host: this.username
    });

    return {
      ok: true,
      ...this.getState()
    };
  }

  // CURRENT STATE
  getState() {
    const activeUser = this.username || '';

    const hostAvatar =
      (
        this.connection &&
        (
          pickAvatarUrl(this.connection.roomInfo) ||
          pickAvatarUrl(this.connection.roomState)
        )
      ) || '';

    return {
      ok: true,
      status: this.status,
      isLive: !!this.isLive,
      isConnecting: !!this.isConnecting,
      roomId: this.roomId,
      username: activeUser,
      host: activeUser,
      avatarUrl: hostAvatar,
      lastError: this.lastError
    };
  }
}

module.exports = {
  TikTokBridge
};
