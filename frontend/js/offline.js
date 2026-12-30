/**
 * Offline outbox: visits keep working without signal.
 *
 * Every change of a visit (start, photos, marks, counts, encargado, submission) is saved on
 * the phone first (IndexedDB, photos included) and then sent to the server in the order it
 * was made, as soon as there is signal. Each change has its own id (X-Client-Op-Id), so a
 * change that is sent twice (the answer was lost when the signal dropped) is applied once.
 *
 * A visit gets a key on the phone when it starts; requests use "{visit}" in their path,
 * which is replaced by the server's visit id once the start has been sent.
 *
 * The "day pack" (stores, today's route, each route store's SKUs and office notes) is
 * downloaded whenever there is signal, so a visit can start in a store without signal.
 */

const Outbox = (() => {
  const DB_NAME = 'ito-offline';
  const RETRY_MS = [3000, 8000, 20000, 45000, 90000];
  let dbPromise = null;
  let running = null;          // the sync loop's promise while it runs
  let retryTimer = null;
  let retryIndex = 0;
  let state = { online: navigator.onLine, sending: false, pending: 0, failed: 0, authProblem: null };
  const syncedHandlers = [];
  const waiters = new Map();   // op id → resolve(result) for syncUntil

  // ── IndexedDB ──────────────────────────────────────────────────────────
  function db() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          d.createObjectStore('ops', { keyPath: 'seq', autoIncrement: true });
          d.createObjectStore('blobs', { keyPath: 'id' });
          d.createObjectStore('kv', { keyPath: 'k' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbPromise;
  }

  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const s = t.objectStore(store);
      let result;
      Promise.resolve(fn(s)).then(r => { result = r; });
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('IndexedDB abort'));
    });
  }

  const reqP = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

  async function allOps() {
    return tx('ops', 'readonly', s => reqP(s.getAll()));
  }

  async function putOp(op) { return tx('ops', 'readwrite', s => reqP(s.put(op))); }
  async function deleteOp(seq) { return tx('ops', 'readwrite', s => reqP(s.delete(seq))); }

  async function kvGet(k) {
    const row = await tx('kv', 'readonly', s => reqP(s.get(k)));
    return row ? row.v : undefined;
  }
  async function kvSet(k, v) { return tx('kv', 'readwrite', s => reqP(s.put({ k, v }))); }

  async function putBlob(blob) {
    const id = uuid();
    await tx('blobs', 'readwrite', s => reqP(s.put({ id, blob, name: blob.name || 'foto.jpg', type: blob.type })));
    return id;
  }
  async function getBlob(id) {
    const row = id ? await tx('blobs', 'readonly', s => reqP(s.get(id))) : null;
    return row || null;
  }
  async function deleteBlob(id) { if (id) await tx('blobs', 'readwrite', s => reqP(s.delete(id))); }

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = crypto.getRandomValues(new Uint8Array(1))[0] % 16;
      return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
    });
  }

  const currentUser = () => parseInt(localStorage.getItem('ito_user_id'), 10) || null;

  // ── Visit keys → server ids ────────────────────────────────────────────
  async function visitMap() { return (await kvGet('visitmap')) || {}; }
  async function mapVisit(key, id) {
    const m = await visitMap();
    if (m[key] === id) return;
    m[key] = id;
    await kvSet('visitmap', m);
  }
  async function serverVisitId(key) { return (await visitMap())[key] || null; }

  // ── Adding changes ─────────────────────────────────────────────────────
  /**
   * op: { visitKey, kind, method, path, json?, form?, blob?, coalesce?, label }
   * coalesce: a change that replaces the previous one of the same key (counts, encargado),
   * merged only while it's still the visit's last change, so the order of changes holds.
   * Returns the stored op.
   */
  async function enqueue(op) {
    const ops = (await allOps()).filter(o => o.visitKey === op.visitKey);
    const last = ops[ops.length - 1];
    if (op.coalesce && last && last.coalesce === op.coalesce && last.status === 'pending' && !last.inFlight) {
      last.json = op.json;
      last.created = Date.now();
      await putOp(last);
      kick();
      return last;
    }
    const stored = {
      id: uuid(), userId: currentUser(), visitKey: op.visitKey, kind: op.kind, label: op.label || op.kind,
      method: op.method, path: op.path, json: op.json ?? null, form: op.form || null,
      blobId: op.blob ? await putBlob(op.blob) : (op.blobId || null),
      coalesce: op.coalesce || null, created: Date.now(), attempts: 0, status: 'pending', error: null,
    };
    stored.seq = await putOp(stored);
    await refreshState();
    kick();
    return stored;
  }

  // Updates a change that hasn't been sent yet (e.g. mark a start as made without signal).
  async function amend(opId, fn) {
    const op = (await allOps()).find(o => o.id === opId);
    if (!op || op.inFlight || op.status !== 'pending') return false;
    fn(op);
    await putOp(op);
    return true;
  }

  // Removes every change of a visit (a start the server refused, so nothing else can apply).
  async function dropVisit(visitKey) {
    for (const op of (await allOps()).filter(o => o.visitKey === visitKey)) {
      await deleteBlob(op.blobId);
      await deleteOp(op.seq);
    }
    await refreshState();
  }

  async function drop(opId) {
    const op = (await allOps()).find(o => o.id === opId);
    if (op) { await deleteBlob(op.blobId); await deleteOp(op.seq); }
    await refreshState();
  }

  async function retry(opId) {
    const op = (await allOps()).find(o => o.id === opId);
    if (op) { op.status = 'pending'; op.error = null; await putOp(op); }
    await refreshState();
    kick();
  }

  // ── Sending ────────────────────────────────────────────────────────────
  function kick() {
    clearTimeout(retryTimer);
    if (!running) running = loop().finally(() => { running = null; });
    return running;
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const ms = RETRY_MS[Math.min(retryIndex, RETRY_MS.length - 1)];
    retryIndex++;
    retryTimer = setTimeout(kick, ms);
  }

  async function loop() {
    const user = currentUser();
    if (!user || !localStorage.getItem('ito_token')) return;
    state.sending = true;
    render();
    try {
      for (;;) {
        const ops = (await allOps()).filter(o => o.userId === user && o.status === 'pending');
        if (!ops.length) { retryIndex = 0; return; }
        const op = ops[0];
        const outcome = await send(op);
        if (outcome === 'stop') { scheduleRetry(); return; }
        if (outcome === 'auth') return;
        retryIndex = 0;
      }
    } finally {
      state.sending = false;
      await refreshState();
    }
  }

  async function failOp(op, message) {
    op.status = 'failed';
    op.error = message;
    op.inFlight = false;
    await putOp(op);
    resolveWaiter(op.id, { status: 'failed', error: message });
  }

  // 'next': go on with the next change; 'stop': no signal / server down, retry later; 'auth': log in again.
  async function send(op) {
    let path = op.path;
    if (path.includes('{visit}')) {
      const id = await serverVisitId(op.visitKey);
      if (!id) {
        const start = (await allOps()).find(o => o.visitKey === op.visitKey && o.kind === 'start');
        if (start && start.status === 'pending') return 'stop';  // shouldn't happen: the start goes first
        await failOp(op, 'La visita no se pudo crear en el servidor.');
        return 'next';
      }
      path = path.replace('{visit}', id);
    }
    const headers = { 'Authorization': `Bearer ${localStorage.getItem('ito_token')}`, 'X-Client-Op-Id': op.id };
    let body;
    if (op.form || op.blobId) {
      body = new FormData();
      if (op.blobId) {
        const b = await getBlob(op.blobId);
        if (!b) { await failOp(op, 'La foto ya no está en el teléfono.'); return 'next'; }
        body.append('file', b.blob, b.name);
      }
      for (const [k, v] of Object.entries(op.form || {})) body.append(k, v ?? '');
    } else if (op.json !== null) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(op.json);
    }
    op.inFlight = true;
    op.attempts++;
    await putOp(op);
    let res;
    try {
      res = await fetch(`/api${path}`, { method: op.method, headers, body });
    } catch (err) {
      op.inFlight = false;
      await putOp(op);
      state.online = false;
      resolveWaiter(op.id, { status: 'offline' });
      return 'stop';
    }
    state.online = true;
    op.inFlight = false;
    const data = await res.json().catch(() => null);
    if (res.status === 401 || (res.status === 403 && data?.detail === 'password_change_required')) {
      await putOp(op);
      state.authProblem = res.status === 401 ? 'login' : 'password';
      resolveWaiter(op.id, { status: 'offline' });
      return 'auth';
    }
    if (res.status >= 500 || res.status === 408 || res.status === 429) {
      await putOp(op);
      resolveWaiter(op.id, { status: 'offline' });
      return 'stop';
    }
    if (!res.ok) {
      const detail = typeof data?.detail === 'string' ? data.detail
        : Array.isArray(data?.detail) ? data.detail.map(d => d.msg).join('; ') : `Error ${res.status}`;
      await failOp(op, detail);
      return 'next';
    }
    state.authProblem = null;
    if (op.kind === 'start' && data?.visit_id) await mapVisit(op.visitKey, data.visit_id);
    await deleteBlob(op.blobId);
    await deleteOp(op.seq);
    for (const h of syncedHandlers) { try { h(op, data); } catch (e) { console.error(e); } }
    resolveWaiter(op.id, { status: 'done', result: data });
    return 'next';
  }

  function resolveWaiter(opId, result) {
    const w = waiters.get(opId);
    if (w) { waiters.delete(opId); w(result); }
  }

  /**
   * Tries to send now and waits (at most `ms`) for this change's outcome:
   * { status: 'done', result } | { status: 'failed', error } | { status: 'offline' }.
   */
  function syncUntil(op, ms = 8000) {
    return new Promise(resolve => {
      const timer = setTimeout(() => { waiters.delete(op.id); resolve({ status: 'offline' }); }, ms);
      waiters.set(op.id, r => { clearTimeout(timer); resolve(r); });
      kick();
    });
  }

  function onSynced(fn) { syncedHandlers.push(fn); }

  // ── Status shown in the header ─────────────────────────────────────────
  async function refreshState() {
    const user = currentUser();
    const ops = (await allOps()).filter(o => o.userId === user);
    state.pending = ops.filter(o => o.status === 'pending').length;
    state.failed = ops.filter(o => o.status === 'failed').length;
    render();
    return state;
  }

  function render() {
    const el = document.getElementById('sync-status');
    if (!el) return;
    let text = '', cls = '';
    if (state.failed) { text = `⚠ ${state.failed} sin guardar`; cls = 'is-failed'; }
    else if (state.authProblem && state.pending) { text = `🔒 ${state.pending} por subir: inicie sesión`; cls = 'is-offline'; }
    else if (state.pending && !state.online) { text = `📴 Sin señal · ${state.pending} por subir`; cls = 'is-offline'; }
    else if (state.pending) { text = `⏫ Subiendo ${state.pending}…`; cls = 'is-sending'; }
    else if (!state.online) { text = '📴 Sin señal'; cls = 'is-offline'; }
    el.textContent = text;
    el.className = `sync-status ${cls}`;
    el.hidden = !text;
  }

  async function failedOps() {
    const user = currentUser();
    return (await allOps()).filter(o => o.userId === user && o.status === 'failed');
  }

  async function pendingCount() {
    const user = currentUser();
    return (await allOps()).filter(o => o.userId === user).length;
  }

  // ── Day pack ───────────────────────────────────────────────────────────
  let packCache = null;
  async function pack() {
    if (packCache) return packCache;
    const p = await kvGet('pack');
    if (p && p.user_id === currentUser()) packCache = p;
    return packCache;
  }

  async function refreshPack() {
    try {
      const res = await fetch('/api/offline/pack', { headers: { 'Authorization': `Bearer ${localStorage.getItem('ito_token')}` } });
      state.online = true;
      if (!res.ok) return null;
      const p = await res.json();
      packCache = p;
      await kvSet('pack', p);
      render();
      return p;
    } catch (err) {
      state.online = false;
      render();
      return null;
    }
  }

  // ── Wiring ─────────────────────────────────────────────────────────────
  window.addEventListener('online', () => { state.online = true; retryIndex = 0; kick(); });
  window.addEventListener('offline', () => { state.online = false; render(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kick(); });
  // Ask the phone to keep this data (photos waiting to upload) even when storage is low.
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

  return {
    uuid, enqueue, amend, drop, dropVisit, retry, kick, syncUntil, onSynced, mapVisit, serverVisitId,
    getBlob, refreshState, failedOps, pendingCount, pack, refreshPack,
    setOnline(v) { state.online = v; render(); },
    get state() { return state; },
  };
})();
