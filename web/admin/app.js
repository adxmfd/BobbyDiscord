// bobby admin — vanilla JS, no framework.
// All routes return JSON; fetch wraps it with auth + error handling.

const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ---------- toast ----------
let toastTimer = null;
function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = kind + ' show';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3000);
}

// ---------- api ----------
async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...opts,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) { window.location.href = '/login'; throw new Error('unauthorized'); }
  if (!res.ok) {
    let detail;
    try { detail = (await res.json()).error; } catch (e) { detail = res.statusText; }
    throw new Error(`${res.status}: ${detail}`);
  }
  return res.json();
}

// ---------- logout ----------
document.getElementById('logout-btn')?.addEventListener('click', async () => {
  try { await fetch('/api/logout', { method: 'POST' }); } catch (e) {}
  window.location.href = '/login';
});

// ---------- formatters ----------
function fmtDur(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}
function fmtTime(ts) { if (!ts) return '—'; return new Date(ts).toLocaleString(); }
function fmtTimeShort(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString();
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}
function shortId(id) { return id ? (id.length > 12 ? id.slice(0, 6) + '…' + id.slice(-4) : id) : ''; }
function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- tabs ----------
const ACTIVE_TAB_KEY = 'bobby-admin-active-tab';
function activateTab(name) {
  const tab = $(`.tab[data-tab="${name}"]`);
  if (!tab) return false;
  $$('.tab').forEach(x => x.classList.remove('active'));
  $$('.pane').forEach(x => x.classList.remove('active'));
  tab.classList.add('active');
  $(`[data-pane="${name}"]`).classList.add('active');
  return true;
}
function activeTabName() {
  const t = $('.tab.active');
  return t ? t.dataset.tab : 'ollama';
}
$$('.tab').forEach(t => t.addEventListener('click', () => {
  activateTab(t.dataset.tab);
  try { localStorage.setItem(ACTIVE_TAB_KEY, t.dataset.tab); } catch (e) {}
  onTabSwitch(t.dataset.tab);
}));

// ---------- sub-tabs (inside the ollama pane: overview / users / group / self) ----------
const ACTIVE_SUBTAB_KEY = 'bobby-admin-active-subtab';
function activateSubtab(name) {
  const btn = $(`.subtab[data-subtab="${name}"]`);
  if (!btn) return false;
  $$('.subtab').forEach(x => x.classList.remove('active'));
  $$('.subpane').forEach(x => x.classList.remove('active'));
  btn.classList.add('active');
  const pane = $(`.subpane[data-subpane="${name}"]`);
  if (pane) pane.classList.add('active');
  return true;
}
function activeSubtabName() {
  const t = $('.subtab.active');
  return t ? t.dataset.subtab : 'overview';
}
function savedSubtab() {
  let sub = 'overview';
  try { const s = localStorage.getItem(ACTIVE_SUBTAB_KEY); if (s && $(`.subtab[data-subtab="${s}"]`)) sub = s; } catch (e) {}
  return sub;
}
$$('.subtab').forEach(t => t.addEventListener('click', () => {
  activateSubtab(t.dataset.subtab);
  try { localStorage.setItem(ACTIVE_SUBTAB_KEY, t.dataset.subtab); } catch (e) {}
  onSubtabSwitch(t.dataset.subtab);
}));
function onSubtabSwitch(name) {
  if (name === 'overview') loadOllamaTab();
  if (name === 'users')    loadUsers();
  if (name === 'group')    loadGroup();
  if (name === 'self')     loadSelf();
}

function onTabSwitch(name) {
  if (name === 'ollama') {
    const sub = savedSubtab();
    activateSubtab(sub);
    onSubtabSwitch(sub);
  }
  if (name === 'voice')      loadVoiceTab();
  if (name === 'moderation') loadModerationTab();
  if (name === 'tickets')    loadTicketsTab();
  if (name === 'economy')    loadEconomyTab();
  if (name === 'autoroles')  loadAutoRolesTab();
}

// ---------- top cards ----------
let lastStats = null;
async function refreshStats() {
  try {
    const s = await api('/api/stats');
    lastStats = s;
    $('#bot-tag').textContent = s.bot.tag || '(not logged in)';
    $('#bot-sub').textContent =
      `${s.bot.guildCount} guild${s.bot.guildCount === 1 ? '' : 's'} · `
      + `${s.bot.totalMembers} members · `
      + `${s.bot.commandCount} cmds · `
      + `up ${fmtDur(s.bot.uptimeMs)}`
      + (s.bot.ping != null ? ` · ${s.bot.ping}ms` : '');
    $('#card-bot').classList.toggle('ok', !!s.bot.tag);
    $('#card-bot').classList.toggle('bad', !s.bot.tag);

    $('#db-summary').textContent = `${s.db.users} users · ${s.db.userFacts} facts`;
    $('#db-sub').textContent =
      `${s.db.selfFacts} self · ${s.db.groupFacts} group · ${s.db.knownNames} names · ${s.db.messages} msgs`;

    $('#host-summary').textContent = `${s.env.rssMb} MB rss`;
    $('#host-sub').textContent = `node ${s.env.node} · pid ${s.env.pid} · up ${fmtDur(s.env.uptimeMs)}`;

    // Ollama tab memory snapshot
    if ($('#mem-users')) {
      $('#mem-users').textContent      = s.db.users;
      $('#mem-userfacts').textContent  = s.db.userFacts;
      $('#mem-selffacts').textContent  = s.db.selfFacts;
      $('#mem-groupfacts').textContent = s.db.groupFacts;
      $('#mem-names').textContent      = s.db.knownNames;
      $('#mem-convs').textContent      = s.db.conversations;
      $('#mem-msgs').textContent       = s.db.messages;
      $('#mem-groupbuf').textContent   = s.db.groupBuffer;
    }
  } catch (e) {
    $('#bot-tag').textContent = 'error';
    $('#bot-sub').textContent = e.message;
    $('#card-bot').classList.add('bad');
  }
}

let lastOllama = null;
async function refreshOllama() {
  try {
    const o = await api('/api/ollama');
    lastOllama = o;
    const card = $('#card-ollama');
    if (o.ok) {
      $('#ollama-state').textContent = 'reachable';
      $('#ollama-sub').textContent = `${o.latency}ms · ${o.models?.length || 0} models · using ${o.configuredModel}`;
      card.classList.add('ok'); card.classList.remove('bad', 'warn');
    } else {
      $('#ollama-state').textContent = 'unreachable';
      $('#ollama-sub').textContent = `${o.base} — ${o.error || o.status}`;
      card.classList.add('bad'); card.classList.remove('ok', 'warn');
    }
    // ollama tab endpoint detail
    if ($('#oll-endpoint')) {
      $('#oll-endpoint').textContent = o.base || '—';
      $('#oll-reach').textContent    = o.ok ? '✓ reachable' : `✗ ${o.error || o.status || 'down'}`;
      $('#oll-latency').textContent  = (o.latency != null ? o.latency + 'ms' : '—');
      $('#oll-model').textContent    = o.configuredModel || '—';
      $('#oll-models').textContent   = (o.models || []).join(', ') || '—';
    }
  } catch (e) {
    $('#ollama-state').textContent = 'error';
    $('#ollama-sub').textContent = e.message;
    $('#card-ollama').classList.add('bad');
  }
}

// ---------- OLLAMA TAB ----------
async function loadOllamaTab() {
  await Promise.all([refreshStats(), refreshOllama(), loadOllamaControls()]);
}
async function loadOllamaControls() {
  try {
    const c = await api('/api/ollama-controls');
    $('#ctrl-ollama-enabled').checked    = c.ollamaEnabled;
    $('#ctrl-bobby-enabled').checked     = c.bobbyChatEnabled;
    $('#ctrl-groupmode-enabled').checked = c.groupModeEnabled;
  } catch (e) { toast('controls load failed: ' + e.message, 'bad'); }
}
function bindControlToggle(id, field, label) {
  $('#' + id).addEventListener('change', async (e) => {
    const cb = e.target;
    cb.disabled = true;
    try {
      await api('/api/ollama-controls', { method: 'POST', body: { [field]: cb.checked } });
      toast(`${label} ${cb.checked ? 'enabled' : 'disabled'}`, 'ok');
    } catch (err) {
      cb.checked = !cb.checked; // revert
      toast(err.message, 'bad');
    } finally { cb.disabled = false; }
  });
}
bindControlToggle('ctrl-ollama-enabled',    'ollamaEnabled',    'ollama handler');
bindControlToggle('ctrl-bobby-enabled',     'bobbyChatEnabled', 'bobby chat');
bindControlToggle('ctrl-groupmode-enabled', 'groupModeEnabled', 'group mode');

// ---------- VOICE TAB ----------
async function loadVoiceTab() {
  try {
    const v = await api('/api/voice');
    if (!v.available) {
      $('#voice-connections').innerHTML = '<div class="dim">voice service not loaded</div>';
      return;
    }
    renderVoice(v);
  } catch (e) { toast('voice status failed: ' + e.message, 'bad'); }
}

function voiceHealthCell(h) {
  const p = h.probe;
  const reach = p ? (p.reachable ? `✓ reachable${p.latencyMs != null ? ` (${p.latencyMs}ms)` : ''}` : `✗ ${p.error || 'unreachable'}`) : '—';
  let last = '';
  if (h.lastErrorAt && (!h.lastOkAt || h.lastErrorAt > h.lastOkAt)) last = ` · last error ${fmtTimeShort(h.lastErrorAt)}: ${h.lastError || ''}`;
  else if (h.lastOkAt) last = ` · last ok ${fmtTimeShort(h.lastOkAt)}`;
  return `${escapeHtml(reach)} <span class="dim small">${escapeHtml(h.url || '')}${escapeHtml(last)}</span>`;
}

