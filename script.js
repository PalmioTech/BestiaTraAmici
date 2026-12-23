// ===== Stato =====
const LS_KEY = 'bestia-counter-html-v11'; // invariata: le partite già salvate si riaprono

const emptyRound = () => ({
    active: false,
    basePot: 0,
    starters: [],               // id di chi gioca subito
    groups: [],                 // rientri: [{id, memberIds:[]}], con un solo id = rientra da solo
    winners: [null, null, null] // chi ha vinto le tre prese (id giocatore o id gruppo)
});

const state = {
    players: [],      // [{id,name,total}] in ordine di tavolo
    gone: [],         // chi ha lasciato la partita ma ha mani nello storico
    pot: 0,           // bestia nel piatto
    hands: [],        // [{base, deltas:{playerId:+/-}}], si aggiunge solo in fondo
    history: [],      // fotografie per "Annulla"
    locked: false,    // false = si stanno scegliendo i giocatori
    gameStake: 0.30,
    dealerIndex: 0,
    round: emptyRound(),
    view: 'setup'
};

// Dati che servono solo alla schermata aperta (non si salvano)
let picked = [];      // nomi toccati nella schermata dei rientri
let lastReport = null;
let message = '';

// ===== Utilità =====
const $ = id => document.getElementById(id);
const uid = () => Math.random().toString(36).slice(2, 9);
const cents = euro => Math.round(Number(euro) * 100);
const money = c => (c / 100).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const euro = c => `€\u00a0${money(c)}`;
const signed = c => c === 0 ? '0,00' : (c > 0 ? '+' : '−') + money(Math.abs(c));
const tone = c => c > 0 ? 'win' : c < 0 ? 'lose' : 'zero';
const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

const everyone = () => [...state.players, ...state.gone];
const nameOf = id => everyone().find(p => p.id === id)?.name || '?';
const joinNames = ids => {
    const n = ids.map(nameOf);
    return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' e ' + n.at(-1);
};
const currentDealer = () => state.players[state.dealerIndex % state.players.length] || null;
const canEditPlayers = () => !state.round.active && cents(state.pot) === 0;

// ===== Salvataggio =====
const WATCHING = Boolean(Viewer.id); // aperta dal QR: si guarda soltanto

// Quello che vede chi segue la partita
const liveData = () => ({
    players: state.players.map(({ id, name }) => ({ id, name })),
    gone: state.gone.map(({ id, name }) => ({ id, name })),
    pot: state.pot,
    hands: state.hands,
    locked: state.locked,
    gameStake: state.gameStake,
    dealerIndex: state.dealerIndex,
    playing: state.round.active ? entities().map(e => e.memberIds) : null
});

function save() {
    if (WATCHING) return; // la partita salvata su questo telefono non si tocca
    const { players, gone, pot, hands, history, locked, gameStake, dealerIndex, round, view } = state;
    try {
        localStorage.setItem(LS_KEY, JSON.stringify({ players, gone, pot, hands, history, locked, gameStake, dealerIndex, round, view }));
    } catch { /* memoria piena o navigazione privata: si gioca lo stesso */ }
    Host.publish(liveData());
}

function load() {
    try {
        const v = JSON.parse(localStorage.getItem(LS_KEY));
        if (!v) return;
        state.players = v.players || [];
        state.gone = v.gone || [];
        state.pot = +v.pot || 0;
        state.hands = v.hands || [];
        state.history = v.history || [];
        state.locked = !!v.locked;
        state.gameStake = +v.gameStake || 0.30;
        state.dealerIndex = Number.isInteger(v.dealerIndex) ? v.dealerIndex : 0;
        if (v.round?.active) state.round = v.round;

        // si riparte dal punto in cui ci si era fermati, anche a metà mano
        const steps = ['who', 'reentry', 'tricks'];
        if (!state.locked) state.view = 'setup';
        else if (state.round.active) state.view = steps.includes(v.view) ? v.view : 'who';
        else state.view = 'game';
        recomputeTotals();
    } catch { /* dati illeggibili: si parte da una partita nuova */ }
}

function recomputeTotals() {
    everyone().forEach(p => {
        p.total = state.hands.reduce((sum, h) => sum + cents(h.deltas[p.id] || 0), 0) / 100;
    });
}

