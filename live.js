// ===== Partita in diretta =====
// Chi segna i punti (host) scrive la partita su Firebase; chi inquadra il QR la guarda soltanto.
// Si usano le API REST di Firebase, quindi non serve nessuna libreria.

const LIVE_KEY = 'bestia-condivisione';
const liveReady = () => Boolean(FIREBASE.apiKey && FIREBASE.databaseURL);
const gameURL = id => `${FIREBASE.databaseURL.replace(/\/+$/, '')}/partite/${id}.json`;

// ----- Chi segna i punti -----
const Host = {
    share: null,        // {id, uid, refreshToken}
    status: 'off',      // off | connecting | live | waiting | error
    onStatus() {},      // lo imposta script.js
    token: null,
    wanted: null,       // ultima versione da spedire
    sent: null,         // ultima versione arrivata
    timer: 0,
    busy: false,

    load() {
        try { this.share = JSON.parse(localStorage.getItem(LIVE_KEY)); } catch { this.share = null; }
        if (this.share && liveReady()) this.status = 'connecting';
    },
    store() {
        try {
            if (this.share) localStorage.setItem(LIVE_KEY, JSON.stringify(this.share));
            else localStorage.removeItem(LIVE_KEY);
        } catch { /* si condivide lo stesso, fino alla chiusura dell'app */ }
    },
    set(status) {
        if (this.status === status) return;
        this.status = status;
        this.onStatus();
    },
    link() { return `${location.origin}${location.pathname}?guarda=${this.share.id}`; },

    // Accesso anonimo: serve solo a dimostrare "questa partita l'ho creata io"
    async signIn() {
        const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${FIREBASE.apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{"returnSecureToken":true}'
        });
        if (!res.ok) throw new Error('accesso');
        const v = await res.json();
        this.token = { value: v.idToken, until: Date.now() + v.expiresIn * 1000 };
        return { uid: v.localId, refreshToken: v.refreshToken };
    },
    async getToken() {
        if (this.token && this.token.until - Date.now() > 5 * 60 * 1000) return this.token.value;
        const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${FIREBASE.apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.share.refreshToken })
        });
        if (!res.ok) throw Object.assign(new Error('accesso'), { fatal: res.status === 400 });
        const v = await res.json();
        this.share.refreshToken = v.refresh_token;
        this.store();
        this.token = { value: v.id_token, until: Date.now() + v.expires_in * 1000 };
        return v.id_token;
    },

    async start(data) {
        this.set('connecting');
        try {
            const user = await this.signIn();
            // 24 caratteri casuali: il link non si può indovinare
            const id = [...crypto.getRandomValues(new Uint8Array(24))].map(n => 'abcdefghijkmnpqrstuvwxyz23456789'[n % 32]).join('');
            this.share = { id, ...user };
            this.sent = null;
            this.wanted = JSON.stringify(data);
            await this.put();
            this.store();
            this.set('live');
            return true;
        } catch {
            this.share = null;
            this.set('off');
            return false;
        }
    },

    async stop() {
        clearTimeout(this.timer);
        const token = await this.getToken();
        const res = await fetch(`${gameURL(this.share.id)}?auth=${token}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('rete');
        this.forget();
    },
    forget() {
        clearTimeout(this.timer);
        this.share = this.wanted = this.sent = null;
        this.store();
        this.set('off');
    },

    async put() {
        const body = this.wanted, share = this.share;
        const token = await this.getToken();
        const res = await fetch(`${gameURL(share.id)}?auth=${token}&print=silent`, {
            method: 'PUT',
            body: JSON.stringify({ owner: share.uid, at: { '.sv': 'timestamp' }, dati: body })
        });
        if (!res.ok) throw Object.assign(new Error('scrittura'), { fatal: res.status === 401 || res.status === 403 });
        this.sent = body;
    },

    // Chiamata a ogni modifica: spedisce solo se è cambiato qualcosa
    publish(data) {
        if (!this.share || !liveReady() || this.status === 'error') return;
        this.wanted = JSON.stringify(data);
        this.schedule(250);
    },
    schedule(ms) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), ms);
    },
    async flush() {
        clearTimeout(this.timer);
        if (!this.share || this.busy || this.wanted === null || this.status === 'error') return;
        if (this.wanted === this.sent) return;
        this.busy = true;
        try {
            await this.put();
            this.set('live');
        } catch (e) {
            // senza rete si riprova; se l'accesso non vale più serve un codice nuovo
            this.set(e.fatal ? 'error' : 'waiting');
        }
        this.busy = false;
        if (this.share && this.status !== 'error' && this.wanted !== this.sent) this.schedule(this.status === 'waiting' ? 4000 : 0);
    }
};
window.addEventListener('online', () => Host.flush());
document.addEventListener('visibilitychange', () => Host.flush()); // anche quando si blocca il telefono

// ----- Chi guarda -----
const Viewer = {
    id: new URLSearchParams(location.search).get('guarda'),
    status: 'connecting',   // connecting | live | lost | ended
    source: null,
    timer: 0,
    onChange() {},          // lo imposta script.js: riceve i dati nuovi, oppure null se cambia solo lo stato

    open() {
        clearTimeout(this.timer);
        this.source?.close();
        const es = this.source = new EventSource(gameURL(this.id));
        es.addEventListener('put', e => {
            const { path, data } = JSON.parse(e.data);
            if (path !== '/') return this.retry(0); // non dovrebbe succedere: si rilegge tutto
            if (!data) { this.status = 'ended'; return this.onChange(null); }
            this.status = 'live';
            this.onChange(JSON.parse(data.dati));
        });
        es.addEventListener('cancel', () => this.retry(4000));
        es.onerror = () => this.retry(4000);
    },
    retry(ms) {
        this.source?.close();
        clearTimeout(this.timer);
        if (this.status === 'live') { this.status = 'lost'; this.onChange(null); }
        this.timer = setTimeout(() => this.open(), ms);
    },
    start() {
        this.open();
        // il telefono chiude la connessione quando si cambia app: al ritorno si riapre
        document.addEventListener('visibilitychange', () => { if (!document.hidden) this.open(); });
        window.addEventListener('online', () => this.open());
        window.addEventListener('offline', () => this.retry(4000));
    }
};