function renderVoice(v) {
  const cb = $('#ctrl-voice-conversation');
  if (cb && !cb.disabled) cb.checked = v.conversationSwitch !== false;
  $('#voice-conv-sub').textContent = v.ollamaEnabled === false
    ? 'blocked right now: the ollama handler is off (ollama tab → controls).'
    : 'when off, activation phrases are refused and a running session ends. also blocked while the ollama handler is off.';

  $('#voice-vosk').innerHTML = voiceHealthCell(v.health.vosk);
  $('#voice-kokoro').innerHTML = voiceHealthCell(v.health.kokoro);
  $('#voice-last-stt').textContent = v.lastSttAt
    ? `${fmtTimeShort(v.lastSttAt)} (${fmtDur(Date.now() - v.lastSttAt)} ago) · ${v.transcripts} since restart`
    : 'none since restart';

  const conns = v.connections || [];
  $('#voice-connections').innerHTML = conns.length ? conns.map(c => `
    <table class="kv">
      <tr><td>channel</td><td>${escapeHtml(c.channelName ? '#' + c.channelName : (c.channelId || '?'))} <span class="dim small">${escapeHtml(c.guildName || '')}</span></td></tr>
      <tr><td>connection</td><td>${escapeHtml(c.status)}</td></tr>
      <tr><td>humans in vc</td><td>${c.humans.length ? c.humans.map(h => escapeHtml(h.name)).join(', ') : '—'}</td></tr>
      <tr><td>bobby speaking</td><td>${c.bobbySpeaking ? 'yes' : 'no'}</td></tr>
    </table>`).join('') : '<div class="dim">not in a voice channel — use <code>/vcjoin</code></div>';

  const sessions = v.sessions || [];
  const box = $('#voice-sessions');
  if (!sessions.length) {
    box.innerHTML = '<div class="dim">no active conversation — wake-word mode only</div>';
  } else {
    box.innerHTML = sessions.map(s => {
      const conn = conns.find(c => c.guildId === s.guildId);
      const who = (u) => escapeHtml((u && (u.name || shortId(u.id))) || '?');
      const people = s.participants.map(p => (s.focusedUser && p.id === s.focusedUser.id) ? `<strong>${who(p)}</strong>` : who(p)).join(', ') || '—';
      const idle = s.idleRemainingMs == null ? 'paused while bobby is thinking/talking' : `ends in ${s.idleRemainingMs > 0 ? fmtDur(s.idleRemainingMs) : '0s'} if nobody talks`;
      return `
        <table class="kv">
          <tr><td>mode</td><td>${s.mode === 'focused' ? 'focused (one-on-one)' : 'group'}</td></tr>
          <tr><td>channel</td><td>${escapeHtml(conn && conn.channelName ? '#' + conn.channelName : s.channelId)}</td></tr>
          <tr><td>focused user</td><td>${s.focusedUser ? who(s.focusedUser) : '—'}</td></tr>
          <tr><td>participants</td><td>${people}</td></tr>
          <tr><td>session duration</td><td>${fmtDur(s.durationMs)}</td></tr>
          <tr><td>bobby speaking</td><td>${s.bobbySpeaking ? 'yes' : 'no'}${s.processing ? ' · generating a reply' : ''}</td></tr>
          <tr><td>idle timeout</td><td>${escapeHtml(idle)}</td></tr>
          <tr><td>last human speech</td><td>${fmtTimeShort(s.lastHumanSpeechAt)}</td></tr>
          <tr><td>last bobby reply</td><td>${fmtTimeShort(s.lastBobbyResponseAt)}</td></tr>
          <tr><td>last transcript</td><td>${fmtTimeShort(s.lastSttAt)}</td></tr>
          <tr><td>this session</td><td>${s.stats.replies} replies · ${s.stats.skipped} skipped · ${s.stats.bargeIns} barge-ins · ${s.stats.staleDrops} stale drops</td></tr>
        </table>
        <div class="row-actions"><button class="warn" data-end-voice="${escapeHtml(s.guildId)}">end conversation</button></div>`;
    }).join('');
    $$('[data-end-voice]', box).forEach(btn => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('/api/voice/end-session', { method: 'POST', body: { guildId: btn.dataset.endVoice } });
        toast('conversation ended', 'ok');
        loadVoiceTab();
      } catch (e) { toast(e.message, 'bad'); btn.disabled = false; }
    }));
  }

  const c = v.config || {};
  const rows = [
    ['focused idle timeout', fmtDur(c.focusedIdleTimeoutMs)],
    ['group idle timeout', fmtDur(c.groupIdleTimeoutMs)],
    ['barge-in', c.bargeInEnabled ? `${c.bargeInMinSpeechMs}ms focused · ${c.groupBargeInMinSpeechMs}ms group` : 'off'],
    ['group chime-in cooldown', fmtDur(c.groupResponseCooldownMs)],
    ['group chime-in budget', `${c.groupMaxChimesPerWindow} per ${fmtDur(c.groupChimeWindowMs)}`],
    ['llm "should i speak?" check', c.llmDeciderEnabled ? 'on' : 'off'],
  ];
  $('#voice-config').innerHTML = rows.map(([k, val]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(val)}</td></tr>`).join('');
}

$('#ctrl-voice-conversation')?.addEventListener('change', async (e) => {
  const cb = e.target;
  cb.disabled = true;
  try {
    const r = await api('/api/voice', { method: 'POST', body: { conversationEnabled: cb.checked } });
    toast(`voice conversation mode ${r.conversationSwitch ? 'enabled' : 'disabled'}`, 'ok');
  } catch (err) {
    cb.checked = !cb.checked; // revert
    toast(err.message, 'bad');
  } finally {
    cb.disabled = false;
    loadVoiceTab();
  }
});

// ---------- MODERATION TAB ----------
async function loadModerationTab() {
  await Promise.all([loadModerationData(), loadModRolesPanel(), loadBanAppeals()]);
}

// ---------- ban appeals ----------
async function loadBanAppeals() {
  try {
    const [cfgRes, listRes] = await Promise.all([api('/api/appeals/config'), api('/api/appeals')]);
    renderAppealConfig(cfgRes.config || {});
    renderAppealsTable(listRes.appeals || []);
  } catch (e) { /* silent — appeals service may not be up yet */ }
}
function renderAppealConfig(c) {
  $('#bapl-enabled').checked = c.enabled !== false;
  $('#bapl-review').value     = c.reviewChannelId || '';
  $('#bapl-ping').value       = c.pingRoleId || '';
  $('#bapl-invite').value     = c.inviteUrl || '';
}
function renderAppealsTable(rows) {
  $('#bapl-count').textContent = rows.length ? `(${rows.length})` : '';
  const statusPill = (s) => {
    const color = s === 'approved' ? '#57F287' : s === 'denied' ? '#ED4245' : '#FAA61A';
    return `<span style="color:${color};font-weight:600;">${escapeHtml(s)}</span>`;
  };
  $('#bapl-tbody').innerHTML = rows.map(a => `
    <tr>
      <td>${a.id}</td>
      <td>${escapeHtml(a.userName || a.userId)}</td>
      <td>${a.caseId ? '#' + a.caseId : '—'}</td>
      <td>${statusPill(a.status)}</td>
      <td>${escapeHtml(fmtTimeShort(a.createdAt))}</td>
      <td>${a.decidedBy ? escapeHtml(shortId(String(a.decidedBy))) : '—'}</td>
    </tr>`).join('') || '<tr><td colspan="6" class="dim">no appeals yet</td></tr>';
}
$('#bapl-config-save').addEventListener('click', async () => {
  const body = {
    enabled:         $('#bapl-enabled').checked,
    reviewChannelId: $('#bapl-review').value.trim() || null,
    pingRoleId:      $('#bapl-ping').value.trim() || null,
    inviteUrl:       $('#bapl-invite').value.trim() || null,
  };
  try { const r = await api('/api/appeals/config', { method: 'POST', body }); renderAppealConfig(r.config); toast('appeals config saved', 'ok'); }
  catch (e) { toast('save failed: ' + e.message, 'bad'); }
});
// ---------- economy ----------
let ecoShop = []; // in-memory copy of the shop items being edited

async function loadEconomyTab() {
  try {
    const [cfgRes, balRes] = await Promise.all([api('/api/economy/config'), api('/api/economy/balances')]);
    renderEconomyConfig(cfgRes.config || {});
    renderEconomyBalances(balRes || {});
  } catch (e) { /* silent — economy service may not be up yet */ }
}
const minOf = (ms) => Math.round((Number(ms) || 0) / 60000);
const msOf  = (min) => Math.round((Number(min) || 0) * 60000);

function renderEconomyConfig(c) {
  $('#eco-enabled').checked         = c.enabled !== false;
  $('#eco-currency-name').value     = c.currencyName || 'coins';
  $('#eco-currency-emoji').value    = c.currencyEmoji || '🪙';
  $('#eco-daily-amount').value      = c.daily?.amount ?? 150;
  $('#eco-daily-bonus').value       = c.daily?.streakBonus ?? 25;
  $('#eco-daily-streakmax').value   = c.daily?.streakMax ?? 7;
  $('#eco-work-min').value          = c.work?.min ?? 50;
  $('#eco-work-max').value          = c.work?.max ?? 200;
  $('#eco-work-cooldown').value     = minOf(c.work?.cooldownMs ?? 3600000);
  $('#eco-drops-enabled').checked   = c.drops?.enabled === true;
  $('#eco-drops-channels').value    = (c.drops?.channelIds || []).join(', ');
  $('#eco-drops-min').value         = c.drops?.min ?? 50;
  $('#eco-drops-max').value         = c.drops?.max ?? 250;
  $('#eco-drops-imin').value        = minOf(c.drops?.intervalMinMs ?? 1800000);
  $('#eco-drops-imax').value        = minOf(c.drops?.intervalMaxMs ?? 5400000);
  ecoShop = Array.isArray(c.shop) ? c.shop.map(it => ({ ...it })) : [];
  renderEconomyShop();
}

function renderEconomyShop() {
  $('#eco-shop').innerHTML = ecoShop.length
    ? ecoShop.map((it, i) => {
        const qty = it.quantity > 0 ? `${it.stock != null ? it.stock : it.quantity}/${it.quantity} left` : '∞';
        return `
      <li>
        <span><strong>${escapeHtml(it.name)}</strong> <span class="dim small">(${escapeHtml(it.id)})</span> — ${Number(it.price).toLocaleString()} · stock ${qty} · role <code>${escapeHtml(it.roleId || '—')}</code>${it.description ? ' · ' + escapeHtml(it.description) : ''}</span>
        <button class="ghost eco-shop-del" data-idx="${i}">remove</button>
      </li>`;
      }).join('')
    : '<li class="dim">no shop items yet</li>';
}

function renderEconomyBalances(d) {
  $('#eco-bal-summary').textContent = d.count != null ? `(${d.count} accounts · ${Number(d.totalCoins || 0).toLocaleString()} in circulation)` : '';
  const rows = d.top || [];
  $('#eco-bal-tbody').innerHTML = rows.map((r, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${escapeHtml(r.userName || r.userId)}</td>
      <td>${Number(r.coins || 0).toLocaleString()}</td>
      <td>${Number(r.bank || 0).toLocaleString()}</td>
      <td>${Number(r.net != null ? r.net : (Number(r.coins || 0) + Number(r.bank || 0))).toLocaleString()}</td>
      <td><button class="ghost eco-reset" data-id="${r.userId}">reset</button></td>
    </tr>`).join('') || '<tr><td colspan="6" class="dim">no balances yet</td></tr>';
}