// ===== Annulla =====
// Prima di ogni modifica si fotografa la partita; annullare rimette la fotografia.
function snapshot() {
    return {
        players: state.players.map(p => ({ ...p })),
        gone: state.gone.map(p => ({ ...p })),
        pot: state.pot,
        handsCount: state.hands.length,
        locked: state.locked,
        gameStake: state.gameStake,
        dealerIndex: state.dealerIndex
    };
}
function restore(s) {
    state.players = s.players;
    state.gone = s.gone;
    state.pot = s.pot;
    state.hands = state.hands.slice(0, s.handsCount);
    state.locked = s.locked;
    state.gameStake = s.gameStake;
    state.dealerIndex = s.dealerIndex;
    state.round = emptyRound();
    recomputeTotals();
}
function remember() {
    state.history.unshift(snapshot());
    if (state.history.length > 200) state.history.pop();
}
function undo() {
    const s = state.history.shift();
    if (!s) return;
    restore(s);
    go(state.locked ? 'game' : 'setup');
}

// ===== Giocatori =====
function addPlayer(name) {
    const nm = name.trim();
    if (!nm || !canEditPlayers()) return;
    if (state.players.some(p => p.name.toLowerCase() === nm.toLowerCase())) {
        message = `${nm} è già al tavolo. Usa un nome diverso.`;
        return;
    }
    remember();
    // chi aveva lasciato e torna riprende il suo punteggio
    const back = state.gone.find(p => p.name.toLowerCase() === nm.toLowerCase());
    state.gone = state.gone.filter(p => p !== back);
    state.players.push(back || { id: uid(), name: nm, total: 0 });
}

function removePlayer(id) {
    if (!canEditPlayers()) return;
    const i = state.players.findIndex(p => p.id === id);
    if (i < 0) return;
    remember();
    const [p] = state.players.splice(i, 1);
    // chi ha già giocato resta nello storico e nei conti
    if (state.hands.some(h => id in h.deltas)) state.gone.push(p);
    // il turno di mazziere resta alla persona giusta
    if (i < state.dealerIndex) state.dealerIndex--;
    if (state.dealerIndex >= state.players.length) state.dealerIndex = 0;
}

function movePlayer(id, step) {
    if (!canEditPlayers()) return;
    const a = state.players.findIndex(p => p.id === id), b = a + step;
    if (a < 0 || b < 0 || b >= state.players.length) return;
    remember();
    const dealerId = currentDealer().id;
    [state.players[a], state.players[b]] = [state.players[b], state.players[a]];
    // a partita iniziata il mazziere non cambia; prima di iniziare è sempre il primo della lista
    state.dealerIndex = state.locked ? state.players.findIndex(p => p.id === dealerId) : 0;
}

function startGame() {
    const stake = cents(String($('stake').value).replace(',', '.'));
    if (!(stake > 0)) { message = 'Scrivi una posta maggiore di zero, per esempio 0,30.'; return render(); }
    if (state.players.length < 2) { message = 'Servono almeno 2 giocatori.'; return render(); }
    remember();
    state.gameStake = stake / 100;
    state.locked = true;
    go('game');
}

// ===== Mano =====
function startRound() {
    if (state.round.active || state.players.length < 2) return;
    remember();
    const base = cents(state.pot) > 0 ? state.pot : state.gameStake;
    state.round = { ...emptyRound(), active: true, basePot: base };
    state.pot = base;
    picked = [];
    go('who');
}

// Chi gioca: quelli partiti subito più i rientri (un gruppo conta come uno)
function entities() {
    const order = tableOrder().map(p => p.id);
    return [
        ...order.filter(id => state.round.starters.includes(id)).map(id => ({ id, memberIds: [id] })),
        ...state.round.groups
    ];
}

// si parla a partire da chi siede dopo il mazziere
function tableOrder() {
    const n = state.players.length;
    return state.players.map((_, k) => state.players[(state.dealerIndex + 1 + k) % n]);
}

function toggleStarter(id) {
    const r = state.round;
    r.starters = r.starters.includes(id) ? r.starters.filter(x => x !== id) : [...r.starters, id];
    r.groups = r.groups.filter(g => !g.memberIds.includes(id));
    r.winners = [null, null, null];
}

const playersOut = () => tableOrder().map(p => p.id)
    .filter(id => !state.round.starters.includes(id) && !state.round.groups.some(g => g.memberIds.includes(id)));

function afterWho() {
    picked = [];
    if (state.round.starters.length === 0) return skipHand();
    if (state.round.starters.length === state.players.length) return go('tricks');
    go('reentry');
}

