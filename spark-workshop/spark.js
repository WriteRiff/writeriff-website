/* The Spark Cards page (#1040). Everything typed is shown as plain text (textContent only), kept in this browser until the server has it,
 * and saved to the account. This file is public: it holds no cards, names or addresses. */
(() => {
  'use strict';
  if (window.top !== window.self) return; // never inside someone else's page
  const { supabaseUrl: URL_, supabaseKey: KEY } = window.WR_CONFIG, SERVER = URL_ + '/functions/v1/writeriff-spark-workshop-dev', SESSION = 'wr-spark-web:session', KEPT = 'wr-spark-web:v1:';
  const $ = id => document.getElementById(id), phone = matchMedia('(max-width: 800px)'), IDEAS = 'ideas';
  const FIELDS = ['kind', 'group', 'title', 'body', 'original'], same = (a, b) => FIELDS.every(f => a[f] === b[f]);
  const newId = () => 'bf_' + [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); return true; } catch { return false; } }, drop(k) { try { localStorage.removeItem(k); } catch { /* nothing kept */ } } };
  const wait = ms => new Promise(done => setTimeout(done, ms));
  /** An element. Text children are always text, never HTML. */
  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) if (v === undefined || v === null || v === false) continue; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v);
    el.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
    return el;
  }

  /* ---------- signing in ---------- */
  let session = null;
  const readSession = () => { try { const s = JSON.parse(store.get(SESSION)); return s && s.access && s.refresh && s.user ? s : null; } catch { return null; } };
  async function authCall(path, body, bearer) {
    const r = await fetch(URL_ + '/auth/v1/' + path, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  }
  function keepSession(data) {
    session = { access: data.access_token, refresh: data.refresh_token, until: Date.now() + (data.expires_in || 3600) * 1000, user: data.user.id };
    store.set(SESSION, JSON.stringify(session));
  }
  const locked = run => navigator.locks ? navigator.locks.request('wr-spark-web', run) : run();
  /** A working token, renewed when it's nearly over. Another tab may have renewed it first. */
  async function token(force) {
    const used = session && session.access;
    if (session && !force && session.until - Date.now() > 60000) return used;
    return locked(async () => {
      const latest = readSession();
      if (latest && session && latest.user !== session.user) throw { signin: true };
      if (latest && latest.access !== used && latest.until - Date.now() > 60000) { session = latest; return session.access; }
      const from = latest || session;
      if (!from) throw { signin: true };
      const { status, data } = await authCall('token?grant_type=refresh_token', { refresh_token: from.refresh });
      if (status === 200 && data.access_token) { keepSession(data); return session.access; }
      if (status >= 400 && status < 500 && status !== 429) throw { signin: true };
      throw { network: true };
    });
  }
  async function api(action, body = {}) {
    for (let again = false; ; again = true) {
      const access = await token(again);
      const r = await fetch(SERVER, { method: 'POST', headers: { apikey: KEY, Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...body }), signal: AbortSignal.timeout(25000) });
      if (r.status === 401) { if (again) throw { signin: true }; continue; }
      const data = await r.json();
      if (data.status || (r.ok && data.groups)) return data;
      throw { network: true };
    }
  }

  /* ---------- what's on the page ---------- */
  const items = new Map(), pending = new Map(); // pending: id -> { item, remove, due }
  let deck = null, decks = new Map(), deckCards = new Map(), exact = new Set(), sendTo = '', here = null, editing = null, trouble = null, storageBroken = false, ready = false, lastLoad = 0, justAdded = null;
  const mine = (kind, group) => [...items.values()].filter(i => i.kind === kind && (group === undefined || i.group === group)).sort((a, b) => a.made < b.made ? 1 : a.made > b.made ? -1 : a.id < b.id ? 1 : -1);
  const categories = () => mine('category').sort((a, b) => a.title.localeCompare(b.title));
  const nameOf = group => decks.get(group)?.name ?? items.get(group)?.title ?? 'My Category';
  const copyKey = (title, body) => title.trim() + '\n' + body.trim();
  const isCopy = (title, body, id, original) => {
    if (!title.trim() || !body.trim()) return false;
    const key = copyKey(title, body), from = original && deckCards.get(original);
    if (from ? copyKey(from[1], from[2]) === key : exact.has(key)) return true;
    return [...items.values()].some(i => i.kind === 'card' && i.id !== id && copyKey(i.title, i.body) === key);
  };
  const unsent = i => i.sentRevision !== i.revision || pending.has(i.id);
  const readyToSend = () => [...items.values()].filter(i => unsent(i) && (i.kind === 'idea' || (i.kind === 'card' && i.body))).length;

  /* ---------- saving ---------- */
  const keptKey = id => KEPT + session.user + ':' + id;
  function keep(id) {
    const p = pending.get(id);
    if (p) { storageBroken = !store.set(keptKey(id), JSON.stringify({ item: p.item, remove: !!p.remove })); } else store.drop(keptKey(id));
  }
  function change(id, patch, now) {
    const old = items.get(id) ?? { id, kind: 'card', group: '', title: '', body: '', original: '', revision: 0, sentRevision: null, made: new Date().toISOString() }, item = { ...old, ...patch };
    items.set(id, item);
    if (items.has(id) && same(old, item) && old.revision && !pending.has(id)) return item;
    pending.set(id, { item, due: Date.now() + (now ? 0 : 500) }); keep(id); showState(); if (now) wake?.(); void flush();
    return item;
  }
  function remove(id) {
    const item = items.get(id); if (!item) return;
    items.delete(id); pending.set(id, { item, remove: true, due: 0 }); keep(id); showState(); wake?.(); void flush();
  }
  const wire = i => ({ id: i.id, kind: i.kind, group: i.group, title: i.title, body: i.body, original: i.original, revision: i.revision });
  const fromServer = i => ({ id: i.id, kind: i.kind, group: i.group, title: i.title, body: i.body, original: i.original, revision: i.revision, sentRevision: i.sentRevision, made: i.createdAt });
  const tidy = i => ({ ...i, title: i.title.trim(), body: i.body.trim() });
  let flushing = null, pause = 0, wake = null;
  /** Sends what's waiting, one at a time, categories first. Resolves when nothing is left or it can't go on. */
  function flush() { return flushing ??= run().finally(() => { flushing = null; showState(); if (pending.size && !trouble) void flush(); }); }
  async function run() {
    if (trouble) return;
    while (pending.size && session) {
      const next = [...pending.values()].filter(p => !p.stuck).sort((a, b) => (a.item.kind === 'category' ? 0 : 1) - (b.item.kind === 'category' ? 0 : 1) || a.due - b.due)[0];
      if (!next) { trouble = 'stuck'; return; }
      if (next.due > Date.now()) { await new Promise(done => { wake = done; setTimeout(done, next.due - Date.now()); }); continue; }
      try { if (next.remove) await sendRemove(next); else await sendSave(next); pause = 0; }
      catch (e) {
        if (e && e.signin) { trouble = 'signin'; showSignIn('Please sign in again. Your words are kept in this browser.'); return; }
        if (e && e.stop) { trouble = e.stop; return; }
        trouble = 'network'; pause = Math.min(30000, (pause || 1500) * 2);
        setTimeout(() => { if (trouble === 'network') tryAgain(); }, pause);
        return;
      }
    }
  }
  function tryAgain() { for (const p of pending.values()) { p.due = 0; p.stuck = false; } trouble = null; showState(); return flush(); }
  const stopFor = status => { if (status === 'not_allowed') throw { stop: 'not_allowed' }; if (status === 'full') throw { stop: 'full' }; throw { network: true }; };
  async function sendSave(p) {
    const id = p.item.id, sent = p.item, a = await api('save', { item: wire(tidy(sent)) }), now = pending.get(id);
    if (!now) return;
    if (a.status === 'ok' || a.status === 'conflict' && same(fromServer(a.item), tidy(sent))) {
      const { revision, sentRevision } = a.item;
      now.item = { ...now.item, revision, sentRevision };
      if (now.remove) { keep(id); return; }
      items.set(id, { ...items.get(id), revision, sentRevision });
      if (sent.kind === 'category') for (const i of items.values()) if (i.group === id && i.sentRevision !== null) i.sentRevision = 0; // as the server does: sent under the old name
      if (sent.kind === 'category' && a.item.title !== sent.title.trim() && same(now.item, sent)) { // the name was taken on another computer
        now.item.title = sent.title = a.item.title; items.get(id).title = a.item.title; renderSide(); renderPage(true);
      }
      if (same(now.item, sent)) pending.delete(id);
      keep(id); refreshTags();
    } else if (a.status === 'gone') { now.item = { ...now.item, revision: 0, sentRevision: null }; if (!now.remove) items.set(id, now.item); keep(id); }
    else if (a.status === 'no_category') {
      const cat = items.get(sent.group);
      if (cat) items.set(cat.id, { ...cat, revision: 0 });
      change(sent.group, { kind: 'category', group: '', title: cat ? cat.title : 'My Category', body: '', original: '' }, true); renderSide();
      if (!pending.has(sent.group)) { pending.set(sent.group, { item: items.get(sent.group), due: 0 }); keep(sent.group); }
    } else if (a.status === 'conflict') {
      const theirs = fromServer(a.item);
      if (now.remove) { now.item = { ...now.item, revision: theirs.revision }; return; }
      if (sent.kind === 'category' || theirs.kind === 'category') { now.item = { ...now.item, revision: theirs.revision }; items.set(id, now.item); keep(id); return; }
      // Changed on another computer too: theirs stays where it is, and these words become a card of their own.
      pending.delete(id); keep(id); items.set(id, theirs);
      const copy = newId(); if (editing && editing.id === id) editing.id = copy; if (composer.id === id) composer.id = copy;
      change(copy, { ...now.item, id: copy, revision: 0, sentRevision: null, made: new Date().toISOString() }, true);
      say('That card was also changed somewhere else, so both versions are kept.'); renderPage(true);
    } else if (a.status === 'invalid') { now.stuck = true; }
    else stopFor(a.status);
  }
  async function sendRemove(p) {
    const id = p.item.id, a = await api('remove', { id, revision: p.item.revision }), now = pending.get(id);
    if (a.status === 'ok') { if (now === p) { pending.delete(id); keep(id); } }
    else if (a.status === 'conflict' || a.status === 'not_empty') {
      const theirs = fromServer(a.item);
      if (a.status === 'conflict' && (p.item.revision === 0 || same(theirs, tidy(p.item)))) { p.item = { ...p.item, revision: theirs.revision }; return; }
      if (now === p) { pending.delete(id); keep(id); items.set(id, theirs); say(a.status === 'conflict' ? 'That was changed somewhere else, so it was kept.' : 'That category still has cards in it, so it was kept.'); renderSide(); renderPage(true); }
    } else stopFor(a.status);
  }
  const TROUBLE = {
    network: ['Not saved yet', 'Not saved to your account yet. It keeps trying by itself.', 'Try Now'], signin: ['Not saved yet', 'Please sign in again to save.', 'Sign In'],
    full: ['Not saved', 'There’s no room for more. Delete some old cards or ideas, then try again.', 'Try Now'], stuck: ['Not saved', 'One card couldn’t be saved. Change its words a little, then try again.', 'Try Now'],
    not_allowed: ['Not saved', 'This account can’t save here any more. Ask the person who sent you this page.', 'Try Now'],
  };
  function showState() {
    const bad = trouble && pending.size ? TROUBLE[trouble] : null, box = $('saved');
    box.className = 'saved' + (bad ? ' bad' : pending.size ? ' busy' : ''); $('savedText').textContent = bad ? bad[0] : pending.size ? 'Saving…' : 'Saved';
    if (bad) say(bad[1] + (storageBroken ? ' This browser can’t keep a copy, so please leave this page open.' : ' Your words are kept in this browser.'), bad[2], () => trouble === 'signin' ? showSignIn('Please sign in again. Your words are kept in this browser.') : tryAgain(), true);
    else if (notice.sticky) hush();
    const n = readyToSend(); $('sendCount').hidden = !n; $('sendCount').textContent = n;
  }

  /* ---------- the line under the top bar ---------- */
  const notice = { sticky: false, timer: 0, act: null };
  function say(text, button, act, sticky = false) {
    if (notice.sticky && !sticky) return;
    clearTimeout(notice.timer); notice.sticky = sticky; notice.act = act ?? null;
    if ($('noticeText').textContent !== text) $('noticeText').textContent = text;
    $('noticeButton').hidden = !button; $('noticeButton').textContent = button ?? ''; $('noticeClose').hidden = sticky; $('notice').hidden = false;
    if (!sticky) notice.timer = setTimeout(hush, 12000);
  }
  function hush() { clearTimeout(notice.timer); notice.sticky = false; $('notice').hidden = true; $('noticeText').textContent = ''; }
  $('noticeClose').onclick = hush; $('noticeButton').onclick = () => { const act = notice.act; if (!notice.sticky) hush(); act?.(); };
  $('saved').onclick = () => { if (trouble && pending.size) notice.act?.(); };

  /* ---------- the categories ---------- */
  let naming = false;
  function openGroup(key, focus) {
    finishEditor(); if (!notice.sticky) hush(); here = key; store.set(KEPT + 'last', key); shown = 30; search = '';
    renderSide(); renderPage();
    if (phone.matches && !$('app').classList.contains('open')) history.pushState({ spark: 1 }, '');
    $('app').classList.add('open'); $('page').scrollTop = 0;
    if (focus ?? !phone.matches) document.querySelector('.composer .first')?.focus();
  }
  function goBack() { finishEditor(); $('app').classList.remove('open'); renderSide(); }
  $('back').onclick = () => history.state?.spark ? history.back() : goBack();
  addEventListener('popstate', () => { if (phone.matches) goBack(); });
  function renderSide() {
    const counts = new Map(); for (const i of items.values()) if (i.kind === 'card') counts.set(i.group, (counts.get(i.group) ?? 0) + 1);
    const row = (key, name, total) => h('button', { type: 'button', className: 'cat', 'data-key': key, 'aria-current': key === here ? 'page' : null, onclick: () => openGroup(key) }, h('span', {}, name),
      counts.get(key) ? h('b', { title: 'Your cards' }, (total === undefined ? '' : '+') + counts.get(key)) : null, total === undefined ? null : h('small', {}, String(total)));
    const input = h('input', { id: 'catName', maxLength: 40, placeholder: 'Category name', 'aria-label': 'Category name', autocomplete: 'off' });
    const close = () => { naming = false; renderSide(); document.querySelector('.add-cat')?.focus(); };
    const form = h('form', { className: 'cat-form', onsubmit: e => { e.preventDefault(); addCategory(input.value); }, onkeydown: e => { if (e.key === 'Escape') close(); } }, input,
      h('div', { className: 'row' }, h('button', { className: 'primary', type: 'submit' }, 'Add'), h('button', { className: 'quiet', type: 'button', onclick: close }, 'Cancel')));
    const ideas = mine('idea').length, side = $('side'), top = side.scrollTop, sections = new Map();
    for (const g of deck.groups) sections.set(g.section, [...(sections.get(g.section) ?? []), g]);
    side.replaceChildren(h('h2', {}, 'Yours'), ...categories().map(c => row(c.id, c.title)),
      naming ? form : h('button', { type: 'button', className: 'add-cat', onclick: () => { naming = true; renderSide(); $('catName').focus(); } }, '+ Add Category'),
      h('button', { type: 'button', className: 'cat', 'data-key': IDEAS, 'aria-current': here === IDEAS ? 'page' : null, onclick: () => openGroup(IDEAS) }, h('span', {}, 'Ideas'), ideas ? h('b', {}, String(ideas)) : null),
      ...[...sections].flatMap(([name, groups]) => [h('h2', {}, name), ...groups.map(g => row(g.key, g.name, g.cards.length))]));
    side.scrollTop = top;
  }
  function addCategory(raw) {
    const title = raw.replace(/\s+/g, ' ').trim(); if (!title) { $('catName')?.focus(); return; }
    const there = categories().find(c => c.title.toLowerCase() === title.toLowerCase()); naming = false;
    if (there) return openGroup(there.id, true);
    const id = newId(); change(id, { kind: 'category', title }, true); openGroup(id, true);
  }

  /* ---------- one category ---------- */
  let shown = 30, search = '';
  const composer = { id: null, title: null, body: null, foot: null };
  const grow = area => { area.style.height = 'auto'; area.style.height = area.scrollHeight + 'px'; };
  const enter = run => e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) run(e); };
  function renderPage(keepFocus) {
    const page = $('page'); if (!here || (here !== IDEAS && !decks.has(here) && !items.has(here))) { here = null; composer.id = null; page.replaceChildren(h('div', { className: 'inner' }, h('div', { className: 'head' }, h('h1', {}, 'Pick a category')), h('p', { className: 'lead' }, 'Choose one on the left, or add your own.'))); return; }
    const active = keepFocus && document.activeElement?.closest('.composer') ? [...document.querySelectorAll('.composer input, .composer textarea')].indexOf(document.activeElement) : -1;
    const own = items.get(here), inner = h('div', { className: 'inner' }), head = h('div', { className: 'head' }, h('h1', {}, here === IDEAS ? 'Ideas' : nameOf(here)));
    if (own) head.append(h('button', { type: 'button', className: 'quiet', onclick: () => renameCategory(head) }, 'Rename'), h('button', { type: 'button', className: 'quiet danger', onclick: () => deleteCategory(own) }, 'Delete'));
    inner.append(head);
    if (here === IDEAS) inner.append(h('p', { className: 'lead' }, 'Loose thoughts that aren’t cards yet. They’re sent along with your cards.'));
    inner.append(makeComposer(), h('div', { id: 'mineBox' }), h('div', { id: 'deckBox' })); page.replaceChildren(inner);
    if (composer.body) grow(composer.body); hint(); renderMine(); renderDeck();
    if (active >= 0) document.querySelectorAll('.composer input, .composer textarea')[active]?.focus();
  }
  function renameCategory(head) {
    const own = items.get(here), input = h('input', { maxLength: 40, value: own.title, 'aria-label': 'Category name' });
    const done = keepIt => { if (!input.isConnected) return; const title = input.value.replace(/\s+/g, ' ').trim(); if (keepIt && title && title !== own.title) change(own.id, { title }, true); renderSide(); renderPage(); };
    input.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) done(true); else if (e.key === 'Escape') done(false); };
    head.replaceChildren(input, h('button', { type: 'button', className: 'primary', onclick: () => done(true) }, 'Done')); input.focus(); input.select();
  }
  function deleteCategory(own) {
    const inside = [...items.values()].filter(i => i.group === own.id).length;
    if (inside) return say(`“${own.title}” still has ${inside} ${inside === 1 ? 'card' : 'cards'} in it. Delete ${inside === 1 ? 'that' : 'those'} first.`);
    remove(own.id); here = null; renderSide(); renderPage(); if (phone.matches) goBack();
    say(`Deleted “${own.title}”.`, 'Undo', () => { bringBack(own); openGroup(own.id); });
  }
  const bringBack = item => { const p = pending.get(item.id); items.set(item.id, item); pending.set(item.id, { item: { ...item, revision: p ? p.item.revision : item.revision }, due: 0 }); items.set(item.id, pending.get(item.id).item); keep(item.id); showState(); void flush(); };

  /** The box for the next card. What's typed is kept as an unfinished card from the first letter. */
  function makeComposer() {
    if (here === IDEAS) {
      composer.id = null; composer.title = null;
      composer.body = h('textarea', { className: 'first', rows: 2, maxLength: 2000, placeholder: 'Type an idea', 'aria-label': 'New idea', oninput: e => { grow(e.target); draftIdea(); hint(); }, onkeydown: enter(e => { if (!e.shiftKey) { e.preventDefault(); addIdea(); } }) });
      return h('div', { className: 'composer' }, composer.body, h('div', { className: 'foot' }, composer.foot = h('p'), h('button', { type: 'button', className: 'primary', onclick: addIdea }, 'Add Idea')));
    }
    const draft = mine('draft', here).find(d => !d.original && d.id !== editing?.id); composer.id = draft?.id ?? null;
    composer.title = h('input', { className: 'title first', maxLength: 100, value: draft?.title ?? '', placeholder: 'New card', 'aria-label': 'Card title', autocomplete: 'off', oninput: typed, onfocus: hint, onkeydown: enter(e => { e.preventDefault(); if (!composer.title.value.trim()) return; if (composer.body.value.trim()) addCard(); else composer.body.focus(); }) });
    composer.body = h('textarea', { rows: 1, maxLength: 500, value: draft?.body ?? '', placeholder: 'Description', 'aria-label': 'Card description', oninput: e => { grow(e.target); typed(); }, onfocus: hint, onkeydown: enter(e => { e.preventDefault(); addCard(); }) });
    return h('div', { className: 'composer' }, composer.title, h('hr'), composer.body, h('div', { className: 'foot' }, composer.foot = h('p'), h('button', { type: 'button', className: 'primary', onclick: addCard }, 'Add Card')));
  }
  const oneLine = text => text.replace(/[\r\n\t]+/g, ' ');
  function typed() {
    const title = composer.title.value, body = oneLine(composer.body.value);
    if (!title.trim() && !body.trim()) { if (composer.id) { remove(composer.id); composer.id = null; } }
    else { composer.id ??= newId(); change(composer.id, { kind: 'draft', group: here, title, body }); }
    hint();
  }
  function hint() {
    if (!composer.foot) return;
    const f = composer.foot, set = (text, warn) => { f.textContent = text; f.className = warn ? 'warn' : ''; };
    if (here === IDEAS) return set(phone.matches ? '' : 'Enter adds it. Shift+Enter starts a new line.');
    const title = composer.title.value.trim(), body = composer.body.value.trim();
    if (isCopy(title, body, composer.id)) return set('This is an exact copy of a card that’s already here.', true);
    if (phone.matches) return set('');
    set(!title ? (body ? 'Give it a title too.' : 'Type a title, then press Enter.') : document.activeElement === composer.body || body ? (body ? 'Enter adds the card.' : 'Describe it, then press Enter. You can also do that later.') : 'Enter goes on to the description.');
  }
  function addCard() {
    const title = composer.title.value.trim(), body = oneLine(composer.body.value).trim();
    if (!title) { composer.title.focus(); hint(); return; }
    justAdded = composer.id ?? newId(); change(justAdded, { kind: 'card', group: here, title, body, made: new Date().toISOString() }, true);
    composer.id = null; composer.title.value = ''; composer.body.value = ''; grow(composer.body); composer.title.focus(); hint(); renderMine(); countSide();
  }
  function draftIdea() {
    const body = composer.body.value;
    if (!body.trim()) { if (composer.id) { remove(composer.id); composer.id = null; } } else { composer.id ??= newId(); change(composer.id, { kind: 'idea', group: '', title: '', body }); }
  }
  function addIdea() {
    const body = composer.body.value.trim(); if (!body) { composer.body.focus(); return; }
    justAdded = composer.id ?? newId(); change(justAdded, { kind: 'idea', group: '', title: '', body }, true);
    composer.id = null; composer.body.value = ''; grow(composer.body); composer.body.focus(); hint(); renderMine(); countSide();
  }
  const countSide = () => { if (!naming) renderSide(); };

  /* ---------- your cards ---------- */
  function tagFor(i) {
    if (i.kind === 'draft') return ['Not finished', true];
    if (i.kind === 'card' && isCopy(i.title, i.body, i.id, i.original)) return ['Exact copy of a card that’s already here', true];
    if (i.kind === 'card' && !i.body) return ['Needs a description before it can be sent', true];
    if (i.sentRevision === null) return null;
    return unsent(i) ? ['Changed since you sent it'] : ['Sent'];
  }
  const tagLine = i => { const t = tagFor(i); return h('span', { className: 'tag' + (t?.[1] ? ' warn' : ''), 'data-tag': i.id, hidden: !t }, t?.[0] ?? ''); };
  function refreshTags() { for (const el of document.querySelectorAll('[data-tag]')) { const i = items.get(el.dataset.tag); if (i) { const t = tagFor(i); el.hidden = !t; el.textContent = t?.[0] ?? ''; el.className = 'tag' + (t?.[1] ? ' warn' : ''); } } }
  function renderMine() {
    const box = $('mineBox'); if (!box) return;
    const list = (here === IDEAS ? mine('idea') : [...mine('draft', here), ...mine('card', here)]).filter(i => i.id !== composer.id), focus = document.activeElement;
    const name = here === IDEAS ? 'Your ideas' : 'Your cards';
    box.replaceChildren(...(list.length ? [h('div', { className: 'section' }, h('h2', {}, `${name} (${list.length})`)), h('ul', { className: 'list', id: 'mine' }, list.map(i => h('li', { 'data-id': i.id, className: i.id === justAdded ? 'fresh' : '' }, editing?.id === i.id ? editing.node : cardLine(i))))] : here === IDEAS ? [] : [h('p', { className: 'empty' }, decks.has(here) ? 'Your new cards will show here. It’s fine if they’re close to the ones below, just not exactly the same.' : 'Your new cards will show here.')]));
    justAdded = null; if (focus?.isConnected && focus !== document.activeElement) focus.focus();
  }
  function cardLine(i) {
    const from = i.original && deckCards.get(i.original);
    const words = i.kind === 'idea' ? [h('p', { className: 'idea' }, i.body)] : [h('h3', {}, i.title || 'No title yet'), i.body ? h('p', {}, i.body) : null, from ? h('span', { className: 'tag' }, `Instead of “${from[1]}”`) : null];
    return h('div', { className: 'line' }, h('button', { type: 'button', className: 'words', 'aria-label': 'Edit ' + (i.title || 'idea'), onclick: () => edit(i.id) }, ...words, tagLine(i)),
      h('div', { className: 'buttons' }, i.kind === 'card' ? h('button', { type: 'button', className: 'quiet', onclick: () => tryIt(i) }, 'Try It') : null, h('button', { type: 'button', className: 'quiet', onclick: () => edit(i.id) }, 'Edit')));
  }
  /** Changes one card or idea where it stands; saved while typing. `from`: a card of the deck to suggest a change to. */
  function edit(id, from) {
    finishEditor(true);
    const start = from ? { title: from[1], body: from[2], kind: 'draft' } : items.get(id); if (!start) return;
    const me = editing = { id, from, start }, idea = start.kind === 'idea';
    const save = () => {
      const t = title ? title.value : '', b = idea ? body.value : oneLine(body.value);
      if (idea ? !b.trim() : !t.trim()) return; // nothing to save yet; the last words stay as they are
      if (me.from && !me.id) { if (t.trim() === me.from[1] && b.trim() === me.from[2]) return; me.id = newId(); }
      change(me.id, me.from ? { kind: 'draft', group: here, original: me.from[0], title: t, body: b } : { title: t, body: b });
    };
    const keys = e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEditor(); } };
    const title = idea ? null : h('input', { className: 'title', maxLength: 100, value: start.title, 'aria-label': 'Card title', oninput: save, onkeydown: enter(e => { e.preventDefault(); body.focus(); }) });
    const body = h('textarea', { rows: 1, maxLength: idea ? 2000 : 500, value: start.body, placeholder: idea ? '' : 'Description', 'aria-label': idea ? 'Idea' : 'Card description', oninput: e => { grow(e.target); save(); }, onkeydown: enter(e => { if (idea && e.shiftKey) return; e.preventDefault(); finishEditor(); }) });
    me.node = h('div', { className: 'editor', onkeydown: keys }, from ? h('p', { className: 'was' }, 'The card in the game stays as it is. This is your suggestion.') : null, title, body,
      h('div', { className: 'row' }, h('button', { type: 'button', className: 'primary', onclick: () => finishEditor() }, 'Done'), from ? h('button', { type: 'button', className: 'quiet', onclick: () => { if (me.id) remove(me.id); editing = null; renderMine(); renderDeck(); countSide(); } }, 'Cancel') : h('button', { type: 'button', className: 'quiet danger', onclick: () => deleteItem(me.id) }, 'Delete')));
    if (from) renderDeck(); else renderMine();
    grow(body); (title ?? body).focus();
  }
  function finishEditor(quietly) {
    const me = editing; if (!me) return; editing = null;
    const i = me.id && items.get(me.id);
    if (i && i.kind === 'draft' && i.title.trim()) change(i.id, { kind: 'card', title: i.title.trim(), body: i.body.trim() }, true);
    else if (i) { const p = pending.get(i.id); if (p) p.due = 0; }
    renderMine(); renderDeck(); countSide();
    if (!quietly) (i ? document.querySelector(`#mine [data-id="${i.id}"] .words`) : me.from ? document.querySelector(`#deck [data-id="${me.from[0]}"] .quiet`) : null)?.focus({ preventScroll: true });
  }
  function deleteItem(id) {
    const item = items.get(id); editing = null; if (!item) return; remove(id); renderMine(); renderDeck(); countSide();
    say(item.kind === 'idea' ? 'Idea deleted.' : `Deleted “${item.title}”.`, 'Undo', () => { bringBack(item); renderMine(); renderDeck(); countSide(); });
  }

  /* ---------- the cards already in the game ---------- */
  function renderDeck() {
    const box = $('deckBox'), group = decks.get(here); if (!box) return; if (!group) { box.replaceChildren(); return; }
    let list = $('deck');
    if (!list || box.dataset.key !== here) {
      box.dataset.key = here;
      box.replaceChildren(h('div', { className: 'section' }, h('h2', {}, `In the game now (${group.cards.length})`), h('input', { type: 'search', placeholder: 'Find a card', 'aria-label': 'Find a card in this category', value: search, oninput: e => { search = e.target.value; shown = 30; renderDeck(); } })), list = h('ul', { className: 'list', id: 'deck' }), h('div', { id: 'deckMore' }));
    }
    const want = search.trim().toLowerCase(), found = want ? group.cards.filter(c => (c[1] + ' ' + c[2]).toLowerCase().includes(want)) : group.cards, changed = new Set([...items.values()].filter(i => i.original && i.kind === 'card').map(i => i.original));
    list.replaceChildren(...found.slice(0, shown).map(c => h('li', { 'data-id': c[0] }, editing?.from?.[0] === c[0] ? editing.node : h('div', { className: 'line' }, h('div', { className: 'words' }, h('h3', {}, c[1]), c[2] ? h('p', {}, c[2]) : null, c[3] ? h('span', { className: 'tag' }, `Other side: ${c[3]}`) : null, changed.has(c[0]) ? h('span', { className: 'tag' }, 'You suggested a change') : null),
      h('div', { className: 'buttons' }, h('button', { type: 'button', className: 'quiet', 'aria-label': `Suggest a change to ${c[1]}`, onclick: () => edit(null, c) }, 'Suggest a Change'))))));
    $('deckMore').replaceChildren(...(found.length > shown ? [h('button', { type: 'button', className: 'quiet more', onclick: () => { shown += 100; renderDeck(); } }, 'Show More')] : found.length ? [] : [h('p', { className: 'empty' }, 'No card here has those words.')]));
  }

  /* ---------- Try It ---------- */
  const pick = list => list[Math.floor(Math.random() * list.length)];
  let trying = null;
  function tryIt(item) { trying = item; deal(); $('table').showModal(); $('again').focus(); }
  function deal() {
    const own = trying, hands = deck.hands.filter(x => x.stacks.some(s => s.includes(own.group))), hand = pick(hands.length ? hands : deck.hands);
    const stacks = hand.stacks.filter(s => !s.includes(own.group)).map(s => [Math.random(), s]).sort((a, b) => a[0] - b[0]).slice(0, 3).map(x => x[1]);
    const cards = stacks.map(s => { const g = decks.get(pick(s)), c = pick(g.cards.filter(x => !x[4])); return { label: g.name, title: c[1], body: c[2] }; });
    cards.splice(Math.floor(Math.random() * (cards.length + 1)), 0, { label: nameOf(own.group), title: own.title, body: own.body, mine: true });
    $('tableHint').textContent = `Your card, dealt with three from the ${hand.name} hand.`;
    $('hand').replaceChildren(...cards.map(c => h('div', { className: 'deal' }, h('div', { className: 'turn' }, h('div', { className: 'face front' + (c.mine ? ' mine' : '') }, h('small', {}, c.label), h('h3', {}, c.title), c.body ? h('p', {}, c.body) : null), h('div', { className: 'face rear', 'aria-hidden': 'true' })))));
  }
  $('again').onclick = deal; $('closeTable').onclick = () => $('table').close(); $('table').onclick = e => { if (e.target === $('table')) $('table').close(); };

  /* ---------- Send ---------- */
  $('send').onclick = async () => {
    const button = $('send'); if (button.disabled) return; button.disabled = true;
    try {
      finishEditor(true); if (here === IDEAS && composer.body?.value.trim()) addIdea();
      if (trouble) await tryAgain(); else { for (const p of pending.values()) p.due = 0; wake?.(); }
      for (let i = 0; i < 200 && pending.size && !trouble; i++) await wait(100);
      if (pending.size) { if (!trouble) say('Still saving. Try again in a moment.'); return; }
      let a = await api('send'); if (a.status === 'changed') { await load(); a = await api('send'); }
      if (a.status !== 'ok') return say(a.status === 'rate_limit' || a.status === 'message_limit' ? 'That’s all that can be sent for today. Everything is saved, so send the rest tomorrow.' : a.status === 'not_allowed' ? 'This account can’t send from here. Ask the person who sent you this page.' : 'That didn’t send. Everything is still saved. Try again in a moment.');
      const now = new Map((a.rows ?? []).map(r => [r.id, r.revision])); for (const [id, revision] of now) { const i = items.get(id); if (i) items.set(id, { ...i, sentRevision: revision }); }
      const waiting = a.waiting ? ` ${a.waiting === 1 ? 'One card still needs' : a.waiting + ' cards still need'} a description first.` : '';
      say(a.sent ? `Sent ${a.sent}${sendTo ? ' to ' + sendTo : ''}.${a.left ? ' Press Send again for the rest.' : ''}${waiting}` : waiting ? `Nothing new to send.${waiting}` : mine('card').length + mine('idea').length ? 'Everything is already sent.' : 'Add a card first, then send it.');
      renderMine(); showState();
    } catch (e) { if (e && e.signin) showSignIn('Please sign in again, then send.'); else say('That didn’t send. Everything is still saved. Check your connection and try again.'); }
    finally { button.disabled = false; }
  };

  /* ---------- the menu ---------- */
  const menu = open => { $('menu').hidden = !open; $('menuButton').setAttribute('aria-expanded', String(open)); if (open) $('download').focus(); };
  $('menuButton').onclick = () => menu($('menu').hidden);
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.menu-wrap')) menu(false); });
  document.addEventListener('keydown', e => {
    if ($('menu').hidden) return;
    if (e.key === 'Escape') { menu(false); $('menuButton').focus(); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); (document.activeElement === $('download') ? $('signout') : $('download')).focus(); }
  });
  $('download').onclick = () => {
    menu(false);
    const groups = new Map(); for (const i of [...mine('card'), ...mine('draft')].reverse()) groups.set(i.group, [...(groups.get(i.group) ?? []), i]);
    const part = ([g, list]) => nameOf(g) + '\n' + list.map(i => `- ${i.title}${i.body ? ': ' + i.body : ''}${i.original ? ` (instead of "${deckCards.get(i.original)?.[1] ?? 'a card'}")` : ''}${i.kind === 'draft' ? ' (not finished)' : ''}`).join('\n');
    const text = [...[...groups].map(part), ...categories().filter(c => !groups.has(c.id)).map(c => c.title), ...(mine('idea').length ? ['Ideas\n' + mine('idea').map(i => '- ' + i.body).join('\n')] : [])].join('\n\n') || 'No cards yet.';
    const link = h('a', { href: URL.createObjectURL(new Blob(['\ufeff' + text.replace(/\n/g, '\r\n')], { type: 'text/plain' })), download: 'my-spark-cards.txt' }); document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  };
  $('signout').onclick = async () => {
    menu(false); finishEditor(true); for (const p of pending.values()) p.due = 0; wake?.();
    for (let i = 0; i < 80 && pending.size && !trouble; i++) await wait(100);
    if (pending.size) return say('Some words aren’t saved to your account yet, so you’re still signed in.');
    const access = session.access; store.drop(SESSION); store.drop(KEPT + 'last'); await authCall('logout?scope=local', {}, access).catch(() => {}); location.reload();
  };

  /* ---------- opening ---------- */
  function showSignIn(message = '') { $('app').hidden = true; $('signin').hidden = false; $('signinError').textContent = message; (matchMedia('(pointer: fine)').matches ? $('email') : null)?.focus(); }
  $('signinForm').onsubmit = async e => {
    e.preventDefault(); const email = $('email').value.trim(), password = $('password').value, error = $('signinError'), button = $('signinButton');
    if (!email || !password) { error.textContent = 'Type your email and password.'; return; }
    button.disabled = true; error.textContent = '';
    try {
      const { status, data } = await authCall('token?grant_type=password', { email, password });
      if (status === 200 && data.access_token) {
        const before = session?.user ?? null; keepSession(data); $('password').value = '';
        if (ready && before === session.user) { $('signin').hidden = true; $('app').hidden = false; await tryAgain(); } else { if (ready) return location.reload(); await start(); }
      } else error.textContent = status === 429 ? 'Too many tries. Wait a few minutes, then try again.' : data.error_code === 'email_not_confirmed' ? 'Confirm your email first, with the link WriteRiff sent you.' : status >= 500 ? 'Sign-in isn’t working right now. Try again in a moment.' : 'That email and password don’t match.';
    } catch { error.textContent = 'Couldn’t connect. Check your internet and try again.'; } finally { button.disabled = false; }
  };
  async function load() {
    const a = await api('open'); if (a.status === 'not_allowed') throw { denied: true }; if (a.status !== 'ok') throw { network: true };
    sendTo = typeof a.sendTo === 'string' ? a.sendTo : ''; $('sendWho').textContent = sendTo ? ' to ' + sendTo : '';
    items.clear(); for (const i of a.items) items.set(i.id, fromServer(i)); lastLoad = Date.now();
    // Words this browser kept because they never reached the account.
    const prefix = KEPT + session.user + ':'; let names = []; try { names = Object.keys(localStorage).filter(k => k.startsWith(prefix)); } catch { /* no storage */ }
    for (const key of names) {
      let kept = null; try { kept = JSON.parse(store.get(key)); } catch { /* unreadable: left where it is */ }
      const item = kept?.item; if (!item || prefix + item.id !== key || !FIELDS.every(f => typeof item[f] === 'string')) continue;
      const there = items.get(item.id);
      if (kept.remove ? !there : there && same(there, tidy(item))) { store.drop(key); pending.delete(item.id); continue; }
      if (kept.remove) items.delete(item.id); else items.set(item.id, { ...item, sentRevision: there?.sentRevision ?? null });
      pending.set(item.id, { item: items.get(item.id) ?? item, remove: kept.remove, due: 0 });
    }
  }
  async function start() {
    try {
      const [cards] = await Promise.all([api('deck'), load()]);
      if (!cards.groups) throw cards.status === 'not_allowed' ? { denied: true } : { network: true };
      deck = cards; decks = new Map(deck.groups.map(g => [g.key, g])); for (const g of deck.groups) for (const c of g.cards) { deckCards.set(c[0], c); exact.add(copyKey(c[1], c[2])); }
    } catch (e) {
      if (e && e.denied) { const s = session; session = null; store.drop(SESSION); if (s) authCall('logout?scope=local', {}, s.access).catch(() => {}); return showSignIn('This account isn’t on the list for this page yet. Ask the person who sent you here.'); }
      return showSignIn(e && e.signin ? '' : 'Couldn’t connect. Check your internet and try again.');
    }
    ready = true; $('signin').hidden = true; $('app').hidden = false;
    const last = store.get(KEPT + 'last'); here = phone.matches ? null : last && (last === IDEAS || decks.has(last) || items.has(last)) ? last : deck.groups[0].key;
    renderSide(); renderPage(); showState(); void flush(); if (here) { document.querySelector('.cat[aria-current]')?.scrollIntoView({ block: 'nearest' }); document.querySelector('.composer .first')?.focus(); }
  }
  addEventListener('online', () => { if (trouble === 'network') void tryAgain(); });
  document.addEventListener('visibilitychange', () => {
    if (!ready || !session || $('app').hidden) return;
    if (document.hidden) { for (const p of pending.values()) p.due = 0; wake?.(); return; }
    // Back from another computer or tab: show what was added there, unless something is being written here.
    if (pending.size || editing || composer.id || naming || Date.now() - lastLoad < 30000) return;
    load().then(() => { if (!editing && !composer.id && !composer.title?.value) { renderSide(); renderPage(true); showState(); } }).catch(() => {});
  });
  addEventListener('beforeunload', e => { if (pending.size && (trouble || storageBroken)) e.preventDefault(); });

  session = readSession();
  if (session) void start(); else showSignIn();
})();
