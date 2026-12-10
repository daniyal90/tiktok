(function () {
  class RoomConnection extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSED = 3;

    constructor() {
      super();
      this.readyState = RoomConnection.CONNECTING;
      this.client = crypto.randomUUID();
      this.cursor = null;
      this.controller = new AbortController();
      this.pendingSends = Promise.resolve();
      this.queued = 0;
      this.poll();
    }

    url() {
      const url = new URL('/api/room-events', location.origin);
      url.searchParams.set('client', this.client);
      return url;
    }

    async poll() {
      let wait = 500;
      try {
        const url = this.url();
        if (this.cursor !== null) url.searchParams.set('after', this.cursor);
        const response = await fetch(url, { signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]) });
        if (response.status === 401) return this.close();
        if (!response.ok) throw new Error('Room request failed');
        const { cursor, events } = await response.json();
        if (this.readyState === RoomConnection.CLOSED) return;
        this.cursor = cursor;
        this.readyState = RoomConnection.OPEN;
        for (const event of events) this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
        if (events.length >= 256) wait = 0;
      } catch {
        wait = 1500;
      }
      if (this.readyState !== RoomConnection.CLOSED) this.timer = setTimeout(() => this.poll(), wait);
    }

    send(data) {
      if (this.readyState !== RoomConnection.OPEN || this.queued >= 64) return;
      this.queued++;
      this.pendingSends = this.pendingSends.then(async () => {
        if (this.readyState !== RoomConnection.OPEN) return;
        const response = await fetch(this.url(), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: data,
          signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
        });
        if (response.status === 401) this.close();
        else if (!response.ok) console.warn('Room command failed', response.status);
      }).catch(() => {}).finally(() => { this.queued--; });
    }

    close() {
      if (this.readyState === RoomConnection.CLOSED) return;
      this.readyState = RoomConnection.CLOSED;
      clearTimeout(this.timer);
      this.controller.abort();
      this.dispatchEvent(new Event('close'));
    }
  }

  window.LiveGifterRoomConnection = RoomConnection;
})();