function afterReentry() {
    // uno solo ha le carte buone e nessuno rientra: la mano non si gioca
    if (entities().length < 2) return skipHand();
    go('tricks');
}

// Divide una cifra in centesimi senza perderne: quelli che avanzano vanno a caso
function randomSplit(total, ids) {
    const base = Math.floor(total / ids.length);
    let rest = total - base * ids.length;
    const shuffled = [...ids];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return Object.fromEntries(shuffled.map(id => [id, base + (rest-- > 0 ? 1 : 0)]));
}

// Valore delle tre prese: la somma è sempre uguale al piatto
function trickValues(base) {
    const third = Math.floor(base / 3), rest = base % 3;
    return [0, 1, 2].map(i => third + (i < rest ? 1 : 0));
}

// Esito della mano, usato sia per l'anteprima sia per la chiusura
function outcome() {
    const base = cents(state.round.basePot), values = trickValues(base);
    const list = entities().map(e => {
        const won = state.round.winners.map((w, i) => w === e.id ? i : -1).filter(i => i >= 0);
        return { ...e, tricks: won.length, prize: won.reduce((s, i) => s + values[i], 0) };
    });
    const losers = list.filter(e => e.tricks === 0);
    return { base, list, losers, nextPot: losers.length ? losers.length * base + cents(state.gameStake) : 0 };
}

function closeHand(base, deltaCents, nextPot) {
    const deltas = {};
    for (const id in deltaCents) deltas[id] = deltaCents[id] / 100;
    state.hands.push({ base: base / 100, deltas });
    state.pot = nextPot / 100;
    state.dealerIndex = (state.dealerIndex + 1) % state.players.length;
    state.round = emptyRound();
    recomputeTotals();
}

function settleAndClose() {
    if (!state.round.active || state.round.winners.includes(null)) return;
    const { base, list, losers, nextPot } = outcome();
    const dealer = currentDealer(), stake = cents(state.gameStake);
    const delta = {}, rows = {};
    const add = (id, c, kind) => {
        delta[id] = (delta[id] || 0) + c;
        if (kind) (rows[id] ??= { win: 0, lose: 0 })[kind] += c;
    };

    list.forEach(e => {
        if (e.tricks) Object.entries(randomSplit(e.prize, e.memberIds)).forEach(([id, c]) => add(id, c, 'win'));
        else Object.entries(randomSplit(base, e.memberIds)).forEach(([id, c]) => add(id, -c, 'lose'));
    });
    add(dealer.id, -stake); // la posta del mazziere

    lastReport = { rows, base, nextPot, losers: losers.map(e => e.memberIds), dealer: dealer.name, stake };
    closeHand(base, delta, nextPot);
    go('result');
}

// Mano non giocata (nessuno, o uno solo, vuole giocare):
// il mazziere mette la posta, il piatto cresce e le carte passano al prossimo
function skipHand() {
    const base = cents(state.round.basePot), stake = cents(state.gameStake), dealer = currentDealer();
    lastReport = { rows: {}, base, nextPot: base + stake, losers: [], dealer: dealer.name, stake, skipped: true };
    closeHand(base, { [dealer.id]: -stake }, base + stake);
    go('result');
}

// ===== Conti finali =====
function computeSettlements() {
    const all = everyone().map(p => ({ name: p.name, c: cents(p.total) }));
    const creditors = all.filter(p => p.c > 0).sort((a, b) => b.c - a.c);
    const debtors = all.filter(p => p.c < 0).sort((a, b) => a.c - b.c);
    const transfers = [];
    let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
        const pay = Math.min(-debtors[i].c, creditors[j].c);
        transfers.push({ from: debtors[i].name, to: creditors[j].name, c: pay });
        debtors[i].c += pay;
        creditors[j].c -= pay;
        if (debtors[i].c === 0) i++;
        if (creditors[j].c === 0) j++;
    }
    // quello che resta è la bestia già pagata ma non ancora vinta
    const toPot = debtors.filter(d => d.c < 0).map(d => ({ from: d.name, c: -d.c }));
    return { transfers, toPot };
}

// ===== Nuova partita =====
function resetGame(keepPlayers) {
    const players = keepPlayers ? state.players.map(p => ({ ...p, total: 0 })) : [];
    Object.assign(state, {
        players, gone: [], pot: 0, hands: [], history: [], locked: false, dealerIndex: 0, round: emptyRound()
    });
    go('setup');
}