$('#eco-config-save').addEventListener('click', async () => {
  const body = {
    enabled:       $('#eco-enabled').checked,
    currencyName:  $('#eco-currency-name').value.trim() || 'coins',
    currencyEmoji: $('#eco-currency-emoji').value.trim() || '🪙',
    daily: {
      amount:      Number($('#eco-daily-amount').value) || 0,
      streakBonus: Number($('#eco-daily-bonus').value) || 0,
      streakMax:   Number($('#eco-daily-streakmax').value) || 0,
    },
    work: {
      min:        Number($('#eco-work-min').value) || 0,
      max:        Number($('#eco-work-max').value) || 0,
      cooldownMs: msOf($('#eco-work-cooldown').value),
    },
  };
  try { const r = await api('/api/economy/config', { method: 'POST', body }); renderEconomyConfig(r.config); toast('economy config saved', 'ok'); }
  catch (e) { toast('save failed: ' + e.message, 'bad'); }
});

$('#eco-drops-save').addEventListener('click', async () => {
  const body = { drops: {
    enabled:       $('#eco-drops-enabled').checked,
    channelIds:    $('#eco-drops-channels').value.split(/[\s,]+/).filter(Boolean),
    min:           Number($('#eco-drops-min').value) || 1,
    max:           Number($('#eco-drops-max').value) || 1,
    intervalMinMs: msOf($('#eco-drops-imin').value),
    intervalMaxMs: msOf($('#eco-drops-imax').value),
  } };
  try { const r = await api('/api/economy/config', { method: 'POST', body }); renderEconomyConfig(r.config); toast('drop settings saved', 'ok'); }
  catch (e) { toast('save failed: ' + e.message, 'bad'); }
});

$('#eco-shop-add').addEventListener('click', () => {
  const id = $('#eco-shop-id').value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  const name = $('#eco-shop-name').value.trim();
  const roleId = $('#eco-shop-role').value.trim();
  const price = Number($('#eco-shop-price').value) || 0;
  const quantity = Number($('#eco-shop-qty').value) || 0;
  const description = $('#eco-shop-desc').value.trim();
  if (!id || !name || !/^\d{17,20}$/.test(roleId)) return toast('need an id, name, and valid role id', 'bad');
  ecoShop.push({ id, name, roleId, price, quantity, description });
  renderEconomyShop();
  ['#eco-shop-id', '#eco-shop-name', '#eco-shop-role', '#eco-shop-price', '#eco-shop-qty', '#eco-shop-desc'].forEach(s => { $(s).value = ''; });
});

$('#eco-shop').addEventListener('click', (e) => {
  const btn = e.target.closest('.eco-shop-del');
  if (!btn) return;
  ecoShop.splice(Number(btn.dataset.idx), 1);
  renderEconomyShop();
});

$('#eco-shop-save').addEventListener('click', async () => {
  try { const r = await api('/api/economy/config', { method: 'POST', body: { shop: ecoShop } }); renderEconomyConfig(r.config); toast('shop saved', 'ok'); }
  catch (e) { toast('save failed: ' + e.message, 'bad'); }
});

async function ecoAdjust(userId, mode, amount) {
  if (!/^\d{17,20}$/.test(String(userId || ''))) return toast('valid user id required', 'bad');
  try {
    await api('/api/economy/adjust', { method: 'POST', body: { userId, mode, amount } });
    toast(`${mode} done`, 'ok');
    await loadEconomyTab();
  } catch (e) { toast('failed: ' + e.message, 'bad'); }
}
$('#eco-adj-give').addEventListener('click', () => ecoAdjust($('#eco-adj-user').value.trim(), 'give', Number($('#eco-adj-amount').value) || 0));
$('#eco-adj-take').addEventListener('click', () => ecoAdjust($('#eco-adj-user').value.trim(), 'take', Number($('#eco-adj-amount').value) || 0));
$('#eco-adj-set').addEventListener('click',  () => ecoAdjust($('#eco-adj-user').value.trim(), 'set',  Number($('#eco-adj-amount').value) || 0));
$('#eco-bal-tbody').addEventListener('click', (e) => {
  const btn = e.target.closest('.eco-reset');
  if (btn) ecoAdjust(btn.dataset.id, 'reset', 0);
});

async function loadModerationData() {
  try {
    const m = await api('/api/moderation');
    renderRevive(m.chatRevive);
    // partition: Leadership = anyone with manager or hmod role; everyone else into Moderators
    const isLeadership = (mod) => mod.roles.includes('manager') || mod.roles.includes('hmod');
    const leadership = m.moderators.filter(isLeadership);
    const rest       = m.moderators.filter(mod => !isLeadership(mod));
    renderLeadership(leadership);
    renderModerators(rest);
    renderCases(m.recentCases, m.totalCases);
    $('#leadership-count').textContent = `(${leadership.length})`;
    $('#mod-count').textContent        = `(${rest.length})`;
  } catch (e) { toast('moderation load failed: ' + e.message, 'bad'); }
}
function renderRevive(r) {
  const panel = $('#revive-panel');
  const box   = $('#revive-state');
  if (r && r.active) {
    panel.classList.add('revive-active');
    box.innerHTML = `<div class="revive-bar active">
        <strong>on cooldown</strong> · ${fmtDur(r.remainingMs)} remaining · until ${fmtTime(r.untilMs)}
        <div class="dim small" style="margin-top:4px;">announce channel ${shortId(r.announceChannelId)} · message ${shortId(r.announceMessageId)}</div>
      </div>`;
  } else {
    panel.classList.remove('revive-active');
    box.innerHTML = `<div class="revive-bar"><strong>ready</strong> · the chat revive role can be pinged right now</div>`;
  }
}
// Discord embed color palette (matches utils.js sendCaseLog colorMap exactly)
const CASE_EMBED_COLORS = {
  ban: '#ED4245', kick: '#ED4245',
  mute: '#FAA61A',
  unmute: '#57F287', unban: '#57F287',
  warn: '#FEE75C',
  nick: '#3AA2FF', lock: '#3AA2FF', unlock: '#3AA2FF',
  delwarn: '#747F8D', dellog: '#747F8D',
};
const CASE_EMBED_DEFAULT = '#3AA2FF';

// Render a single case as a Discord-style embed card. Matches the fields shown in
// utils.js#sendCaseLog so what you see here = what gets posted to #case-logs.
function caseEmbedHtml(c) {
  const color = CASE_EMBED_COLORS[c.action] || CASE_EMBED_DEFAULT;
  const title = `Case ${c.caseId} | ${c.action || 'case'}`;
  const userField = c.user
    ? `<a href="https://discord.com/users/${escapeHtml(c.user)}" target="_blank" rel="noopener">${escapeHtml(c.userName || c.user)}</a><div class="case-embed-id">${escapeHtml(c.user)}</div>`
    : '<span class="dim">Unknown</span>';
  const fields = [
    c.reason ? `<div class="case-embed-field full"><div class="case-embed-field-name">Reason</div><div class="case-embed-field-value">${escapeHtml(c.reason)}</div></div>` : '',
    `<div class="case-embed-field inline"><div class="case-embed-field-name">User</div><div class="case-embed-field-value">${userField}</div></div>`,
    `<div class="case-embed-field inline"><div class="case-embed-field-name">Moderator</div><div class="case-embed-field-value"><span class="dim small">(this mod)</span></div></div>`,
    c.duration ? `<div class="case-embed-field inline"><div class="case-embed-field-name">Length</div><div class="case-embed-field-value">${escapeHtml(fmtDur(c.duration))}</div></div>` : '',
  ].filter(Boolean).join('');
  const footer = c.timestamp ? `<div class="case-embed-footer">ID: ${escapeHtml(c.user || 'N/A')} · ${escapeHtml(fmtTime(c.timestamp))}</div>` : '';
  return `<div class="case-embed" style="border-left-color: ${color};">
    <div class="case-embed-title">${escapeHtml(title)}</div>
    <div class="case-embed-fields">${fields}</div>
    ${footer}
  </div>`;
}

function renderModCasesPanel(cases) {
  if (!cases || !cases.length) return '<div class="dim" style="padding:12px;">no cases</div>';
  return `<div class="case-embeds-grid">${cases.map(caseEmbedHtml).join('')}</div>`;
}

// Track which mods' case-detail rows are currently expanded so the silent 15s tab refresh
// doesn't clobber the user's open state — and so a fresh page load defaults all rows closed.
const openCasesMods = new Set();

