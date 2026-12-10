
(function () {
  let csrfRequest;

  function normalize(raw) {
    let text = String(raw || '').trim();

    if (/^https?:\/\//i.test(text)) {
      try {
        const url = new URL(text);

        if (!/^(?:www\.|m\.)?tiktok\.com$/i.test(url.hostname)) {
          return '';
        }

        text = url.pathname.match(/^\/@([^/]+)(?:\/|$)/)?.[1] || '';
      } catch {
        return '';
      }
    }

    text = text.replace(/^@+/, '').toLowerCase();

    return /^[a-z0-9._]{2,24}$/.test(text) ? text : '';
  }

  async function csrfToken() {
    const match = document.cookie.match(
      /(?:^|;\s*)(?:__Host-)?livegifterarb_csrf=([a-f\d]{64})(?:;|$)/
    );

    if (match) return match[1];

    if (!csrfRequest) {
      csrfRequest = fetch('/api/auth/csrf', {
        credentials: 'same-origin'
      })
        .then(async response => {
          if (!response.ok) {
            throw new Error('Could not get security token.');
          }

          const data = await response.json();

          // Backend compatibility: token OR csrfToken
          const token = data.token || data.csrfToken;

          if (!token) {
            throw new Error('CSRF token missing.');
          }

          return token;
        })
        .finally(() => {
          csrfRequest = null;
        });
    }

    return csrfRequest;
  }

  async function lookup(rawUsername, signal) {
    const username = normalize(rawUsername);

    if (!username) {
      throw new Error('Enter a valid TikTok username.');
    }

    const token = await csrfToken();

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const response = await fetch('/api/tiktok/profile', {
      method: 'POST',
      credentials: 'same-origin',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': token
      },
      body: JSON.stringify({ username })
    });

    const result = await response.json();

    if (!response.ok || !result.ok || !result.profile) {
      throw new Error(
        result.error || 'TikTok profile not found.'
      );
    }

      const profile = result.profile;

      const originalAvatar =
          profile.avatarCdnUrl ||
          profile.avatarUrl ||
          profile.avatar;

      if (!originalAvatar) {
          throw new Error('TikTok profile picture not available.');
      }

      return {
          ...profile,
          username: profile.username || username,
          displayName: profile.displayName || username,
          avatar: originalAvatar,
          avatarUrl: originalAvatar
      };
      
  }

  function attach(input, { change, accept, status }) {
    let timer;
    let active;
    let resolvedFor;
    let resolved;

    function cancel() {
      clearTimeout(timer);
      active?.abort();
      active = null;
    }

    function start() {
      const raw = input.value.trim();

      if (!raw) return Promise.resolve(null);

      if (resolvedFor === raw && resolved) {
        return Promise.resolve(resolved);
      }

      if (active?.raw === raw) {
        return active.pending;
      }

      cancel();

      const request = new AbortController();
      request.raw = raw;
      active = request;

      status('loading');

      request.pending = lookup(raw, request.signal)
        .then(profile => {
          if (
            active !== request ||
            input.value.trim() !== raw
          ) {
            return null;
          }

          input.value = '@' + profile.username;

          resolvedFor = input.value;
          resolved = profile;

          accept(profile);
          status('ready', profile.displayName);

          return profile;
        })
        .catch(error => {
          if (
            active === request &&
            !request.signal.aborted
          ) {
            status('error', error.message);
          }

          return null;
        })
        .finally(() => {
          if (active === request) {
            active = null;
          }
        });

      return request.pending;
    }

    function onInput() {
      cancel();

      if (input.value.trim() === resolvedFor) {
        status('ready', resolved?.displayName);
        return;
      }

      resolvedFor = null;
      resolved = null;

      change?.();
      status('idle');

      if (input.value.trim()) {
        timer = setTimeout(start, 400);
      }
    }

    function onKey(event) {
      if (event.key !== 'Enter') return;

      event.preventDefault();
      start();
    }

    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKey);

    return {
      start,

      dispose() {
        cancel();
        input.removeEventListener('input', onInput);
        input.removeEventListener('keydown', onKey);
      }
    };
  }

  window.LiveGifterProfiles = {
    lookup,
    attach,
    normalize
  };
})();