// ===== Piatto (sempre visibile) =====
let shownPot = null;
function renderPot() {
    const pot = cents(state.pot), stake = cents(state.gameStake), dealer = currentDealer();
    const text = money(pot);
    $('potVal').textContent = text;
    $('pot').classList.toggle('idle', !state.locked);
    $('pot').style.setProperty('--digits', text.length);
    $('potDealer').textContent = state.locked && dealer ? `Fa le carte ${dealer.name}` : '';

    if (WATCHING && !watched) $('potNote').textContent = '';
    else if (!state.locked) $('potNote').textContent = 'La partita non è ancora iniziata.';
    else if (pot === 0) $('potNote').textContent = `La prossima mano parte da ${euro(stake)}.`;
    else {
        const [first, , last] = trickValues(pot);
        const each = first === last ? euro(first) : `${euro(last)} o ${euro(first)}`;
        $('potNote').textContent = `Ogni presa vale ${each}. Chi fa bestia paga ${euro(pot)}.`;
    }

    // una moneta per ogni posta contenuta nel piatto
    const n = Math.min(40, Math.round(pot / stake));
    const box = $('potCoins');
    while (box.children.length > n) box.lastChild.remove();
    while (box.children.length < n) box.append(document.createElement('i'));

    if (shownPot !== null && shownPot !== pot) {
        const el = $('potVal');
        el.classList.remove('bump');
        void el.offsetWidth;
        el.classList.add('bump');
    }
    shownPot = pot;
}

// ===== Installazione su iPhone =====
// Safari non propone da solo l'installazione: lo spieghiamo noi, solo a chi non l'ha ancora fatta.
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isInstalled = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const installHint = () => !isIOS || isInstalled ? '' : `
    <div class="install">
        <h3>Usala come un’app</h3>
        <p>Tocca Condividi, poi “Aggiungi alla schermata Home”. Fallo prima di iniziare: l’app installata parte da una partita vuota.</p>
    </div>`;

// ===== Condivisione in diretta =====
const shareLabel = () => ({ live: 'In diretta', waiting: 'In attesa di rete', connecting: 'Mi collego…', error: 'Codice scaduto' }[Host.status] || 'Condividi');
const shareStatus = () => Host.status === 'live' ? 'In diretta: ogni mano arriva subito a chi guarda.'
    : Host.status === 'waiting' ? 'Manca la rete. Continuate a giocare: chi guarda si aggiorna appena torna.'
    : 'Mi collego…';
const shareButton = () => liveReady()
    ? `<button type="button" data-act="share" id="shareBtn" class="live" data-status="${Host.status}">${shareLabel()}</button>` : '';

Host.onStatus = () => {
    const b = $('shareBtn');
    if (b) { b.textContent = shareLabel(); b.dataset.status = Host.status; }
    if ($('shareStatus') && Host.status !== 'error') $('shareStatus').textContent = shareStatus();
    else if (state.view === 'share' && Host.status === 'error') render();
};

function qrSvg(text) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount(), q = 4; // q = bordo bianco richiesto dai lettori
    let d = '';
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + q} ${y + q}h1v1h-1z`;
    return `<svg viewBox="0 0 ${n + 2 * q} ${n + 2 * q}" role="img" aria-label="Codice QR per seguire la partita" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h${n + 2 * q}v${n + 2 * q}H0z"/><path d="${d}"/></svg>`;
}

async function shareStart() {
    const done = Host.start(liveData());
    render();
    if (!await done) message = 'Non riesco a collegarmi. Controlla la rete e riprova.';
    if (state.view === 'share') render(true);
}
async function shareSend() {
    const url = Host.link();
    try {
        if (navigator.share) return await navigator.share({ title: 'Bestia in diretta', url });
        await navigator.clipboard.writeText(url);
        message = 'Link copiato.';
    } catch (e) {
        if (e.name === 'AbortError') return; // ha chiuso il menu di condivisione
        message = `Copia questo link: ${url}`;
    }
    render();
}
async function shareStop() {
    try { await Host.stop(); } catch { message = 'Serve la rete per interrompere la condivisione. Riprova tra poco.'; }
    render(true);
}

// ----- Chi guarda -----
let watched = false;      // è arrivata almeno una volta la partita?
let playing = null;       // chi sta giocando la mano in corso
let watchedAt = null;