function modRowHtml(m) {
  const label = m.tag || m.displayName || shortId(m.id);
  const pills = m.roles.map(r => `<span class="role-pill ${r}">${escapeHtml(r)}</span>`).join('');
  const bd = ['ban','kick','mute','warn','unmute','unban','other']
    .filter(k => m.breakdown[k] > 0)
    .map(k => `<span class="b ${k}">${k} ${m.breakdown[k]}</span>`).join('');
  // Cases column: a single toggle button. Clicking expands the hidden sibling row below to show
  // every case this mod has worked on, formatted as Discord-style embed cards (matches the
  // #case-logs channel embeds 1:1). Open/closed state persists across silent refreshes via
  // openCasesMods — visibility controlled by the .is-open class (CSS), not inline styles.
  const detailId = `cases-detail-${escapeHtml(m.id)}`;
  const isOpen = openCasesMods.has(m.id);
  const arrowChar = isOpen ? '▼' : '▶';
  const openClass = isOpen ? ' is-open' : '';
  const casesCell = m.caseCount > 0
    ? `<button class="cases-toggle${openClass}" type="button" data-detail-id="${detailId}" data-mod-id="${escapeHtml(m.id)}">Cases <span class="cases-arrow">${arrowChar}</span></button>`
    : '<span class="dim">—</span>';
  const detailRow = m.caseCount > 0
    ? `<tr class="cases-detail-row${openClass}" id="${detailId}" data-mod-id="${escapeHtml(m.id)}">
        <td colspan="6">${renderModCasesPanel(m.allCases || [])}</td>
      </tr>`
    : '';
  return `<tr>
    <td><div>${escapeHtml(label)}</div><div class="dim small">${escapeHtml(m.id)}</div></td>
    <td><div class="mod-roles">${pills}</div></td>
    <td><strong>${m.caseCount}</strong></td>
    <td><div class="breakdown">${bd || '<span class="dim">—</span>'}</div></td>
    <td>${escapeHtml(fmtTimeShort(m.lastCaseAt))}</td>
    <td>${casesCell}</td>
  </tr>${detailRow}`;
}
function renderLeadership(mods) {
  const tb = $('#leadership-tbody');
  if (!mods || !mods.length) { tb.innerHTML = '<tr><td colspan="6" class="dim" style="text-align:center;">no managers or head mods</td></tr>'; return; }
  tb.innerHTML = mods.map(modRowHtml).join('');
}
function renderModerators(mods) {
  const tb = $('#mod-tbody');
  if (!mods || !mods.length) { tb.innerHTML = '<tr><td colspan="6" class="dim" style="text-align:center;">no moderators</td></tr>'; return; }
  tb.innerHTML = mods.map(modRowHtml).join('');
}

// Event delegation: toggle the case-detail row when the Cases button is clicked. One handler
// for both tables, survives re-renders since it's attached to the document. State is tracked
// in openCasesMods so silent refreshes don't reset it.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.cases-toggle');
  if (!btn) return;
  const id = btn.dataset.detailId;
  const modId = btn.dataset.modId;
  if (!id || !modId) return;
  const row = document.getElementById(id);
  if (!row) return;
  const arrow = btn.querySelector('.cases-arrow');
  const willOpen = !openCasesMods.has(modId);
  if (willOpen) openCasesMods.add(modId); else openCasesMods.delete(modId);
  row.classList.toggle('is-open', willOpen);
  btn.classList.toggle('is-open', willOpen);
  if (arrow) arrow.textContent = willOpen ? '▼' : '▶';
});
function renderCases(cases, total) {
  const tb = $('#case-tbody');
  $('#case-count').textContent = `(showing ${cases.length} of ${total})`;
  if (!cases.length) { tb.innerHTML = '<tr><td colspan="7" class="dim" style="text-align:center;">no cases</td></tr>'; return; }
  tb.innerHTML = cases.map(c => `
    <tr>
      <td>#${c.caseId}</td>
      <td><span class="role-pill ${escapeHtml(String(c.action || '').toLowerCase())}">${escapeHtml(c.action || '?')}</span></td>
      <td><code>${shortId(c.user)}</code></td>
      <td><code>${shortId(c.moderator)}</code></td>
      <td style="max-width:280px;word-break:break-word;">${escapeHtml(c.reason || c.text || '—')}</td>
      <td>${escapeHtml(fmtTimeShort(c.timestamp))}</td>
      <td class="case-actions">
        <button class="ghost case-edit"   data-id="${c.caseId}">edit</button>
        <button class="danger case-delete" data-id="${c.caseId}">delete</button>
      </td>
    </tr>
  `).join('');
  $$('#case-tbody .case-edit').forEach(b => b.addEventListener('click', () => openCaseEdit(cases.find(c => c.caseId === Number(b.dataset.id)))));
  $$('#case-tbody .case-delete').forEach(b => b.addEventListener('click', () => deleteCase(Number(b.dataset.id))));
}

// ---------- case edit modal ----------
function openModal(title, bodyHtml, onSave) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML    = bodyHtml;
  $('#modal-backdrop').classList.remove('hidden');
  const save = () => { onSave(); };
  $('#modal-save').onclick   = save;
  $('#modal-cancel').onclick = closeModal;
}
function closeModal() { $('#modal-backdrop').classList.add('hidden'); }
$('#modal-backdrop').addEventListener('click', e => { if (e.target.id === 'modal-backdrop') closeModal(); });

function openCaseEdit(c) {
  if (!c) return;
  openModal(`edit case #${c.caseId}`, `
    <label>action</label>
    <select id="m-action">
      ${['ban','kick','mute','unmute','unban','warn','nick','lock','unlock'].map(a =>
        `<option value="${a}" ${String(c.action) === a ? 'selected' : ''}>${a}</option>`).join('')}
    </select>
    <label>reason / text</label>
    <textarea id="m-reason">${escapeHtml(c.reason || c.text || '')}</textarea>
    <label>duration (ms, 0 = none)</label>
    <input type="number" id="m-duration" value="${c.duration || 0}" min="0" />
    <div class="dim small" style="margin-top:8px;">target: <code>${shortId(c.user)}</code> · moderator: <code>${shortId(c.moderator)}</code></div>
  `, async () => {
    const body = {
      action:   $('#m-action').value,
      reason:   $('#m-reason').value,
      duration: Number($('#m-duration').value) || 0,
    };
    try {
      await api('/api/moderation/cases/' + c.caseId, { method: 'PUT', body });
      toast('case updated', 'ok');
      closeModal();
      loadModerationTab();
    } catch (e) { toast(e.message, 'bad'); }
  });
}
async function deleteCase(id) {
  if (!confirm(`delete case #${id}? this cannot be undone.`)) return;
  try {
    await api('/api/moderation/cases/' + id, { method: 'DELETE' });
    toast('case deleted', 'ok');
    loadModerationTab();
  } catch (e) { toast(e.message, 'bad'); }
}

// ---------- MOD ROLES PANEL ----------
let modRolesData = null; // cached so chip handlers + modals can read

async function loadModRolesPanel() {
  try {
    modRolesData = await api('/api/mod-roles');
    renderModRolesPanel(modRolesData);
  } catch (e) { toast('mod roles load failed: ' + e.message, 'bad'); }
}

function renderModRolesPanel(d) {
  for (const tier of ['manager', 'hmod', 'mod']) {
    const list = $(`#tier-${tier}-chips`);
    const items = d.tiers[tier] || [];
    list.innerHTML = items.length
      ? items.map(r => roleChipHtml(r, tier)).join('')
      : '<li class="empty-row">no roles</li>';
  }
  const trialList = $('#tier-trial-chips');
  const trials = d.trialRoles || [];
  trialList.innerHTML = trials.length
    ? trials.map(r => trialChipHtml(r)).join('')
    : '<li class="empty-row">no trial roles</li>';
}
function roleChipHtml(r, tier) {
  const label = r.name ? escapeHtml(r.name) : `<span class="dim">role ${shortId(r.id)}</span>`;
  return `<li class="role-chip">
    <span class="rc-label">${label}</span>
    <span class="rc-id dim small">${escapeHtml(r.id)}</span>
    <button class="rc-del" data-tier="${tier}" data-id="${escapeHtml(r.id)}" title="remove">×</button>
  </li>`;
}
function trialChipHtml(r) {
  const label = r.name ? escapeHtml(r.name) : `<span class="dim">role ${shortId(r.id)}</span>`;
  const allowedCount = (r.allowed || []).length;
  return `<li class="role-chip trial-chip">
    <span class="rc-label">${label}</span>
    <span class="rc-id dim small">${escapeHtml(r.id)}</span>
    <span class="rc-allowed dim small">${allowedCount} cmd${allowedCount === 1 ? '' : 's'}</span>
    <button class="ghost rc-edit-trial" data-id="${escapeHtml(r.id)}">edit commands</button>
    <button class="rc-del" data-tier="trial" data-id="${escapeHtml(r.id)}" title="remove">×</button>
  </li>`;
}

// add-role buttons (manager / hmod / mod / trial)
$$('#mod-roles-panel button[data-add-tier]').forEach(btn => btn.addEventListener('click', async () => {
  const tier = btn.dataset.addTier;
  const inp = $(`#tier-${tier}-input`);
  const roleId = inp.value.trim();
  if (!/^\d{17,20}$/.test(roleId)) { toast('role id must be 17-20 digits', 'bad'); return; }
  try {
    if (tier === 'trial') await api('/api/mod-roles/trial', { method: 'POST', body: { roleId } });
    else await api(`/api/mod-roles/${tier}`, { method: 'POST', body: { roleId } });
    inp.value = '';
    toast(`added to ${tier}`, 'ok');
    await loadModRolesPanel();
    loadModerationData(); // role tags on the leadership/mod tables may change
  } catch (e) { toast(e.message, 'bad'); }
}));

// chip delete (× button) — delegated
$('#mod-roles-panel').addEventListener('click', async (e) => {
  const del = e.target.closest('.rc-del');
  if (del) {
    const tier = del.dataset.tier;
    const id = del.dataset.id;
    if (!confirm(`remove role ${id} from ${tier}?`)) return;
    try {
      await api(`/api/mod-roles/${tier}/${id}`, { method: 'DELETE' });
      toast(`removed from ${tier}`, 'ok');
      await loadModRolesPanel();
      loadModerationData();
    } catch (e2) { toast(e2.message, 'bad'); }
    return;
  }
  const edit = e.target.closest('.rc-edit-trial');
  if (edit) {
    const roleId = edit.dataset.id;
    const trial = (modRolesData?.trialRoles || []).find(r => r.id === roleId);
    if (trial) openCommandPickerModal({
      title: `edit allowed commands · ${trial.name || roleId}`,
      hint: 'pick which commands this trial role can run. trial roles have NO defaults — only what you check here.',
      available: modRolesData.availableCommands || [],
      checked: trial.allowed || [],
      modCommands: modRolesData.modCommands || [],
      onSave: async (allowed) => {
        await api(`/api/mod-roles/trial/${roleId}/allowed`, { method: 'PUT', body: { allowed } });
        toast('trial commands saved', 'ok');
        await loadModRolesPanel();
      },
    });
  }
});