const watchBadge = () => {
    const at = watchedAt?.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
    const text = { live: 'In diretta', ended: 'Condivisione terminata' }[Viewer.status] || `Senza rete dalle ${at}`;
    return `<p class="live" data-status="${Viewer.status}" role="status">${text}</p>`;
};
const watchPlaying = () => {
    if (!state.locked) return '<p class="intro">La partita sta per iniziare.</p>';
    if (!playing) return '';
    if (!playing.length) return '<p class="intro">Mano in corso: si decide chi gioca.</p>';
    return `<p class="intro">Mano in corso. ${playing.length === 1 ? 'Gioca' : 'Giocano'}: ${playing.map(ids => esc(joinNames(ids)) + (ids.length > 1 ? ' (insieme)' : '')).join(', ')}.</p>`;
};
const watchWaiting = () => Viewer.status === 'ended'
    ? screen('Partita non trovata', 'La condivisione è stata interrotta o il link non è completo. Chiedi un codice nuovo a chi segna i punti.', '',
        btn('leaveWatch', 'Apri il contatore', 'main'))
    : screen('Mi collego alla partita…', 'Se ci mette troppo, controlla la rete.', '', '');

function startWatching() {
    state.view = 'game';
    Viewer.onChange = data => {
        if (data) {
            Object.assign(state, {
                players: data.players, gone: data.gone, pot: data.pot, hands: data.hands,
                locked: data.locked, gameStake: data.gameStake, dealerIndex: data.dealerIndex
            });
            playing = data.playing;
            watched = true;
            recomputeTotals();
        }
        if (Viewer.status !== 'lost') watchedAt = new Date();
        render();
    };
    if (liveReady()) Viewer.start();
    else Viewer.status = 'ended';
    render();
}

// ===== Schermate =====
const btn = (act, label, cls = '', extra = '') => `<button type="button" data-act="${act}" class="${cls}" ${extra}>${label}</button>`;
const screen = (title, intro, body, foot) => `
    <div class="body">
        <h2 tabindex="-1">${title}</h2>
        ${intro ? `<p class="intro">${intro}</p>` : ''}
        ${body}
        ${message ? `<p class="message" role="alert">${esc(message)}</p>` : ''}
    </div>
    <div class="foot">${foot}</div>`;

function playersEditor() {
    const ok = canEditPlayers(), off = ok ? '' : 'disabled';
    const rows = state.players.map((p, i) => `
        <li>
            <input data-rename="${p.id}" value="${esc(p.name)}" maxlength="20" aria-label="Nome del giocatore ${i + 1}" />
            ${btn('up', '↑', 'square', `data-id="${p.id}" aria-label="Sposta su ${esc(p.name)}" ${ok && i > 0 ? '' : 'disabled'}`)}
            ${btn('down', '↓', 'square', `data-id="${p.id}" aria-label="Sposta giù ${esc(p.name)}" ${ok && i < state.players.length - 1 ? '' : 'disabled'}`)}
            ${btn('remove', '×', 'square danger', `data-id="${p.id}" aria-label="Togli ${esc(p.name)}" ${off}`)}
        </li>`).join('');
    return `
        <form class="add" id="addForm">
            <input id="newName" placeholder="Nome del giocatore" aria-label="Nome del giocatore" maxlength="20" autocomplete="off" enterkeyhint="done" ${off} />
            <button ${off}>Aggiungi</button>
        </form>
        <ol class="editor">${rows}</ol>`;
}

function historyTable() {
    if (!state.hands.length) return '';
    const cols = everyone();
    const rows = state.hands.map((h, i) => `<tr><th scope="row">${i + 1}</th>${cols.map(p => {
        const c = cents(h.deltas[p.id] || 0);
        return `<td class="${tone(c)}">${c ? signed(c) : '–'}</td>`;
    }).join('')}</tr>`).reverse().join('');
    return `
        <h3>Mani giocate</h3>
        <div class="scroll" tabindex="0" role="region" aria-label="Mani giocate">
            <table><thead><tr><th scope="col">Mano</th>${cols.map(p => `<th scope="col">${esc(p.name)}</th>`).join('')}</tr></thead>
            <tbody>${rows}</tbody></table>
        </div>`;
}