// "edit hmod commands" — picks the EXTRAS list (mod-tier commands are always-on for hmod)
$('#edit-hmod-extras-btn').addEventListener('click', () => {
  if (!modRolesData) return;
  openCommandPickerModal({
    title: 'edit hmod extra commands',
    hint: 'base mod commands (in blue) are always allowed for hmod. check additional commands you want to delegate to head moderators (e.g. <code>fire</code>, <code>hire</code>, <code>say</code>).',
    available: modRolesData.availableCommands || [],
    checked: modRolesData.hmodExtras || [],
    modCommands: modRolesData.modCommands || [],
    alwaysOn: true, // mark mod-tier ones visually but don't make them togglable
    onSave: async (extras) => {
      await api('/api/mod-roles/hmod/extras', { method: 'PUT', body: { extras } });
      toast('hmod extras saved', 'ok');
      await loadModRolesPanel();
    },
  });
});

// Command picker modal — reused by hmod extras + trial allowed
function openCommandPickerModal({ title, hint, available, checked, modCommands, alwaysOn, onSave }) {
  const checkedSet = new Set(checked);
  const modSet = new Set(modCommands || []);
  // sort: mod-tier commands first, then everything else alphabetical
  const sorted = [...available].sort((a, b) => {
    const am = modSet.has(a), bm = modSet.has(b);
    if (am !== bm) return am ? -1 : 1;
    return a.localeCompare(b);
  });
  const rowsHtml = sorted.map(cmd => {
    const isMod = modSet.has(cmd);
    const disabled = alwaysOn && isMod;
    const isChecked = disabled || checkedSet.has(cmd);
    return `<label class="cmd-pick ${isMod ? 'is-mod' : ''}">
      <input type="checkbox" value="${escapeHtml(cmd)}" ${isChecked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
      <span>${escapeHtml(cmd)}</span>
      ${isMod ? '<span class="cmd-tag mod">mod</span>' : ''}
    </label>`;
  }).join('');
  openModal(title, `
    <p class="dim small">${hint}</p>
    <div class="cmd-pick-list">${rowsHtml || '<div class="dim">no commands available</div>'}</div>
  `, async () => {
    // collect all CHECKED but non-disabled inputs (so always-on mod commands aren't double-saved as extras)
    const chosen = $$('.cmd-pick input:not(:disabled)').filter(i => i.checked).map(i => i.value);
    try { await onSave(chosen); closeModal(); }
    catch (e) { toast(e.message, 'bad'); }
  });
}

// ---------- USERS ----------
let allUsers = [];
let selectedUid = null;

async function loadUsers() {
  try {
    allUsers = await api('/api/users');
    renderUserList();
  } catch (e) { toast('failed to load users: ' + e.message, 'bad'); }
}
function userDisplayLabel(u) { return u.knownName || u.displayName || `user ${shortId(u.id)}`; }
function renderUserList() {
  const filter = $('#user-search').value.trim().toLowerCase();
  const ul = $('#user-list');
  ul.innerHTML = '';
  const filtered = allUsers
    .filter(u => {
      if (!filter) return true;
      const hay = `${u.id} ${u.knownName || ''} ${u.displayName || ''}`.toLowerCase();
      return hay.includes(filter);
    })
    .sort((a, b) => (b.talkerCount - a.talkerCount) || (b.factCount - a.factCount));
  if (!filtered.length) { ul.innerHTML = '<li class="empty-row" style="cursor:default;">no users</li>'; return; }
  for (const u of filtered) {
    const li = document.createElement('li');
    if (u.id === selectedUid) li.classList.add('selected');
    li.innerHTML = `
      <div class="u-name">${escapeHtml(userDisplayLabel(u))}</div>
      <div class="u-meta">${u.factCount} fact${u.factCount === 1 ? '' : 's'} · ${u.talkerCount} msg${u.talkerCount === 1 ? '' : 's'} · ${shortId(u.id)}</div>
    `;
    li.addEventListener('click', () => {
      selectedUid = u.id;
      document.body.classList.add('user-selected'); // CSS uses this to swap to detail-only view on phones
      renderUserList();
      loadUserDetail(u.id);
    });
    ul.appendChild(li);
  }
}
$('#user-search').addEventListener('input', renderUserList);

async function loadUserDetail(uid, silent = false) {
  const wrap = $('#user-detail');
  if (!silent) wrap.innerHTML = '<div class="empty">loading…</div>';
  try {
    const u = await api('/api/users/' + uid);
    wrap.innerHTML = renderUserDetail(u);
    bindUserDetail(u);
  } catch (e) { if (!silent) wrap.innerHTML = `<div class="empty">error: ${escapeHtml(e.message)}</div>`; }
}
function renderUserDetail(u) {
  const convHtml = (u.conversations || []).map(c => {
    const msgs = (c.history || []).map(m => `
      <div class="conv-msg ${m.role === 'user' ? 'user' : 'assistant'}">
        <div class="role">${m.role}</div>
        ${escapeHtml(m.content || '')}
      </div>`).join('');
    return `<div class="conv-block"><h4>channel ${shortId(c.channelId)} · ${(c.history || []).length} messages</h4>${msgs || '<div class="dim">no history</div>'}</div>`;
  }).join('') || '<div class="dim">no conversation history</div>';

  return `
    <button class="ghost mobile-back" id="mobile-back-btn">← back to users</button>
    <h2>${escapeHtml(userDisplayLabel(u))}</h2>
    <div class="uid">${escapeHtml(u.id)}</div>
    <div class="detail-meta">
      <div class="m">
        <div class="m-label">known name <button class="m-edit" id="known-name-edit" title="edit">✎</button></div>
        <div class="m-value" id="known-name-value">${escapeHtml(u.knownName || '—')}</div>
      </div>
      <div class="m"><div class="m-label">display name</div><div class="m-value">${escapeHtml(u.displayName || '—')}</div></div>
      <div class="m"><div class="m-label">facts</div><div class="m-value">${u.facts.length}</div></div>
      <div class="m"><div class="m-label">messages</div><div class="m-value">${u.talkerCount}</div></div>
      <div class="m"><div class="m-label">last seen</div><div class="m-value">${escapeHtml(fmtTime(u.lastAt))}</div></div>
      <div class="m"><div class="m-label">profile created</div><div class="m-value">${escapeHtml(fmtTime(u.createdAt))}</div></div>
    </div>
    <div class="panel">
      <h2>facts</h2>
      <div class="add-row">
        <input type="text" id="user-add-input" placeholder="add a fact about this user…" maxlength="160" />
        <button id="user-add-btn">add</button>
      </div>
      <ul id="user-facts" class="fact-list">
        ${u.facts.length ? u.facts.map(f => factRowHtml(f)).join('') : '<li class="empty-row">no facts yet</li>'}
      </ul>
      <div class="row-actions">
        <button class="ghost" id="user-rescan-btn">rescan chat for new facts</button>
        <button class="warn" id="user-clear-btn">clear all facts</button>
        <button class="danger" id="user-wipe-btn">wipe entire profile</button>
      </div>
    </div>
    <div class="panel">
      <h2>conversation history</h2>
      ${convHtml}
    </div>
  `;
}
function factRowHtml(f) {
  return `<li><span class="fact-text">${escapeHtml(f)}</span><button class="fact-del" data-fact="${escapeHtml(f)}" title="delete">×</button></li>`;
}
function bindUserDetail(u) {
  const uid = u.id;

  // mobile back button — only visible on phones via CSS; returns to the sidebar
  const back = $('#mobile-back-btn');
  if (back) back.addEventListener('click', () => {
    selectedUid = null;
    document.body.classList.remove('user-selected');
    $('#user-detail').innerHTML = '<div class="empty">select a user on the left</div>';
    renderUserList();
  });

  // edit known name — opens the shared modal with a single text input
  $('#known-name-edit').addEventListener('click', () => {
    openModal(`edit known name`, `
      <label>known name (what bobby calls them)</label>
      <input type="text" id="m-known-name" value="${escapeHtml(u.knownName || '')}" maxlength="50" placeholder="leave blank to clear" />
      <div class="dim small" style="margin-top:8px;">setting a name for the first time also adds a <code>goes by "name"</code> fact. editing later just updates the name, no extra fact.</div>
    `, async () => {
      const v = $('#m-known-name').value.trim();
      try {
        const r = await api(`/api/users/${uid}/known-name`, { method: 'PUT', body: { name: v || null } });
        u.knownName = r.knownName;
        $('#known-name-value').textContent = r.knownName || '—';
        toast(r.knownName ? `known name set to "${r.knownName}"` : 'known name cleared', 'ok');
        closeModal();
        loadUsers(); // sidebar label may change
      } catch (e) { toast(e.message, 'bad'); }
    });
  });

  $('#user-add-btn').addEventListener('click', async () => {
    const inp = $('#user-add-input'); const f = inp.value.trim(); if (!f) return;
    try {
      const r = await api(`/api/users/${uid}/facts`, { method: 'POST', body: { fact: f } });
      inp.value = ''; refreshFactsList(r.facts); toast('fact added', 'ok'); loadUsers();
    } catch (e) { toast(e.message, 'bad'); }
  });
  $('#user-add-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('#user-add-btn').click(); });
  $('#user-facts').addEventListener('click', async e => {
    const btn = e.target.closest('.fact-del'); if (!btn) return;
    const fact = btn.dataset.fact;
    const remaining = (u.facts || []).filter(x => x !== fact);
    try {
      const r = await api(`/api/users/${uid}/facts`, { method: 'PUT', body: { facts: remaining } });
      u.facts = r.facts; refreshFactsList(r.facts); toast('fact removed', 'ok'); loadUsers();
    } catch (e2) { toast(e2.message, 'bad'); }
  });
  $('#user-rescan-btn').addEventListener('click', async () => {
    const btn = $('#user-rescan-btn'); btn.disabled = true; btn.textContent = 'scanning…';
    try {
      const r = await api(`/api/users/${uid}/rescan`, { method: 'POST' });
      u.facts = r.facts; refreshFactsList(r.facts);
      if (r.added.length) toast(`added ${r.added.length} new fact${r.added.length === 1 ? '' : 's'}: ${r.added.join(', ')}`, 'ok');
      else toast(`scanned ${r.scannedMessages} messages — nothing new${r.note ? ' (' + r.note + ')' : ''}`, '');
      loadUsers();
    } catch (e) { toast(e.message, 'bad'); }
    finally { btn.disabled = false; btn.textContent = 'rescan chat for new facts'; }
  });
  $('#user-clear-btn').addEventListener('click', async () => {
    if (!confirm(`clear ALL ${u.facts.length} fact(s) for ${userDisplayLabel(u)}?`)) return;
    try {
      const r = await api(`/api/users/${uid}/facts`, { method: 'DELETE' });
      u.facts = r.facts; refreshFactsList(r.facts); toast('facts cleared', 'ok'); loadUsers();
    } catch (e) { toast(e.message, 'bad'); }
  });
  $('#user-wipe-btn').addEventListener('click', async () => {
    if (!confirm(`PERMANENTLY wipe ALL data for ${userDisplayLabel(u)}? This removes facts, known name, talker count, and conversation history.`)) return;
    try {
      await api(`/api/users/${uid}`, { method: 'DELETE' });
      toast('profile wiped', 'ok');
      selectedUid = null;
      document.body.classList.remove('user-selected');
      $('#user-detail').innerHTML = '<div class="empty">profile wiped</div>';
      loadUsers();
    } catch (e) { toast(e.message, 'bad'); }
  });
}
function refreshFactsList(facts) {
  const ul = $('#user-facts'); if (!ul) return;
  ul.innerHTML = facts.length ? facts.map(f => factRowHtml(f)).join('') : '<li class="empty-row">no facts yet</li>';
}

// ---------- GROUP ----------
async function loadGroup() {
  try {
    const g = await api('/api/group');
    $('#group-channel-id').textContent = g.channelId ? '#' + shortId(g.channelId) : '';
    const tl = $('#top-talkers');
    tl.innerHTML = (g.topTalkers || []).map(t =>
      `<li><span class="t-name">${escapeHtml(t.name || 'unknown')}</span><span class="t-count">${t.count} msgs · ${shortId(t.id)}</span></li>`
    ).join('') || '<li class="empty-row">no talker stats yet</li>';
    renderGroupFacts(g.facts);
  } catch (e) { toast('failed to load group: ' + e.message, 'bad'); }
}
function renderGroupFacts(facts) {
  const ul = $('#group-facts');
  ul.innerHTML = facts.length
    ? facts.map(f => `<li><span class="fact-text">${escapeHtml(f)}</span><button class="fact-del" data-fact="${escapeHtml(f)}">×</button></li>`).join('')
    : '<li class="empty-row">no group facts yet</li>';
}
$('#group-add-btn').addEventListener('click', async () => {
  const inp = $('#group-add-input'); const f = inp.value.trim(); if (!f) return;
  try { const r = await api('/api/group/facts', { method: 'POST', body: { fact: f } }); inp.value = ''; renderGroupFacts(r.facts); toast('added', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});
$('#group-add-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('#group-add-btn').click(); });
$('#group-facts').addEventListener('click', async e => {
  const btn = e.target.closest('.fact-del'); if (!btn) return;
  const cur = $$('#group-facts .fact-text').map(x => x.textContent);
  const remaining = cur.filter(x => x !== btn.dataset.fact);
  try { const r = await api('/api/group/facts', { method: 'PUT', body: { facts: remaining } }); renderGroupFacts(r.facts); toast('removed', 'ok'); }
  catch (e2) { toast(e2.message, 'bad'); }
});
$('#group-clear-btn').addEventListener('click', async () => {
  if (!confirm('clear ALL group facts?')) return;
  try { const r = await api('/api/group/facts', { method: 'DELETE' }); renderGroupFacts(r.facts); toast('cleared', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});

// ---------- SELF ----------
async function loadSelf() {
  try { const s = await api('/api/self'); renderSelfFacts(s.facts); }
  catch (e) { toast('failed: ' + e.message, 'bad'); }
}
function renderSelfFacts(facts) {
  const ul = $('#self-facts');
  ul.innerHTML = facts.length
    ? facts.map(f => `<li><span class="fact-text">${escapeHtml(f)}</span><button class="fact-del" data-fact="${escapeHtml(f)}">×</button></li>`).join('')
    : '<li class="empty-row">no self facts yet</li>';
}
$('#self-add-btn').addEventListener('click', async () => {
  const inp = $('#self-add-input'); const f = inp.value.trim(); if (!f) return;
  try { const r = await api('/api/self/facts', { method: 'POST', body: { fact: f } }); inp.value = ''; renderSelfFacts(r.facts); toast('added', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});
$('#self-add-input').addEventListener('keydown', e => { if (e.key === 'Enter') $('#self-add-btn').click(); });
$('#self-facts').addEventListener('click', async e => {
  const btn = e.target.closest('.fact-del'); if (!btn) return;
  const cur = $$('#self-facts .fact-text').map(x => x.textContent);
  const remaining = cur.filter(x => x !== btn.dataset.fact);
  try { const r = await api('/api/self/facts', { method: 'PUT', body: { facts: remaining } }); renderSelfFacts(r.facts); toast('removed', 'ok'); }
  catch (e2) { toast(e2.message, 'bad'); }
});
$('#self-clear-btn').addEventListener('click', async () => {
  if (!confirm('clear ALL self facts? bobby will forget everything he believes about himself.')) return;
  try { const r = await api('/api/self/facts', { method: 'DELETE' }); renderSelfFacts(r.facts); toast('cleared', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});

// ---------- DANGER ----------
$('#wipe-all-btn').addEventListener('click', async () => {
  if (!confirm('wipe ALL facts (user + group + self + known names)? conversations and talker counts are preserved.')) return;
  try { await api('/api/wipe-all', { method: 'POST' }); toast('facts wiped', 'ok'); loadUsers(); loadGroup(); loadSelf(); refreshStats(); }
  catch (e) { toast(e.message, 'bad'); }
});
$('#wipe-everything-btn').addEventListener('click', async () => {
  if (!confirm('NUCLEAR: WIPE EVERYTHING — facts, conversations, group buffer, talker counts. bobby will start from zero. cannot be undone.')) return;
  if (!confirm('really sure? type the confirmation again. last chance.')) return;
  try { await api('/api/wipe-everything', { method: 'POST' }); toast('everything wiped — bobby is a blank slate', 'ok'); loadUsers(); loadGroup(); loadSelf(); refreshStats(); }
  catch (e) { toast(e.message, 'bad'); }
});

// ---------- TICKETS ----------
let ticketConfig = null;
let ticketTypes = [];

async function loadTicketsTab() {
  try {
    const [cfgRes, listRes] = await Promise.all([api('/api/tickets/config'), api('/api/tickets')]);
    ticketConfig = cfgRes.config;
    ticketTypes = (ticketConfig.types || []).slice();
    renderTicketConfig(ticketConfig);
    renderTypesEditor();
    renderTicketsTable(listRes.tickets || []);
    renderApplications(ticketConfig);
  } catch (e) { toast('tickets load failed: ' + e.message, 'bad'); }
}
function renderApplications(c) {
  const ap = c.applications || {};
  const p = ap.panel || {};
  $('#ap-panel-title').value   = p.title || '';
  $('#ap-panel-desc').value    = p.description || '';
  $('#ap-panel-color').value   = p.color || '';
  $('#ap-panel-channel').value = p.channelId || '';
  const va = ap.va || {};
  const an = ap.animator || {};
  const mo = ap.moderator || {};
  const ul = $('#ap-list');
  ul.innerHTML = `
    <li class="ticket-type-row">
      <span class="tt-emoji">🎙️</span>
      <span class="tt-label">${escapeHtml(va.buttonLabel || 'Voice Actor')}</span>
      <span class="tt-desc dim small">${va.enabled ? 'OPEN' : 'closed'} · name: ${escapeHtml(va.nameTemplate || 'va-application-{id}')}</span>
      <button class="ghost ap-edit" data-key="va">edit</button>
    </li>
    <li class="ticket-type-row">
      <span class="tt-emoji">🎬</span>
      <span class="tt-label">${escapeHtml(an.buttonLabel || 'Animator')}</span>
      <span class="tt-desc dim small">${an.enabled ? 'OPEN' : 'closed'} · name: ${escapeHtml(an.nameTemplate || 'animator-application-{id}')}</span>
      <button class="ghost ap-edit" data-key="animator">edit</button>
    </li>
    <li class="ticket-type-row">
      <span class="tt-emoji">🛡️</span>
      <span class="tt-label">${escapeHtml(mo.buttonLabel || 'Moderator')}</span>
      <span class="tt-desc dim small">${mo.enabled ? 'OPEN' : 'closed'} · name: ${escapeHtml(mo.nameTemplate || 'mod-application-{id}')}</span>
      <button class="ghost ap-edit" data-key="moderator">edit</button>
    </li>`;
}
const AP_META = {
  va:        { name: 'voice actor', label: 'Voice Actor', tmpl: 'va-application-{id}' },
  animator:  { name: 'animator',    label: 'Animator',    tmpl: 'animator-application-{id}' },
  moderator: { name: 'moderator',   label: 'Moderator',   tmpl: 'mod-application-{id}' },
};
function openAppEditor(key) {
  const a = (ticketConfig.applications && ticketConfig.applications[key]) || {};
  const meta = AP_META[key] || { name: key, label: key, tmpl: `${key}-application-{id}` };
  openModal(`edit application · ${meta.name}`, `
    <label><input type="checkbox" id="m-ap-enabled" ${a.enabled ? 'checked' : ''} /> applications open (accepting)</label>
    <label>button label</label>
    <input type="text" id="m-ap-label" maxlength="80" value="${escapeHtml(a.buttonLabel || '')}" placeholder="${escapeHtml(meta.label)}" />
    <label>panel description (shown under the apply button)</label>
    <input type="text" id="m-ap-paneldesc" maxlength="200" value="${escapeHtml(a.panelDescription || '')}" />
    <label>category id (managers-only channels are created here)</label>
    <input type="text" id="m-ap-cat" maxlength="20" value="${escapeHtml(a.categoryId || '')}" placeholder="defaults to the global tickets category" />
    <label>log channel id</label>
    <input type="text" id="m-ap-log" maxlength="20" value="${escapeHtml(a.logChannelId || '')}" placeholder="defaults to the global log channel" />
    <label>extra admin role id (besides managers)</label>
    <input type="text" id="m-ap-admin" maxlength="20" value="${escapeHtml(a.ticketsAdminRoleId || '')}" placeholder="optional" />
    <label>ping role id on open</label>
    <input type="text" id="m-ap-ping" maxlength="20" value="${escapeHtml(a.pingRoleId || '')}" placeholder="optional — no ping by default" />
    <label>channel name template</label>
    <input type="text" id="m-ap-name" maxlength="90" value="${escapeHtml(a.nameTemplate || '')}" placeholder="${escapeHtml(meta.tmpl)}" />
    <div class="dim small" style="margin-top:4px;">placeholders: <code>{id}</code> <code>{username}</code></div>
    <label>welcome embed title</label>
    <input type="text" id="m-ap-wtitle" maxlength="256" value="${escapeHtml(a.welcomeTitle || '')}" />
    <label>welcome embed description (how the app works)</label>
    <textarea id="m-ap-wdesc" maxlength="2000">${escapeHtml(a.welcomeDescription || '')}</textarea>
    <div class="dim small" style="margin-top:4px;">placeholders: <code>{user}</code> <code>{id}</code> · markdown supported</div>
  `, async () => {
    const body = { applications: { [key]: {
      enabled: $('#m-ap-enabled').checked,
      buttonLabel: $('#m-ap-label').value.trim(),
      panelDescription: $('#m-ap-paneldesc').value.trim(),
      categoryId: $('#m-ap-cat').value.trim() || null,
      logChannelId: $('#m-ap-log').value.trim() || null,
      ticketsAdminRoleId: $('#m-ap-admin').value.trim() || null,
      pingRoleId: $('#m-ap-ping').value.trim() || null,
      nameTemplate: $('#m-ap-name').value.trim(),
      welcomeTitle: $('#m-ap-wtitle').value.trim(),
      welcomeDescription: $('#m-ap-wdesc').value.trim(),
    } } };
    try {
      const r = await api('/api/tickets/config', { method: 'POST', body });
      ticketConfig = r.config;
      renderApplications(ticketConfig);
      toast('application saved — post the applications panel to update it', 'ok');
      closeModal();
    } catch (e) { toast(e.message, 'bad'); }
  });
}
$('#ap-list').addEventListener('click', (e) => {
  const edit = e.target.closest('.ap-edit');
  if (edit) openAppEditor(edit.dataset.key);
});
function appPanelBody() {
  return { applications: { panel: {
    title: $('#ap-panel-title').value.trim(),
    description: $('#ap-panel-desc').value.trim(),
    color: $('#ap-panel-color').value.trim() || null,
    channelId: $('#ap-panel-channel').value.trim() || null,
  } } };
}
$('#ap-panel-save').addEventListener('click', async () => {
  try { const r = await api('/api/tickets/config', { method: 'POST', body: appPanelBody() }); ticketConfig = r.config; toast('applications panel saved', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});
$('#ap-panel-post').addEventListener('click', async () => {
  const btn = $('#ap-panel-post'); btn.disabled = true;
  try {
    await api('/api/tickets/config', { method: 'POST', body: appPanelBody() });
    await api('/api/tickets/applications-panel', { method: 'POST' });
    toast('applications panel posted', 'ok');
  } catch (e) { toast(e.message, 'bad'); }
  finally { btn.disabled = false; }
});
function renderTicketConfig(c) {
  $('#tk-category').value       = c.categoryId || '';
  $('#tk-log').value            = c.logChannelId || '';
  $('#tk-adminrole').value      = c.ticketsAdminRoleId || '';
  $('#tk-pingrole').value       = c.pingRoleId || '';
  $('#tk-maxopen').value        = c.maxOpenPerUser || 1;
  $('#tk-panel-title').value    = c.panel?.title || '';
  $('#tk-panel-desc').value     = c.panel?.description || '';
  $('#tk-panel-color').value    = c.panel?.color || '';
  $('#tk-panel-thumb').value    = c.panel?.thumbnailUrl || '';
  $('#tk-panel-image').value    = c.panel?.imageUrl || '';
  $('#tk-panel-channel').value  = c.panel?.channelId || '';
}
function renderTypesEditor() {
  const ul = $('#tk-types');
  ul.innerHTML = ticketTypes.length
    ? ticketTypes.map((t, i) => `<li class="ticket-type-row">
        <span class="tt-emoji">${escapeHtml(t.emoji || '•')}</span>
        <span class="tt-label">${escapeHtml(t.label)}</span>
        <span class="tt-desc dim small">${escapeHtml(t.description || '')}</span>
        <button class="ghost tt-edit" data-idx="${i}">edit</button>
        <button class="rc-del" data-idx="${i}" title="remove">×</button>
      </li>`).join('')
    : '<li class="empty-row">no types — add at least one</li>';
}
function openTypeEditor(idx) {
  const t = ticketTypes[idx]; if (!t) return;
  openModal(`edit ticket type · ${t.label || ''}`, `
    <label>label (button name)</label>
    <input type="text" id="m-tt-label" maxlength="80" value="${escapeHtml(t.label || '')}" />
    <label>panel description (shown under the button on the panel)</label>
    <input type="text" id="m-tt-desc" maxlength="90" value="${escapeHtml(t.description || '')}" />
    <label>emoji (optional)</label>
    <input type="text" id="m-tt-emoji" maxlength="8" value="${escapeHtml(t.emoji || '')}" />

    <label>category id (where this type's channels are created)</label>
    <input type="text" id="m-tt-cat" maxlength="20" value="${escapeHtml(t.categoryId || '')}" placeholder="defaults to the global tickets category" />
    <label>log channel id (transcripts for this type)</label>
    <input type="text" id="m-tt-log" maxlength="20" value="${escapeHtml(t.logChannelId || '')}" placeholder="defaults to the global log channel" />
    <label>tickets-admin role id (staff for this type)</label>
    <input type="text" id="m-tt-admin" maxlength="20" value="${escapeHtml(t.ticketsAdminRoleId || '')}" placeholder="defaults to the global admin role" />
    <label>ping role id (pinged when this type opens)</label>
    <input type="text" id="m-tt-ping" maxlength="20" value="${escapeHtml(t.pingRoleId || '')}" placeholder="defaults to the global ping role" />

    <label>channel name template</label>
    <input type="text" id="m-tt-name" maxlength="90" value="${escapeHtml(t.nameTemplate || '')}" placeholder="ticket-{id}" />
    <div class="dim small" style="margin-top:4px;">placeholders: <code>{id}</code> <code>{username}</code> <code>{type}</code> — defaults to <code>ticket-{id}</code></div>

    <label>welcome embed title</label>
    <input type="text" id="m-tt-wtitle" maxlength="256" value="${escapeHtml(t.welcomeTitle || '')}" placeholder="Ticket #{id} — {type}" />
    <label>welcome embed description</label>
    <textarea id="m-tt-wdesc" maxlength="2000" placeholder="Thanks {user}, a staff member will be with you shortly…">${escapeHtml(t.welcomeDescription || '')}</textarea>
    <div class="dim small" style="margin-top:4px;">placeholders: <code>{user}</code> <code>{type}</code> <code>{id}</code> · markdown supported</div>
  `, async () => {
    const label = $('#m-tt-label').value.trim();
    if (!label) { toast('label required', 'bad'); return; }
    ticketTypes[idx] = {
      value: t.value, // keep the value stable so button ids / open links don't change
      label,
      description: $('#m-tt-desc').value.trim() || undefined,
      emoji: $('#m-tt-emoji').value.trim() || undefined,
      categoryId: $('#m-tt-cat').value.trim() || undefined,
      logChannelId: $('#m-tt-log').value.trim() || undefined,
      ticketsAdminRoleId: $('#m-tt-admin').value.trim() || undefined,
      pingRoleId: $('#m-tt-ping').value.trim() || undefined,
      nameTemplate: $('#m-tt-name').value.trim() || undefined,
      welcomeTitle: $('#m-tt-wtitle').value.trim() || undefined,
      welcomeDescription: $('#m-tt-wdesc').value.trim() || undefined,
    };
    try {
      const r = await api('/api/tickets/config', { method: 'POST', body: { types: ticketTypes } });
      ticketConfig = r.config;
      ticketTypes = (r.config.types || []).slice();
      renderTypesEditor();
      toast('type saved — re-post the panel to update its appearance', 'ok');
      closeModal();
    } catch (e) { toast(e.message, 'bad'); }
  });
}
function renderTicketsTable(list) {
  $('#tk-count').textContent = `(${list.length})`;
  const tb = $('#tk-tbody');
  if (!list.length) { tb.innerHTML = '<tr><td colspan="7" class="dim" style="text-align:center;">no tickets yet</td></tr>'; return; }
  tb.innerHTML = list.map(t => `
    <tr>
      <td>#${t.num || t.id}</td>
      <td>${escapeHtml(t.typeLabel || t.type)}</td>
      <td>${escapeHtml(t.ownerName || shortId(t.ownerId))}<div class="dim small">${shortId(t.ownerId)}</div></td>
      <td><span class="role-pill ${t.status === 'open' ? 'mod' : 'other'}">${escapeHtml(t.status)}</span></td>
      <td>${escapeHtml(fmtTimeShort(t.createdAt))}</td>
      <td>${t.closedAt ? escapeHtml(fmtTimeShort(t.closedAt)) : '—'}</td>
      <td>${t.hasTranscript ? `<button class="ghost tk-view" data-id="${t.id}">view</button>` : '<span class="dim">—</span>'}</td>
    </tr>`).join('');
  $$('#tk-tbody .tk-view').forEach(b => b.addEventListener('click', () => viewTranscript(Number(b.dataset.id))));
}
async function viewTranscript(id) {
  try {
    const r = await api('/api/tickets/' + id + '/transcript');
    openModal(`transcript · ticket #${id}`, `<pre class="transcript-view">${escapeHtml(r.transcript || '(empty)')}</pre>`, () => closeModal());
  } catch (e) { toast(e.message, 'bad'); }
}

// type add/remove (edits the in-memory ticketTypes; persisted on "save panel"/"post")
$('#tk-type-add').addEventListener('click', () => {
  const label = $('#tk-type-label').value.trim();
  if (!label) { toast('type label required', 'bad'); return; }
  ticketTypes.push({
    label,
    description: $('#tk-type-desc').value.trim() || undefined,
    emoji: $('#tk-type-emoji').value.trim() || undefined,
    value: label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 40),
  });
  $('#tk-type-label').value = ''; $('#tk-type-desc').value = ''; $('#tk-type-emoji').value = '';
  renderTypesEditor();
});
$('#tk-types').addEventListener('click', (e) => {
  const edit = e.target.closest('.tt-edit');
  if (edit) { openTypeEditor(Number(edit.dataset.idx)); return; }
  const del = e.target.closest('.rc-del');
  if (del) { ticketTypes.splice(Number(del.dataset.idx), 1); renderTypesEditor(); }
});

$('#tk-config-save').addEventListener('click', async () => {
  const body = {
    categoryId:         $('#tk-category').value.trim() || null,
    logChannelId:       $('#tk-log').value.trim() || null,
    ticketsAdminRoleId: $('#tk-adminrole').value.trim() || null,
    pingRoleId:         $('#tk-pingrole').value.trim() || null,
    maxOpenPerUser:     Number($('#tk-maxopen').value) || 1,
  };
  try { const r = await api('/api/tickets/config', { method: 'POST', body }); ticketConfig = r.config; toast('config saved', 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
});

function panelBody() {
  return {
    panel: {
      title: $('#tk-panel-title').value.trim(),
      description: $('#tk-panel-desc').value.trim(),
      color: $('#tk-panel-color').value.trim() || null,
      thumbnailUrl: $('#tk-panel-thumb').value.trim() || null,
      imageUrl: $('#tk-panel-image').value.trim() || null,
      channelId: $('#tk-panel-channel').value.trim() || null,
    },
    types: ticketTypes,
  };
}
$('#tk-panel-save').addEventListener('click', async () => {
  try {
    const r = await api('/api/tickets/config', { method: 'POST', body: panelBody() });
    ticketConfig = r.config; ticketTypes = (r.config.types || []).slice(); renderTypesEditor();
    toast('panel saved', 'ok');
  } catch (e) { toast(e.message, 'bad'); }
});
$('#tk-panel-post').addEventListener('click', async () => {
  const btn = $('#tk-panel-post'); btn.disabled = true;
  try {
    await api('/api/tickets/config', { method: 'POST', body: panelBody() });
    await api('/api/tickets/panel', { method: 'POST' });
    toast('panel posted to channel', 'ok');
  } catch (e) { toast(e.message, 'bad'); }
  finally { btn.disabled = false; }
});

// ---------- AUTO ROLES ----------
let autoRules = [];              // in-memory copy of the rules being edited
let arRolesById = new Map();     // roleId -> roleName, for display + the datalist

async function loadAutoRolesTab() {
  try {
    const r = await api('/api/autoroles/config');
    arRolesById = new Map((r.roles || []).map(x => [x.id, x.name]));
    renderAutoRolesDatalist(r.roles || []);
    $('#ar-enabled').checked = r.config?.enabled !== false;
    autoRules = Array.isArray(r.config?.rules) ? r.config.rules.map(x => ({ ...x })) : [];
    renderAutoRules();
  } catch (e) { toast('auto-roles load failed: ' + e.message, 'bad'); }
}

function renderAutoRolesDatalist(roles) {
  const dl = $('#ar-roles-list');
  if (!dl) return;
  dl.innerHTML = roles.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.name)}</option>`).join('');
}

function arRoleLabel(id) {
  const name = arRolesById.get(id);
  return name
    ? `<span class="role-chip"><span class="rc-label">${escapeHtml(name)}</span><span class="rc-id dim small">${escapeHtml(id)}</span></span>`
    : `<span class="role-chip"><span class="rc-label dim">role ${escapeHtml(shortId(id))}</span><span class="rc-id dim small">${escapeHtml(id)}</span></span>`;
}
function arRoleChips(ids) {
  if (!ids || !ids.length) return '<span class="dim">—</span>';
  return ids.map(arRoleLabel).join(' ');
}

function renderAutoRules() {
  $('#ar-count').textContent = autoRules.length ? `(${autoRules.length})` : '';
  const ul = $('#ar-rules');
  if (!autoRules.length) { ul.innerHTML = '<li class="empty-row">no rules yet — add one below</li>'; return; }
  ul.innerHTML = autoRules.map((r, i) => `
    <li>
      <span>
        <strong>on gain of ${arRoleLabel(r.triggerRoleId)}</strong>
        ${r.enabled === false ? '<span class="role-pill other">disabled</span>' : ''}
        <div class="dim small" style="margin-top:6px;">add on gain: ${arRoleChips(r.addRoleIds)}</div>
        <div class="dim small" style="margin-top:4px;">remove on lose: ${arRoleChips(r.removeRoleIds)}</div>
      </span>
      <span>
        <button class="ghost ar-toggle" data-idx="${i}">${r.enabled === false ? 'enable' : 'disable'}</button>
        <button class="rc-del ar-rule-del" data-idx="${i}" title="remove">×</button>
      </span>
    </li>`).join('');
}

const parseIds = (s) => Array.from(new Set(String(s || '').split(/[\s,]+/).filter(Boolean)));

$('#ar-rule-add').addEventListener('click', () => {
  const trigger = $('#ar-trigger').value.trim();
  if (!/^\d{17,20}$/.test(trigger)) return toast('trigger role id must be 17-20 digits', 'bad');
  const addRoleIds = parseIds($('#ar-add').value);
  const removeRoleIds = parseIds($('#ar-remove').value);
  const bad = [...addRoleIds, ...removeRoleIds].find(id => !/^\d{17,20}$/.test(id));
  if (bad) return toast(`"${bad}" is not a valid role id`, 'bad');
  if (!addRoleIds.length && !removeRoleIds.length) return toast('add or remove at least one role', 'bad');
  autoRules.push({ triggerRoleId: trigger, addRoleIds, removeRoleIds, enabled: true });
  ['#ar-trigger', '#ar-add', '#ar-remove'].forEach(s => { $(s).value = ''; });
  renderAutoRules();
  toast('rule added — click "save rules" to apply', '');
});

$('#ar-rules').addEventListener('click', (e) => {
  const del = e.target.closest('.ar-rule-del');
  if (del) { autoRules.splice(Number(del.dataset.idx), 1); renderAutoRules(); return; }
  const tog = e.target.closest('.ar-toggle');
  if (tog) {
    const r = autoRules[Number(tog.dataset.idx)];
    if (r) { r.enabled = r.enabled === false; renderAutoRules(); }
  }
});

$('#ar-enabled-save').addEventListener('click', async () => {
  try {
    const r = await api('/api/autoroles/config', { method: 'POST', body: { enabled: $('#ar-enabled').checked } });
    $('#ar-enabled').checked = r.config?.enabled !== false;
    toast('auto-roles ' + (r.config?.enabled !== false ? 'enabled' : 'disabled'), 'ok');
  } catch (e) { toast('save failed: ' + e.message, 'bad'); }
});

$('#ar-rules-save').addEventListener('click', async () => {
  try {
    const r = await api('/api/autoroles/config', { method: 'POST', body: { rules: autoRules } });
    autoRules = Array.isArray(r.config?.rules) ? r.config.rules.map(x => ({ ...x })) : [];
    renderAutoRules();
    toast('rules saved', 'ok');
  } catch (e) { toast('save failed: ' + e.message, 'bad'); }
});

$('#ar-sync-btn').addEventListener('click', async () => {
  if (!confirm('grant linked roles to everyone who already has a trigger role now? this only ADDS roles (never removes) and may take a moment on big servers.')) return;
  const btn = $('#ar-sync-btn'); btn.disabled = true; btn.textContent = 'syncing…';
  try {
    const r = await api('/api/autoroles/sync', { method: 'POST' });
    if (r.note) toast(r.note, '');
    else toast(`synced ${r.scanned} members · updated ${r.updated} · ${r.added} role grant${r.added === 1 ? '' : 's'}`, 'ok');
  } catch (e) { toast('sync failed: ' + e.message, 'bad'); }
  finally { btn.disabled = false; btn.textContent = 'sync existing holders'; }
});

// ---------- boot ----------
async function tick() { await Promise.all([refreshStats(), refreshOllama()]); }

function isInputFocused() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
function isModalOpen() { return !$('#modal-backdrop').classList.contains('hidden'); }

async function refreshActiveTabSilently() {
  if (isInputFocused() || isModalOpen()) return;
  const name = activeTabName();
  try {
    if (name === 'voice')      return await loadVoiceTab();
    if (name === 'moderation') return await loadModerationTab();
    if (name === 'tickets')    return await loadTicketsTab();
    if (name === 'economy')    return await loadEconomyTab();
    if (name === 'autoroles')  return await loadAutoRolesTab();
    if (name === 'ollama') {
      const sub = activeSubtabName();
      if (sub === 'overview') return await loadOllamaTab();
      if (sub === 'group')    return await loadGroup();
      if (sub === 'self')     return await loadSelf();
      if (sub === 'users') {
        allUsers = await api('/api/users');
        renderUserList();
        if (selectedUid) await loadUserDetail(selectedUid, true);
      }
    }
  } catch (e) { /* silent — toast on next manual action */ }
}

// restore saved tab (fall back to ollama)
let initialTab = 'ollama';
try {
  const saved = localStorage.getItem(ACTIVE_TAB_KEY);
  if (saved && $(`.tab[data-tab="${saved}"]`)) initialTab = saved;
} catch (e) {}
activateTab(initialTab);
document.body.classList.remove('user-selected'); // start on user list, not detail

tick();
onTabSwitch(initialTab);
setInterval(tick, 10_000);                      // top cards every 10s
setInterval(refreshActiveTabSilently, 15_000);  // active pane content every 15s