const views = {
    setup: () => screen('Chi si siede al tavolo?',
        'Mettili nell’ordine in cui sono seduti. Il primo fa le carte.',
        `${playersEditor()}
        <label class="stake">Posta del mazziere
            <span><b>€</b><input id="stake" inputmode="decimal" autocomplete="off" value="${money(cents(state.gameStake))}" /></span>
        </label>
        ${installHint()}`,
        `${state.history.length ? btn('undo', 'Annulla') : ''}
        ${btn('startGame', 'Inizia la partita', 'main', state.players.length < 2 ? 'disabled' : '')}`),

    game: () => {
        if (WATCHING && !watched) return watchWaiting();
        const dealer = currentDealer();
        const row = p => `<li class="${p === dealer ? 'dealer' : ''}">
            <span>${esc(p.name)}${p === dealer ? '<small>fa le carte</small>' : ''}${state.gone.includes(p) ? '<small>ha lasciato</small>' : ''}</span>
            <b class="${tone(cents(p.total))}">${signed(cents(p.total))}</b></li>`;
        return `
        <div class="body">
            <div class="title-row">
                <h2 tabindex="-1">Punteggio</h2>
                ${WATCHING ? watchBadge() : shareButton()}
            </div>
            ${WATCHING ? watchPlaying() : ''}
            <ul class="scores">${everyone().map(row).join('')}</ul>
            ${historyTable()}
            ${WATCHING ? '' : btn('confirmReset', 'Nuova partita', 'link')}
        </div>
        ${WATCHING ? `<div class="foot">${btn('accounts', 'Vedi i conti', 'main')}</div>` : `
        <div class="foot game">
            ${btn('accounts', 'Conti')}
            ${btn('players', 'Giocatori')}
            ${btn('undo', 'Annulla', '', state.history.length ? '' : 'disabled')}
            ${btn('startRound', 'Gioca la mano', 'main', state.players.length < 2 ? 'disabled' : '')}
        </div>`}`;
    },

    who: () => {
        const n = state.round.starters.length;
        return screen('Chi gioca?', 'Tocca chi resta in gioco. Si parla da chi siede dopo il mazziere.',
            `<div class="picks">${tableOrder().map(p =>
                btn('starter', esc(p.name), 'pick', `data-id="${p.id}" aria-pressed="${state.round.starters.includes(p.id)}"`)).join('')}</div>`,
            `${btn('cancelRound', 'Annulla mano')}${btn('afterWho', n ? 'Avanti' : 'Non gioca nessuno', 'main')}`);
    },

    reentry: () => {
        const out = playersOut();
        const alone = entities().length < 2;
        const inside = state.round.groups.map(g => `<li>
            <span>${esc(joinNames(g.memberIds))}<small>${g.memberIds.length > 1 ? 'insieme' : 'da solo'}</small></span>
            ${btn('ungroup', '×', 'square', `data-id="${g.id}" aria-label="Togli ${esc(joinNames(g.memberIds))}"`)}</li>`).join('');
        const label = picked.length === 0 ? 'Tocca uno o più nomi'
            : picked.length === 1 ? `${esc(joinNames(picked))} rientra da solo`
            : `${esc(joinNames(picked))} rientrano insieme`;
        return screen('Qualcuno rientra?', (alone ? `Per ora gioca solo ${esc(joinNames(state.round.starters))}: se nessuno rientra, la mano non si gioca. ` : '')
            + 'Tocca un nome per farlo rientrare da solo, o più nomi per farli rientrare insieme.',
            `${out.length ? `<div class="picks">${out.map(id =>
                btn('pick', esc(nameOf(id)), 'pick', `data-id="${id}" aria-pressed="${picked.includes(id)}"`)).join('')}</div>
                ${btn('group', label, 'wide', picked.length ? '' : 'disabled')}` : ''}
            <h3>In gioco</h3>
            <ul class="inside">${state.round.starters.map(id => `<li><span>${esc(nameOf(id))}</span></li>`).join('')}${inside}</ul>`,
            `${btn('toWho', 'Indietro')}${btn('afterReentry', state.round.groups.length ? 'Avanti' : alone ? 'La mano non si gioca' : 'Nessuno rientra', 'main')}`);
    },

    tricks: () => {
        const { base, list, nextPot } = outcome();
        const done = !state.round.winners.includes(null);
        const rows = list.map(e => {
            const name = esc(joinNames(e.memberIds));
            const res = !done ? '' : e.tricks ? `<b class="win">${signed(e.prize)}</b>` : `<b class="lose">Bestia ${signed(-base)}</b>`;
            return `<div class="trick-row"><p>${name}${res}</p>${[0, 1, 2].map(i =>
                btn('trick', `${i + 1}ª`, 'trick', `data-id="${e.id}" data-i="${i}" aria-pressed="${state.round.winners[i] === e.id}" aria-label="${i + 1}ª presa a ${name}"`)).join('')}</div>`;
        }).join('');
        return screen('Chi ha fatto le prese?', 'Per ogni presa tocca chi l’ha vinta.',
            `<div class="tricks">${rows}</div>
            ${done ? `<p class="next">Prossimo piatto: <b>${nextPot ? euro(nextPot) : 'vuoto'}</b></p>` : ''}`,
            `${btn('backFromTricks', 'Indietro')}${btn('settle', 'Chiudi la mano', 'main', done ? '' : 'disabled')}`);
    },

    result: () => {
        const r = lastReport;
        const title = r.skipped ? 'Mano non giocata'
            : !r.losers.length ? 'Nessuna bestia'
            : r.losers.length === 1 ? (r.losers[0].length > 1 ? `Bestia per ${esc(joinNames(r.losers[0]))}` : `${esc(joinNames(r.losers[0]))} fa bestia`)
            : `${r.losers.length} bestie`;
        const intro = r.nextPot ? `Il piatto passa da ${euro(r.base)} a ${euro(r.nextPot)}.` : `Il piatto da ${euro(r.base)} è stato diviso.`;
        const rows = Object.entries(r.rows).map(([id, v]) => {
            const c = v.win + v.lose;
            return `<li><span>${esc(nameOf(id))}</span><b class="${tone(c)}">${signed(c)}</b></li>`;
        }).join('');
        return screen(title, intro,
            `<ul class="scores">${rows}</ul><p class="intro">${esc(r.dealer)} ha messo la posta di ${euro(r.stake)}. Ora fa le carte ${esc(currentDealer().name)}.</p>`,
            `${btn('undo', 'Annulla mano')}${btn('home', 'Vai al punteggio', 'main')}`);
    },

    share: () => {
        if (!Host.share) {
            const busy = Host.status === 'connecting';
            return screen('Fai seguire la partita',
                'Gli altri inquadrano un codice QR e vedono piatto, punteggi e mani in tempo reale. Possono solo guardare. Nomi e punteggi vanno online, visibili a chi ha il codice.',
                '',
                `${btn('home', 'Indietro')}${btn('shareStart', busy ? 'Un attimo…' : 'Crea il codice QR', 'main', busy ? 'disabled' : '')}`);
        }
        const broken = Host.status === 'error';
        return screen(broken ? 'Questo codice non funziona più' : 'Inquadra per seguire',
            broken ? 'Interrompi la condivisione e crea un codice nuovo.' : 'Basta la fotocamera del telefono, non c’è niente da installare.',
            broken ? '' : `<div class="qr">${qrSvg(Host.link())}</div>
                <p class="share-status" id="shareStatus" role="status">${shareStatus()}</p>
                <div class="stack">
                    ${btn('shareSend', 'Manda il link')}
                    ${btn('shareStop', 'Interrompi la condivisione', 'danger')}
                </div>`,
            broken ? btn('shareForget', 'Interrompi la condivisione', 'main') : btn('home', 'Torna al punteggio', 'main'));
    },

    accounts: () => {
        const { transfers, toPot } = computeSettlements();
        const line = (from, to, c) => `<li><span>${esc(from)}<small>dà a</small>${esc(to)}</span><b>${euro(c)}</b></li>`;
        const left = toPot.reduce((s, t) => s + t.c, 0);
        return screen('Conti', transfers.length || toPot.length ? 'Se la partita finisse adesso:' : 'Nessuno deve niente a nessuno.',
            `${transfers.length ? `<ul class="scores">${transfers.map(t => line(t.from, t.to, t.c)).join('')}</ul>` : ''}
            ${toPot.length ? `<h3>Ancora nel piatto</h3>
                <p class="intro">Questi ${euro(left)} sono già stati persi ma nessuno li ha ancora vinti. Giocate finché il piatto si svuota, oppure decidete come dividerli.</p>
                <ul class="scores">${toPot.map(t => `<li><span>${esc(t.from)}<small>mette nel piatto</small></span><b>${euro(t.c)}</b></li>`).join('')}</ul>` : ''}`,
            btn('home', 'Torna al punteggio', 'main'));
    },

    players: () => screen('Giocatori',
        canEditPlayers() ? 'Chi lascia il tavolo resta nei conti con il suo punteggio.'
            : 'Ora puoi solo correggere i nomi. Per aggiungere, togliere o spostare qualcuno il piatto deve essere vuoto.',
        playersEditor(), btn('home', 'Torna al punteggio', 'main')),

    confirmReset: () => screen('Nuova partita?', 'Punteggi, piatto e mani giocate si cancellano e non si possono recuperare.',
        `<div class="stack">
            ${btn('resetKeep', 'Ricomincia con gli stessi giocatori')}
            ${btn('resetAll', 'Cancella anche i giocatori', 'danger')}
        </div>`,
        btn('home', 'Continua questa partita', 'main'))
};

function render(resetScroll = false) {
    const old = $('view').querySelector('.body')?.scrollTop || 0;
    $('view').innerHTML = views[state.view]();
    $('view').querySelector('.body').scrollTop = resetScroll ? 0 : old;
    renderPot();
    message = '';
    save();
    keepAwake();
}
function go(view) {
    state.view = view;
    render(true);
    $('view').querySelector('h2').focus({ preventScroll: true });
}

// ===== Schermo acceso durante la partita =====
let wakeLock = null;
async function keepAwake() {
    if (!('wakeLock' in navigator) || document.hidden) return;
    try {
        if (state.locked && !wakeLock) {
            wakeLock = 'pending';
            wakeLock = await navigator.wakeLock.request('screen');
            wakeLock.addEventListener('release', () => { wakeLock = null; });
        } else if (!state.locked && wakeLock?.release) await wakeLock.release();
    } catch { wakeLock = null; } // es. risparmio energetico
}
document.addEventListener('visibilitychange', keepAwake);

// ===== Tocchi =====
const actions = {
    undo, startGame, startRound, afterWho, afterReentry,
    settle: settleAndClose,
    home: () => go('game'),
    accounts: () => go('accounts'),
    share: () => go('share'),
    shareStart, shareSend, shareStop,
    shareForget: () => { Host.forget(); render(true); },
    leaveWatch: () => { location.href = location.pathname; },
    players: () => go('players'),
    confirmReset: () => go('confirmReset'),
    resetKeep: () => resetGame(true),
    resetAll: () => resetGame(false),
    cancelRound: undo, // rimette tutto com'era prima di iniziare la mano
    toWho: () => go('who'),
    backFromTricks: () => go(state.round.starters.length === state.players.length ? 'who' : 'reentry'),
    up: d => { movePlayer(d.id, -1); render(); },
    down: d => { movePlayer(d.id, 1); render(); },
    remove: d => { removePlayer(d.id); render(); },
    starter: d => { toggleStarter(d.id); render(); },
    pick: d => { picked = picked.includes(d.id) ? picked.filter(x => x !== d.id) : [...picked, d.id]; render(); },
    group: () => {
        state.round.groups.push({ id: 'g' + uid(), memberIds: picked });
        state.round.winners = [null, null, null];
        picked = [];
        render();
    },
    ungroup: d => {
        state.round.groups = state.round.groups.filter(g => g.id !== d.id);
        state.round.winners = [null, null, null];
        render();
    },
    trick: d => { state.round.winners[d.i] = d.id; render(); }
};

document.addEventListener('DOMContentLoaded', () => {
    const view = $('view');
    view.addEventListener('click', e => {
        const b = e.target.closest('button[data-act]');
        if (!b) return;
        const { act, id, i } = b.dataset;
        if (WATCHING && !['accounts', 'home', 'leaveWatch'].includes(act)) return;
        const typedStake = $('stake')?.value;
        actions[act]({ ...b.dataset });
        if ($('stake') && typedStake !== undefined && act !== 'undo') $('stake').value = typedStake;
        // dopo il ridisegno il fuoco torna sullo stesso pulsante (tastiera e lettori di schermo)
        if (id) [...view.querySelectorAll(`[data-act="${act}"]`)].find(x => x.dataset.id === id && x.dataset.i === i)?.focus({ preventScroll: true });
    });
    view.addEventListener('submit', e => {
        e.preventDefault();
        const typedStake = $('stake')?.value;
        addPlayer($('newName').value);
        render();
        if ($('stake')) $('stake').value = typedStake;
        $('newName').focus();
    });
    view.addEventListener('change', e => {
        const p = state.players.find(x => x.id === e.target.dataset.rename);
        if (!p) return;
        const nm = e.target.value.trim();
        if (nm && nm !== p.name) { remember(); p.name = nm; }
        e.target.value = p.name;
        renderPot();
        save();
    });

    if (WATCHING) startWatching();
    else {
        load();
        Host.load();
        render();
    }

    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
});
