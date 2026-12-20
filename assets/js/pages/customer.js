// Customer experience: join via QR (?b=slug) and the digital card app (?c=token). No login.
import { getService } from '../data/index.js';
import { CONFIG, walletFnUrl, appleFnUrl, baseUrl } from '../config.js';
import { t, setLang, lang, fmtNum, fmtDate, fmtTime, ago, unitWord, tierName, rewardName, programName, appName, fmtMoney } from '../core/i18n.js';
import { tierFor, nextTier, CHANNELS, canOperate, stampGoal, stampState, readyCount, isStampy, priceOrder, ORDER_OPEN, DAY, deliveryAreas, leadOf, asapOk, orderSlots, isDelivery, referralSettings } from '../core/loyalty.js';
import { esc, icon, $, showError, toast, modal, qrSvg, errText, legalLink, legalLinks, copyText, waLink } from '../ui/ui.js';
import { renderCard } from '../ui/card.js';
import { EV_ICON, eventTitle, signed, evName } from './biz-common.js';
import { wallet, snapshot } from '../core/wallet.js';

const S = await getService();
const root = document.getElementById('root');
const qs = new URLSearchParams(location.search);
const LANG_KEY = 'nuqta_cust_lang';
const applyLang = (bizLang) => setLang(localStorage.getItem(LANG_KEY) || bizLang || 'ar', { persist: false });
const toggleLang = () => { localStorage.setItem(LANG_KEY, lang === 'ar' ? 'en' : 'ar'); setLang(lang === 'ar' ? 'en' : 'ar', { persist: false }); };
const brand = (b) => { document.querySelector('meta[name=theme-color]').content = b.colors?.bg || '#0F6E5C'; document.title = programName(b); };

if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
let installPrompt = null;
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; document.querySelector('[data-install]')?.removeAttribute('hidden'); });
// "Notify me when my order is ready" (web push). Android/desktop browsers; iPhone only from the Home Screen app.
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && !!CONFIG.PUSH_PUBLIC_KEY && location.protocol === 'https:';
const pushKey = (token) => 'nuqta_push_' + token;
const pushOn = (token) => { try { return Notification.permission === 'granted' && localStorage.getItem(pushKey(token)) === '1'; } catch { return false; } };
function b64ToBytes(s) { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); }
// Must start inside a tap (browsers only ask for permission then); finishes after the order is sent.
function askPush(token) {
  if (!pushSupported()) return Promise.resolve(false);
  const perm = Notification.permission === 'granted' ? Promise.resolve('granted') : Notification.requestPermission();
  return perm.then(async (p) => {
    if (p !== 'granted') return false;
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(CONFIG.PUSH_PUBLIC_KEY) }));
    await S.savePushSubscription(token, sub);
    try { localStorage.setItem(pushKey(token), '1'); } catch { /* ignore */ }
    return true;
  }).catch((e) => { console.warn('push', e); return false; });
}

// Back-to-wallet button used in the card and join headers.
const walletLink = () => `<a class="btn ghost sm icon" href="rewards.html" aria-label="${t('w_title')}" title="${t('w_title')}">${icon(lang === 'ar' ? 'chevron' : 'back')}</a>`;

// "Add to Google Wallet": a plain link to the server function, which creates the pass and opens Google.
function googleWalletButton(fn, token, card) {
  const href = `${fn}/save?t=${encodeURIComponent(token)}`;
  const face = CONFIG.GOOGLE_WALLET.officialButton
    ? `<img src="assets/img/gwallet-${lang}.svg" alt="${esc(t('gw_add'))}" height="48">`
    : `<span class="gw-btn">${icon('card')}${t('gw_add')}</span>`;
  return `<div class="gw"><a class="gw-link" href="${esc(href)}" rel="noopener">${face}</a>
    <p class="tiny muted">${card.walletGoogle ? `${icon('check')} ${t('gw_in')}` : t('gw_hint')}</p></div>`;
}
// "Add to Apple Wallet": downloads the signed .pkpass; Safari then shows Apple's "Add" screen.
function appleWalletButton(fn, token, card) {
  const href = `${fn}/pass?t=${encodeURIComponent(token)}`;
  const face = CONFIG.APPLE_WALLET.officialButton
    ? `<img src="assets/img/applewallet-${lang}.svg" alt="${esc(t('aw_add'))}" height="48">`
    : `<span class="gw-btn">${icon('card')}${t('aw_add')}</span>`;
  return `<div class="gw"><a class="gw-link" href="${esc(href)}">${face}</a>
    <p class="tiny muted">${card.walletApple ? `${icon('check')} ${t('aw_in')}` : t('aw_hint')}</p></div>`;
}
const isAndroid = /android/i.test(navigator.userAgent);
// Show the wallet that fits the phone: Apple on iPhone, Google on Android, both on a computer.
function walletButtons(token, card, firebase) {
  const g = firebase ? walletFnUrl() : '', a = firebase ? appleFnUrl() : '';
  const showG = g && !isIOS, showA = a && !isAndroid;
  return { any: !!(showG || showA), html: `${showA ? appleWalletButton(a, token, card) : ''}${showG ? googleWalletButton(g, token, card) : ''}` };
}

// ── Join ───────────────────────────────────────────────
async function join(slug) {
  const b = await S.getBusinessBySlug(slug);
  if (!b) { root.className = 'center-load'; root.innerHTML = `<p class="muted">${t('err_not-found')}</p>`; return; }
  const saved = wallet.tokenFor(b.id);
  if (saved && !qs.has('new')) return location.replace(`rewards.html?c=${saved}`);
  applyLang(b.lang); brand(b);
  const unit = unitWord(b.program, b.currency);
  const paused = !canOperate(b);
  // Bring a friend: joined from a friend's invite link (?r=CODE). Only a real code counts.
  const rc = referralSettings(b.program);
  const ref = qs.get('r') && !paused && (await S.inviteValid(b.id, qs.get('r'), b.program)) ? qs.get('r').toUpperCase() : '';

  const draw = () => {
    root.className = 'cust'; root.style.setProperty('--cb', b.colors?.bg || '#0F6E5C'); root.style.paddingBottom = '24px';
    root.innerHTML = `
    <header class="join-hero" style="color:${esc(b.colors?.text || '#fff')}">
      ${wallet.all().length ? `<a class="btn ghost sm" href="rewards.html" style="position:absolute;top:12px;inset-inline-start:12px;color:inherit">${icon('card')}${t('w_title')}</a>` : ''}
      <button class="btn ghost sm" id="lang" style="position:absolute;top:12px;inset-inline-end:12px;color:inherit">${t('switch_lang')}</button>
      ${b.logo ? `<img src="${esc(b.logo)}" alt="">` : ''}
      <h1>${t('join_title', { biz: esc(b.name) })}</h1>
      <p>${t('join_sub', { unit: esc(unit) })}${b.program.welcomeBonus ? ' ' + t('join_bonus', { n: fmtNum(b.program.welcomeBonus), unit: esc(unit) }) : ''}</p>
    </header>
    <div class="cust-body">
      ${ref ? `<div class="note" style="background:var(--ok-tint);color:var(--ok)">${icon('heart')}<span><b>${t('rf_join_title')}</b><br><span class="small">${rc.welcome ? t('rf_join_sub', { n: fmtNum(rc.welcome), unit: esc(unit) }) : t('rf_join_sub0')}</span></span></div>` : ''}
      ${paused ? `<div class="note">${icon('info')}<span>${t('c_paused')}</span></div>` : `
      <form class="form" id="jf" novalidate>
        <label class="field"><span>${t('first_name')}</span><input class="input" name="firstName" autocomplete="given-name" required maxlength="40" style="min-height:52px"></label>
        <label class="field"><span>${t('phone')}</span><input class="input" name="phone" type="tel" inputmode="tel" autocomplete="tel" required dir="ltr" placeholder="09XX XXX XXX" style="min-height:52px"></label>
        <label class="field"><span>${t('email')} <span class="muted">(${t('optional')})</span></span><input class="input" name="email" type="email" autocomplete="email" dir="ltr" style="min-height:52px"></label>
        <label class="field"><span>${t('birthday')} <span class="muted">(${t('optional')})</span></span><input class="input" name="birthday" type="date" max="${new Date().toISOString().slice(0, 10)}" style="min-height:52px"><small>${t('join_bday_hint', { biz: esc(b.name) })}</small></label>
        <div id="err" role="alert"></div>
        <button class="btn primary xl" type="submit">${t('join_btn')}</button>
        <p class="small muted" style="text-align:center">${t('join_privacy', { biz: esc(b.name) })} ${t('join_offers_note', { biz: esc(b.name) })} ${t('join_legal', { privacy: legalLink('privacy') })}</p>
      </form>`}
    </div>`;
    $('#lang').onclick = () => { toggleLang(); draw(); };
    const f = $('#jf'); if (!f) return;
    f.firstName.focus();
    f.onsubmit = async (e) => {
      e.preventDefault(); const btn = f.querySelector('[type=submit]'); btn.disabled = true; $('#err').innerHTML = '';
      try {
        const r = await S.joinProgram(slug, { firstName: f.firstName.value, phone: f.phone.value, email: f.email.value, birthday: f.birthday.value, marketingConsent: true, ref });
        wallet.save(r.cardToken, b.id, null);
        location.replace(`rewards.html?c=${r.cardToken}&welcome=1`);
      } catch (err) {
        const field = { 'invalid-phone': 'phone', 'invalid-email': 'email', 'invalid-name': 'firstName' }[err.code];
        if (field) { f[field].setAttribute('aria-invalid', 'true'); f[field].focus(); }
        $('#err').innerHTML = `<div class="note" style="background:var(--danger-tint);color:var(--danger)">${icon('info')}<span>${esc(err.code === 'already-member' ? t('join_exists') : errText(err))}</span></div>`;
        btn.disabled = false;
      }
    };
  };
  draw();
}

// ── Card app ───────────────────────────────────────────
async function cardApp(token) {
  let data = await S.getCard(token);
  if (!data) {
    wallet.remove(token); applyLang(); root.className = 'center-load';
    root.innerHTML = `<div class="empty">${icon('card')}<p>${t('c_card_missing')}</p><a class="btn" href="rewards.html">${t('w_title')}</a></div>`; return;
  }
  const b = data.business;
  const remember = () => wallet.save(token, b.id, snapshot(data.business, data.card, readyCount(data.business.program, data.rewards, data.card.points), stampGoal(data.business.program, data.rewards)));
  remember();
  applyLang(b.lang); brand(b);
  let tab = location.hash.slice(1) || 'card';
  let acts = null, reds = null;
  // Ordering (pilot): the menu, what's in the basket, and this card's orders (live).
  let menu = null; const cart = new Map(); let myOrders = []; let pastOpen = false; let unsubOrders = null; const lastStatus = new Map();
  if (tab === 'order' && !data.ordering) tab = 'card';
  const welcome = qs.get('welcome') === '1';
  if (welcome) history.replaceState(null, '', `rewards.html?c=${token}`);

  async function refresh() {
    const [d, r] = await Promise.all([S.getCard(token), S.listCardRedemptions(token)]);
    if (d) { data = d; remember(); } reds = r; acts = null;
  }
  reds = await S.listCardRedemptions(token);

  const unit = () => unitWord(b.program, b.currency);
  const live = () => data.rewards;
  const ready = () => live().filter((r) => data.card.points >= r.cost);
  const readyN = () => readyCount(b.program, live(), data.card.points);
  const ss = () => (isStampy(b.program) ? stampState(b.program, live(), data.card.points) : null);
  const openCodes = () => (reds || []).filter((r) => r.status === 'pending' && r.expiresAt > Date.now());

  function shell(inner) {
    root.className = 'cust'; root.style.setProperty('--cb', b.colors?.bg || '#0F6E5C');
    root.innerHTML = `<header class="cust-head">${walletLink()}${b.logo ? `<img src="${esc(b.logo)}" alt="">` : ''}<b>${esc(b.name)}</b><button class="btn ghost sm" id="lang">${t('switch_lang')}</button></header>
      <main class="cust-body" id="cb">${inner}</main>
      <nav class="cust-nav"><div style="grid-template-columns:repeat(${data.ordering ? 5 : 4},1fr)">${[['card', 'card', t('c_card')], ...(data.ordering ? [['order', 'bag', t('o_tab')]] : []), ['rewards', 'gift', t('c_rewards')], ['activity', 'clock', t('c_activity')], ['profile', 'user', t('c_profile')]].map(([id, ic, label]) =>
        `<button data-tab="${id}" ${tab === id ? 'aria-current="page"' : ''}>${icon(ic)}<span>${label}</span>${id === 'rewards' && readyN() ? `<span class="badge">${readyN()}</span>` : ''}</button>`).join('')}</div></nav>`;
    $('#lang').onclick = () => { toggleLang(); render(); };
    root.querySelectorAll('[data-tab]').forEach((x) => (x.onclick = () => { tab = x.dataset.tab; location.hash = tab; render(); }));
  }

  function cardTab() {
    const c = data.card; const tier = tierFor(b.tiers, c.lifetimePoints); const nx = nextTier(b.tiers, c.lifetimePoints);
    const stampy = b.program.type === 'stamps' || b.program.type === 'visits';
    const st = ss();
    const wb = walletButtons(token, c, S.mode === 'firebase');
    return `${welcome ? `<div class="note" style="background:var(--ok-tint);color:var(--ok)">${icon('check')}<span><b>${t('join_welcome', { program: esc(programName(b)) })}</b><br><span class="small">${t('w_saved')}</span></span></div>` : ''}
      ${!canOperate(b) ? `<div class="note">${icon('info')}<span>${t('c_paused')}</span></div>` : ''}
      ${c.refWelcome > 0 && canOperate(b) ? `<div class="note" style="background:var(--ok-tint);color:var(--ok)">${icon('heart')}<span><b>${t('rf_gift_waiting', { n: fmtNum(c.refWelcome), unit: esc(unit()) })}</b><br><span class="small">${t('rf_gift_waiting_sub')}</span></span></div>` : ''}
      ${renderCard({ business: b, card: c, rewardsReady: readyN(), goal: stampGoal(b.program, live()) })}
      ${wb.html}
      ${st && st.ready ? `<button class="btn primary lg block" data-tab="rewards">${icon('gift')}${st.ready === 1 ? t('c_rewards_count_one') : t('c_rewards_count', { n: fmtNum(st.ready) })}</button>` : ''}
      ${data.ordering ? `<button class="btn lg block" id="goorder">${icon('bag')}${t('o_order_now')}</button>` : ''}
      <p class="small muted" style="text-align:center">${t('c_show_staff')}</p>
      ${invitePanel()}
      ${openCodes().length ? `<section class="panel"><div class="panel-h"><h3>${t('c_open_codes')}</h3></div><div class="panel-b"><ul class="list">${openCodes().map((r) => `<li><span class="grow"><span class="t">${esc(evName(r))}</span><span class="s">${t('c_code_exp', { t: fmtTime(r.expiresAt) })}</span></span><button class="btn sm" data-show="${esc(r.id)}">${esc(r.id)}</button></li>`).join('')}</ul></div></section>` : ''}
      ${st && live().length ? `<section class="panel"><div class="panel-b stack" style="gap:8px"><b>${t('c_next_reward')}</b><div class="progress-line"><i style="width:${(st.progress / st.goal) * 100}%"></i></div><span class="small muted">${fmtNum(st.progress)}/${fmtNum(st.goal)} · ${t('c_stamps_left', { n: fmtNum(st.left) })}</span></div></section>` : ''}
      ${(b.tiers || []).length > 1 ? `<section class="panel"><div class="panel-b stack" style="gap:8px">
        <div class="spread"><b>${esc(tierName(tier))}</b>${nx ? `<span class="small muted">${esc(tierName(nx))}</span>` : ''}</div>
        ${nx ? `<div class="progress-line"><i style="width:${Math.min(100, ((c.lifetimePoints - (tier?.min || 0)) / (nx.min - (tier?.min || 0))) * 100)}%"></i></div><span class="small muted">${t('c_to_next', { n: fmtNum(nx.min - c.lifetimePoints), unit: esc(unit()), tier: esc(tierName(nx)) })}</span>` : `<span class="small muted">${t('c_top_tier')}</span>`}
        ${tier?.benefits ? `<div class="note">${icon('star')}<span>${esc(tier.benefits)}</span></div>` : ''}
      </div></section>` : ''}
      ${wb.any ? '' : `<section class="panel"><div class="panel-b stack" style="gap:10px">
        <div class="row" style="gap:8px"><button class="btn block" disabled>${icon('card')}Apple Wallet</button><button class="btn block" disabled>${icon('card')}Google Wallet</button></div>
        <p class="tiny muted" style="text-align:center">${t('c_wallet_soon')} · ${t('c_save_card')}</p>
      </div></section>`}`;
  }
  // Bring a friend: the member's own invite link, to share in a WhatsApp group.
  function invitePanel() {
    const r = referralSettings(b.program); const c = data.card;
    if (!r.on || !canOperate(b)) return '';
    return `<section class="panel"><div class="panel-b stack" style="gap:10px">
      <b>${icon('users')} ${t('rf_card_title')}</b>
      <span class="small muted">${t(r.welcome ? 'rf_card_sub' : 'rf_card_sub0', { w: fmtNum(r.welcome), b: fmtNum(r.bonus), unit: esc(unit()) })}${r.cap ? ' ' + t('rf_card_cap', { n: fmtNum(r.cap) }) : ''}</span>
      <button class="btn primary block" id="invite">${icon('send')}${t('rf_share_btn')}</button>
      ${c.refCount ? `<span class="small">${c.refCount === 1 ? t('rf_card_count_one') : t('rf_card_count', { n: fmtNum(c.refCount) })}</span>` : ''}
      ${c.refBanked ? `<span class="small muted">${t('rf_card_banked', { n: fmtNum(c.refBanked * r.bonus), unit: esc(unit()) })}</span>` : ''}
    </div></section>`;
  }
  async function shareInvite(btn) {
    btn.disabled = true;
    try {
      const code = data.card.refCode || (await S.myInviteCode(token));
      data.card.refCode = code;
      const r = referralSettings(b.program);
      const url = `${baseUrl()}rewards.html?b=${encodeURIComponent(b.slug)}&r=${code}`;
      const text = t(r.welcome ? 'rf_share_msg' : 'rf_share_msg0', { biz: b.name, n: fmtNum(r.welcome), unit: unit() }) + '\n' + url;
      if (navigator.share) { try { await navigator.share({ text }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
      modal({ title: t('rf_card_title'), body: `<div class="stack" style="gap:10px"><p class="small muted">${t('rf_share_how')}</p><input class="input ltr" readonly value="${esc(url)}">
        <a class="btn primary block wa" href="${esc(waLink('', text))}" target="_blank" rel="noopener">${icon('whatsapp')}${t('rf_share_wa')}</a>
        <button class="btn block" id="rfcopy">${icon('copy')}${t('rf_copy')}</button></div>`,
        onMount: (m) => { m.querySelector('#rfcopy').onclick = () => copyText(text); } });
    } catch (e) { showError(e); }
    finally { btn.disabled = false; }
  }
  function rewardsTab() {
    const c = data.card; const avail = ready(); const locked = live().filter((r) => c.points < r.cost); const st = ss();
    const times = (r) => (st ? Math.floor(c.points / r.cost) : 1);
    const row = (r, ok) => `<div class="reward-row ${ok ? '' : 'locked'}"><span class="ri" ${r.image ? `style="background:url('${esc(r.image)}') center/cover"` : ''}>${r.image ? '' : icon('gift')}</span>
      <div class="grow" style="flex:1;min-width:0"><b>${esc(rewardName(r))}${ok && times(r) > 1 ? ` <span class="chip brand" style="padding:0 8px">×${fmtNum(times(r))}</span>` : ''}</b><div class="small muted">${fmtNum(r.cost)} ${esc(unit())}${!ok ? ' · ' + t('c_need_more', { n: fmtNum(r.cost - c.points), unit: esc(unit()) }) : ''}</div>${r.description ? `<div class="small muted">${esc(r.description)}</div>` : ''}</div>
      ${ok && canOperate(b) ? `<button class="btn primary sm" data-redeem="${r.id}">${t('c_redeem')}</button>` : ''}</div>`;
    return `<h2>${t('c_rewards')}</h2>
      ${st ? `<div class="spread"><span class="muted">${t('c_next_reward')}</span><b class="num" style="font-size:1.3rem">${fmtNum(st.progress)}/${fmtNum(st.goal)} <span class="small muted" style="font-weight:400">${esc(unit())}</span></b></div>`
        : `<div class="spread"><span class="muted">${t('c_points')}</span><b class="num" style="font-size:1.3rem">${fmtNum(c.points)} <span class="small muted" style="font-weight:400">${esc(unit())}</span></b></div>`}
      ${avail.length ? `<h3>${t('c_available')}</h3>${avail.map((r) => row(r, true)).join('')}` : ''}
      ${locked.length ? `<h3 style="margin-top:6px">${t('c_locked')}</h3>${locked.map((r) => row(r, false)).join('')}` : ''}
      ${!live().length ? `<p class="muted">${t('rw_empty')}</p>` : ''}`;
  }
  async function activityTab() {
    if (!acts) acts = await S.listCardActivity(token);
    return `<h2>${t('c_activity')}</h2>${acts.length ? `<section class="panel"><div class="panel-b"><ul class="list">${acts.map((a) => `<li><span class="av sq" style="background:color-mix(in srgb,var(--cb) 12%,transparent);color:var(--cb)">${icon(EV_ICON[a.type] || 'star')}</span>
      <span class="grow"><span class="t">${esc(eventTitle(a))}</span><span class="s">${fmtDate(a.at, { day: 'numeric', month: 'short', year: 'numeric' })}</span></span>${a.points ? `<span class="pts ${a.points > 0 ? 'pos' : 'neg'}">${signed(a.points)}</span>` : ''}</li>`).join('')}</ul></div></section>` : `<p class="muted">${t('c_no_activity')}</p>`}`;
  }
  function profileTab() {
    const c = data.card;
    return `<h2>${t('c_profile')}</h2>
      <section class="panel"><div class="panel-b"><ul class="list">
        <li><span class="grow small muted">${t('c_member')}</span><b>${esc(c.firstName)}</b></li>
        <li><span class="grow small muted">${t('member_no')}</span><b class="ltr">${esc(c.memberNumber)}</b></li>
        <li><span class="grow small muted">${t('joined')}</span><span>${fmtDate(c.joinedAt)}</span></li>
        <li><span class="grow small muted">${t('visits')}</span><span class="num">${fmtNum(c.visits)}</span></li>
      </ul></div></section>
      <form class="form panel" id="pf" style="padding:16px">
        <label class="field"><span>${t('last_name')}</span><input class="input" name="lastName" maxlength="40"></label>
        <label class="field"><span>${t('email')}</span><input class="input" name="email" type="email" dir="ltr"></label>
        <label class="field"><span>${t('birthday')}</span><input class="input" name="birthday" type="date"></label>
        <label class="field"><span>${t('preferred_channel')}</span><select class="input" name="preferredChannel">${CHANNELS.filter((ch) => ch !== 'push').map((ch) => `<option value="${ch}">${t('ch_' + ch)}</option>`).join('')}</select></label>
        <label class="check"><input type="checkbox" name="marketingConsent"><span>${t('join_consent')}</span></label>
        <button class="btn primary" type="submit">${t('save')}</button>
        <p class="tiny muted">${t('join_privacy', { biz: esc(b.name) })}</p>
      </form>
      <section class="panel"><div class="panel-b stack" style="gap:10px">
        ${c.deletionRequestedAt ? `<div class="note">${icon('info')}<span>${t('del_requested', { d: fmtDate(c.deletionRequestedAt), biz: esc(b.name) })}</span></div>`
          : `<button class="btn danger block" id="delme">${icon('trash')}${t('del_btn')}</button>`}
        ${legalLinks()}
      </div></section>`;
  }

  // ── Order tab ──
  const itemName = (m) => (lang === 'ar' && m.nameAr) || m.name || m.nameAr || '';
  const money = (n) => fmtMoney(n, b.currency);
  const STEPS = ['new', 'accepted', 'ready'];
  function orderCard(o) {
    const step = STEPS.indexOf(o.status); const dlv = isDelivery(o);
    const done = o.status === 'collected', off = o.status === 'declined' || o.status === 'cancelled';
    const stLabel = (x) => t(dlv && x === 'ready' ? 'o_st_out' : dlv && x === 'collected' ? 'o_st_delivered' : 'o_st_' + x);
    return `<section class="panel order-card ${o.status}"><div class="panel-b stack" style="gap:10px">
      <div class="spread"><b>${t('o_order')} <span class="ltr">#${esc(o.code)}</span></b><span class="chip ${o.status === 'ready' ? 'ok' : off ? 'bad' : done ? '' : 'brand'}">${stLabel(o.status)}</span></div>
      <div class="small">${dlv ? `🛵 ${t('o_type_delivery')}${o.address?.area ? ' · ' + esc(o.address.area) : ''}` : `🛍️ ${t('o_type_pickup')}`} · ${o.when ? t('o_ready_at', { t: esc(whenLabel(o.when)) }) : t('o_asap')}</div>
      ${!off && !done ? `<ol class="o-steps">${STEPS.map((s, i) => `<li class="${i <= step ? 'on' : ''}"><i></i><span>${t(dlv && s === 'ready' ? 'o_step_out' : 'o_step_' + s)}</span></li>`).join('')}</ol>` : ''}
      ${o.status === 'ready' ? `<div class="note" style="background:var(--ok-tint);color:var(--ok)">${icon('check')}<span>${t(dlv ? 'o_out_msg' : 'o_ready_msg', { biz: esc(b.name) })}</span></div>` : ''}
      ${o.status === 'declined' ? `<div class="note">${icon('info')}<span>${t('o_declined_msg')}${o.reason ? ': ' + esc(o.reason) : ''}</span></div>` : ''}
      <div class="small muted">${o.items.map((l) => `${fmtNum(l.qty)}× ${esc(itemName(l))}`).join(' · ')}</div>
      <div class="spread"><span class="small muted">${ago(o.createdAt)}${o.deliveryFee ? ` · ${t('o_d_fee')} ${money(o.deliveryFee)}` : ''}</span><b>${money(o.total)}</b></div>
      ${ORDER_OPEN.includes(o.status) && pushSupported() && !pushOn(token) ? `<button class="btn sm" data-push style="justify-self:start">🔔 ${t('o_push_btn')}</button>` : ''}
      ${ORDER_OPEN.includes(o.status) && pushOn(token) ? `<span class="tiny muted">🔔 ${t('o_push_on')}</span>` : ''}
      ${o.status === 'new' ? `<button class="btn sm ghost" data-ocancel="${esc(o.id)}" style="justify-self:start">${t('o_cancel')}</button>` : ''}
    </div></section>`;
  }
  async function orderTab() {
    if (!menu) menu = await S.listMenu(b.id);
    // Only orders still in progress sit above the menu; finished ones fold away at the bottom.
    const open = myOrders.filter((o) => ORDER_OPEN.includes(o.status));
    const past = myOrders.filter((o) => !ORDER_OPEN.includes(o.status)).sort((a, c) => (c.updatedAt || c.createdAt || 0) - (a.updatedAt || a.createdAt || 0)).slice(0, 10);
    const paused = b.orderSettings?.paused;
    const cats = [...new Set(menu.map((m) => m.category || ''))];
    const priced = priceOrder([...cart].map(([id, qty]) => ({ id, qty })), menu);
    const row = (m) => { const q = cart.get(m.id) || 0; const off = m.available === false;
      return `<div class="menu-row ${off ? 'off' : ''}">${m.image ? `<button type="button" class="menu-pic" data-pic="${esc(m.id)}" aria-label="${esc(itemName(m))}"><img src="${esc(m.image)}" alt="" loading="lazy"></button>` : ''}<div class="grow" style="flex:1;min-width:0"><b>${esc(itemName(m))}</b>${m.description ? `<div class="small muted">${esc(m.description)}</div>` : ''}<div class="small"><b>${money(m.price)}</b>${off ? ` · <span class="muted">${t('o_sold_out')}</span>` : ''}</div></div>
        ${off || paused ? '' : q ? `<div class="qty"><button data-dec="${esc(m.id)}" aria-label="−">−</button><b>${fmtNum(q)}</b><button data-inc="${esc(m.id)}" aria-label="+">+</button></div>` : `<button class="btn sm" data-inc="${esc(m.id)}">${icon('plus')}${t('o_add')}</button>`}</div>`; };
    const pastRow = (o) => `<li><span class="grow"><span class="t">${t('o_order')} <span class="ltr">#${esc(o.code)}</span> · ${money(o.total)}</span><span class="s">${o.items.map((l) => `${fmtNum(l.qty)}× ${esc(itemName(l))}`).join(' · ')} · ${ago(o.updatedAt || o.createdAt)}</span></span><span class="chip ${o.status === 'collected' ? 'ok' : 'bad'}">${t(isDelivery(o) && o.status === 'collected' ? 'o_st_delivered' : 'o_st_' + o.status)}</span></li>`;
    return `${open.length ? `<h2>${t('o_active')}</h2>${open.map(orderCard).join('')}` : ''}
      <h2>${t('o_menu')}</h2>
      ${paused ? `<div class="note">${icon('clock')}<span>${t('o_paused')}</span></div>` : `<p class="small muted" style="margin-top:-6px">${t('o_how')}</p>`}
      ${menu.length ? cats.map((c) => `${c ? `<h3 class="menu-cat">${esc(c)}</h3>` : ''}${menu.filter((m) => (m.category || '') === c).map(row).join('')}`).join('') : `<p class="muted">${t('o_no_menu')}</p>`}
      ${past.length ? `<details class="panel past-orders" id="pastOrders" ${pastOpen ? 'open' : ''}><summary class="panel-b"><b>${t('o_past')}</b> <span class="muted small">(${fmtNum(past.length)})</span></summary><ul class="list">${past.map(pastRow).join('')}</ul></details>` : ''}
      ${priced.count && !paused ? `<div class="basket-bar"><button class="btn primary lg block" id="basket">${icon('bag')}${t('o_view_basket', { n: fmtNum(priced.count) })} · ${money(priced.total)}</button></div>` : ''}`;
  }
  // Full-screen photo; tap anywhere (or Esc) to close.
  function photoView(m) {
    const v = document.createElement('div'); v.className = 'photo-view'; v.setAttribute('role', 'dialog');
    v.innerHTML = `<img src="${esc(m.image)}" alt=""><div class="pv-cap"><b>${esc(itemName(m))}</b><span>${money(m.price)}</span>${m.description ? `<small>${esc(m.description)}</small>` : ''}</div><button class="pv-x" aria-label="${t('close')}">✕</button>`;
    const close = () => { v.remove(); document.removeEventListener('keydown', key); }; const key = (e) => { if (e.key === 'Escape') close(); };
    v.onclick = close; document.addEventListener('keydown', key); document.body.appendChild(v);
  }
  // Ready-time labels.
  const loc = () => (lang === 'ar' ? 'ar-SY-u-nu-latn' : 'en-GB');
  const clock = (ts) => new Intl.DateTimeFormat(loc(), { hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
  const dayLabel = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); const today = new Date(); today.setHours(0, 0, 0, 0);
    const diff = Math.round((d - today) / DAY); return diff === 0 ? t('o_today') : diff === 1 ? t('o_tomorrow') : new Intl.DateTimeFormat(loc(), { weekday: 'long', day: 'numeric', month: 'short' }).format(d); };
  const whenLabel = (ts) => `${dayLabel(ts)} ${clock(ts)}`;
  const leadText = (n) => (n < 60 ? t('m_lead_n', { n: fmtNum(n) }) : n === 60 ? t('m_lead_1h') : t('m_lead_h', { n: fmtNum(n / 60) }));
  const ADDR_KEY = `nq_addr_${b.id}`;
  const savedAddr = () => { try { return JSON.parse(localStorage.getItem(ADDR_KEY) || 'null') || {}; } catch { return {}; } };

  function basketDialog() {
    const priced = priceOrder([...cart].map(([id, qty]) => ({ id, qty })), menu);
    const areas = deliveryAreas(b); const canDeliver = !!data.delivery; const deliveryPausedNow = !!b.features?.delivery && !!b.orderSettings?.deliveryPaused && !canDeliver;   // only a real pause; no areas yet = delivery simply isn't offered
    const lead = leadOf(b); const asap = asapOk(b); const slots = orderSlots(b);
    const minD = Number(b.orderSettings?.deliveryMin) || 0;
    const sa = savedAddr();
    const st = { type: 'pickup', mode: asap ? 'asap' : 'later', areaId: sa.areaId && areas.some((a) => a.id === sa.areaId) ? sa.areaId : '', lat: sa.lat, lng: sa.lng };
    const fee = () => (st.type === 'delivery' ? Number(areas.find((a) => a.id === st.areaId)?.fee) || 0 : 0);
    const seg = (name, opts, cur) => `<div class="seg" role="group" data-seg="${name}">${opts.map(([v, label]) => `<button type="button" data-v="${v}" aria-pressed="${cur === v}">${label}</button>`).join('')}</div>`;
    const summary = () => `<ul class="list">${priced.lines.map((l) => `<li><span class="grow"><span class="t">${fmtNum(l.qty)}× ${esc(itemName(l))}</span></span><span class="num">${money(l.price * l.qty)}</span></li>`).join('')}
        ${st.type === 'delivery' ? `<li><span class="grow">${t('o_subtotal')}</span><span class="num">${money(priced.total)}</span></li><li><span class="grow">${t('o_d_fee')}${st.areaId ? '' : ` <span class="muted small">(${t('o_d_pick_area')})</span>`}</span><span class="num">${money(fee())}</span></li>` : ''}
        <li><span class="grow"><b>${t('o_total')}</b></span><b>${money(priced.total + fee())}</b></li></ul>
        ${st.type === 'delivery' && minD && priced.total < minD ? `<div class="note" style="margin-top:8px">${icon('info')}<span>${t('o_d_min', { v: money(minD) })}</span></div>` : ''}`;
    const daySel = () => `<select class="input" name="day">${slots.map((g, i) => `<option value="${i}">${esc(dayLabel(g.day))}</option>`).join('')}</select>`;
    // Later days start at the first time from 9 AM on, not at midnight.
    const timeSel = (i) => { const ts0 = slots[i]?.times || []; const pick = i === 0 ? ts0[0] : ts0.find((x) => new Date(x).getHours() >= 9) ?? ts0[0];
      return `<select class="input" name="time">${ts0.map((ts) => `<option value="${ts}" ${ts === pick ? 'selected' : ''}>${esc(clock(ts))}</option>`).join('')}</select>`; };
    modal({ title: t('o_basket'), body: `<div id="osum">${summary()}</div>
      <form class="form" id="of" style="margin-top:12px">
        ${canDeliver ? seg('type', [['pickup', `🛍️ ${t('o_type_pickup')}`], ['delivery', `🛵 ${t('o_type_delivery')}`]], st.type) : ''}
        ${deliveryPausedNow ? `<p class="tiny muted">${t('o_d_paused')}</p>` : ''}
        <div class="field"><span>${t('o_when')}</span>
          ${asap ? seg('mode', [['asap', lead ? t('o_asap_about', { t: leadText(lead) }) : t('o_asap')], ['later', t('o_schedule')]], st.mode) : `<p class="small muted" style="margin:0 0 6px">${slots.length ? t('o_closed_now') : t('o_no_slots')}</p>`}
          <div class="row" id="olater" style="gap:8px;margin-top:8px;${st.mode === 'later' ? '' : 'display:none'}">${slots.length ? `<label class="grow"><span class="sr">${t('o_day')}</span>${daySel()}</label><label class="grow"><span class="sr">${t('o_time')}</span><span id="otimes">${timeSel(0)}</span></label>` : ''}</div>
        </div>
        <div id="odel" class="stack" style="gap:10px;display:none">
          <label class="field"><span>${t('o_d_area')}</span><select class="input" name="area" required><option value="">${t('o_d_pick_area')}</option>${areas.map((a) => `<option value="${esc(a.id)}" ${a.id === st.areaId ? 'selected' : ''}>${esc(a.name)} · ${money(a.fee)}</option>`).join('')}</select></label>
          <label class="field"><span>${t('o_d_details')}</span><input class="input" name="details" maxlength="200" placeholder="${t('o_d_details_ph')}" value="${esc(sa.details || '')}" autocomplete="street-address"></label>
          <label class="field"><span>${t('o_d_landmark')} <span class="muted">(${t('optional')})</span></span><input class="input" name="landmark" maxlength="120" placeholder="${t('o_d_landmark_ph')}" value="${esc(sa.landmark || '')}"></label>
          <label class="field"><span>${t('o_d_phone')}</span><input class="input" name="phone" type="tel" inputmode="tel" dir="ltr" maxlength="30" placeholder="09XX XXX XXX" value="${esc(sa.phone || '')}" autocomplete="tel"></label>
          <div class="row" style="gap:8px;align-items:center"><button type="button" class="btn sm" id="oloc">📍 ${t('o_d_loc')}</button><span class="small muted" id="olocs">${st.lat != null ? '✓ ' + t('o_d_loc_ok') : ''}</span></div>
          <label class="check"><input type="checkbox" name="remember" ${sa.areaId || !sa.details ? 'checked' : ''}><span>${t('o_d_remember')}</span></label>
        </div>
        <label class="field"><span>${t('o_note')} <span class="muted">(${t('optional')})</span></span><input class="input" name="note" maxlength="200" placeholder="${t('o_note_ph')}"></label>
        ${pushSupported() && !pushOn(token) ? `<label class="check"><input type="checkbox" name="push" checked><span>🔔 ${t('o_push_opt')}</span></label>` : ''}
        ${!pushSupported() && isIOS && !standalone ? `<p class="tiny muted">${t('o_push_ios')}</p>` : ''}
        <div class="note" id="opay">${icon('info')}<span>${t('o_pay_pickup')}</span></div></form>`,
    onMount: (m) => {
      const f = $('#of', m);
      const refresh = () => {
        $('#osum', m).innerHTML = summary();
        $('#odel', m).style.display = st.type === 'delivery' ? '' : 'none';
        $('#olater', m).style.display = st.mode === 'later' ? '' : 'none';
        $('#opay span', m).textContent = t(st.type === 'delivery' ? 'o_pay_delivery' : 'o_pay_pickup');
        m.querySelectorAll('[data-seg]').forEach((g) => g.querySelectorAll('[data-v]').forEach((x) => x.setAttribute('aria-pressed', String(st[g.dataset.seg] === x.dataset.v))));
      };
      m.querySelectorAll('[data-seg] [data-v]').forEach((x) => (x.onclick = () => { st[x.closest('[data-seg]').dataset.seg] = x.dataset.v; refresh(); }));
      if (f.day) f.day.onchange = () => { $('#otimes', m).innerHTML = timeSel(Number(f.day.value)); };
      f.area.onchange = () => { st.areaId = f.area.value; refresh(); };
      $('#oloc', m).onclick = () => {
        const out = $('#olocs', m); out.textContent = '…';
        if (!navigator.geolocation) { out.textContent = t('o_d_loc_fail'); return; }
        navigator.geolocation.getCurrentPosition((p) => { st.lat = p.coords.latitude; st.lng = p.coords.longitude; out.textContent = '✓ ' + t('o_d_loc_ok'); },
          () => { out.textContent = t('o_d_loc_fail'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
      };
      refresh();
    },
    actions: [{ label: t('cancel'), value: null }, { label: t('o_send'), kind: 'primary', onClick: async (m) => {
      const f = $('#of', m);
      const when = st.mode === 'later' || !asap ? Number(f.time?.value) || null : null;
      if ((st.mode === 'later' || !asap) && !when) throw Object.assign(new Error('bad-time'), { code: 'bad-time' });
      const address = st.type === 'delivery' ? { areaId: st.areaId, details: f.details.value.trim(), landmark: f.landmark.value.trim(), phone: f.phone.value.trim(), lat: st.lat, lng: st.lng } : null;
      const pushing = f.push?.checked ? askPush(token) : null;   // ask now, while it's still the tap
      const r = await S.placeOrder(token, { items: priced.lines.map((l) => ({ id: l.id, qty: l.qty })), note: f.note.value, type: st.type, when, address,
        pickup: (when ? whenLabel(when) : t('o_asap')).slice(0, 40) });
      if (address) { try { if (f.remember.checked) localStorage.setItem(ADDR_KEY, JSON.stringify(address)); else localStorage.removeItem(ADDR_KEY); } catch { /* private mode */ } }
      cart.clear(); toast(t('o_sent', { code: r.code })); scrollTo(0, 0);
      if (pushing) pushing.then((ok) => { if (ok) toast(t('o_push_on')); });
      return true;
    } }] }).then(() => render());
  }
  function watchOrders() {
    if (unsubOrders || !data.ordering) return;
    unsubOrders = S.watchMyOrders(token, (rows) => {
      for (const o of rows) {   // tell the customer when their order is ready
        const prev = lastStatus.get(o.id);
        if (prev && prev !== o.status && o.status === 'ready') { toast(t('o_ready_toast', { code: o.code })); try { navigator.vibrate?.([200, 100, 200]); } catch {} }
        lastStatus.set(o.id, o.status);
      }
      myOrders = rows;
      if (tab === 'order' && !document.querySelector('.modal-back')) render();
    });
  }

  async function render() {
    if (data.ordering) watchOrders();
    const inner = tab === 'rewards' ? rewardsTab() : tab === 'activity' ? await activityTab() : tab === 'profile' ? profileTab() : tab === 'order' && data.ordering ? await orderTab() : cardTab();
    shell(inner);
    const po = root.querySelector('#pastOrders'); if (po) po.ontoggle = () => { pastOpen = po.open; };
    root.querySelectorAll('[data-pic]').forEach((x) => x.onclick = () => { const m = menu?.find((i) => i.id === x.dataset.pic); if (m) photoView(m); });
    root.querySelectorAll('[data-inc]').forEach((x) => (x.onclick = () => { cart.set(x.dataset.inc, Math.min(20, (cart.get(x.dataset.inc) || 0) + 1)); render(); }));
    root.querySelectorAll('[data-dec]').forEach((x) => (x.onclick = () => { const q = (cart.get(x.dataset.dec) || 0) - 1; if (q > 0) cart.set(x.dataset.dec, q); else cart.delete(x.dataset.dec); render(); }));
    $('#basket')?.addEventListener('click', basketDialog);
    root.querySelectorAll('[data-push]').forEach((x) => (x.onclick = () => askPush(token).then((ok) => { toast(ok ? t('o_push_on') : t('o_push_denied'), ok ? '' : 'bad'); render(); })));
    root.querySelectorAll('[data-ocancel]').forEach((x) => (x.onclick = async () => {
      if (!(await modal({ title: t('o_cancel'), body: `<p>${t('o_cancel_q')}</p>`, actions: [{ label: t('cancel'), value: false }, { label: t('o_cancel'), kind: 'danger', value: true }] }))) return;
      try { await S.cancelMyOrder(token, x.dataset.ocancel); } catch (e) { showError(e); }
    }));
    $('#goorder')?.addEventListener('click', () => { tab = 'order'; location.hash = 'order'; render(); });
    $('#invite')?.addEventListener('click', (e) => shareInvite(e.currentTarget));
    root.querySelectorAll('[data-redeem]').forEach((x) => (x.onclick = () => redeem(x.dataset.redeem)));
    root.querySelectorAll('[data-show]').forEach((x) => (x.onclick = () => { const r = reds.find((y) => y.id === x.dataset.show); showCode({ code: r.id, rewardName: r.rewardName, expiresAt: r.expiresAt }); }));
    const pf = $('#pf');
    if (pf) {
      const pr = data.card.profile || {};
      pf.lastName.value = pr.lastName || ''; pf.email.value = pr.email || ''; pf.birthday.value = pr.birthday || '';
      pf.preferredChannel.value = pr.preferredChannel || 'whatsapp'; pf.marketingConsent.checked = !!pr.marketingConsent;
    }
    $('#delme')?.addEventListener('click', async () => {
      const ok = await modal({ title: t('del_title'), body: `<p>${esc(t('del_body', { biz: b.name }))}</p>`,
        actions: [{ label: t('cancel'), value: false }, { label: t('del_confirm'), kind: 'danger', value: true }] });
      if (!ok) return;
      try { await S.requestDeletion(token); await refresh(); data.card.deletionRequestedAt = Date.now(); render(); } catch (err) { showError(err); }
    });
    if (pf) pf.onsubmit = async (e) => {
      e.preventDefault();
      try { await S.updateMyProfile(token, { lastName: pf.lastName.value, email: pf.email.value, birthday: pf.birthday.value, preferredChannel: pf.preferredChannel.value, marketingConsent: pf.marketingConsent.checked }); await refresh(); toast(t('c_profile_saved')); }
      catch (err) { showError(err); }
    };
  }
  async function redeem(rewardId) {
    try { const r = await S.requestRedemption(token, rewardId); reds = await S.listCardRedemptions(token); showCode(r); }
    catch (e) { showError(e); }
  }
  function showCode(r) {
    modal({ title: evName(r), body: `<div class="stack" style="justify-items:center;text-align:center;gap:14px">
      <p class="muted">${t('c_code_title')}</p>
      <div style="width:200px;background:#fff;padding:10px;border-radius:14px;border:1px solid var(--line)">${qrSvg(r.code)}</div>
      <div class="code-big">${esc(r.code)}</div>
      <p class="small muted">${t('c_code_exp', { t: fmtTime(r.expiresAt) })}</p></div>`,
    actions: [{ label: t('done'), kind: 'primary', value: true }] }).then(() => render());
  }

  await render();
  // Pick up points the cashier just added (works for both backends; Firestore could use onSnapshot).
  const poll = async () => {
    if (document.hidden) return;
    const before = `${data.card.points}|${(reds || []).map((r) => r.status).join()}`;
    await refresh();
    if (`${data.card.points}|${(reds || []).map((r) => r.status).join()}` !== before && !document.querySelector('.modal-back')) render();
  };
  setInterval(poll, 8000);
  document.addEventListener('visibilitychange', poll);
}

// ── My cards ───────────────────────────────────────────
async function walletPage() {
  applyLang();
  document.title = t('w_title');
  let editing = false, offline = false;
  let list = wallet.all();

  const tile = (e) => {
    const sn = e.snap; if (!sn) return `<div class="wtile skel" aria-hidden="true"></div>`;
    const b = sn.biz; const c = sn.card; const stampy = b.program?.type === 'stamps' || b.program?.type === 'visits';
    const style = b.design?.style === 'minimal' ? 'solid' : b.design?.style || 'gradient';
    const g = sn.goal || b.program?.goal;
    const bal = stampy && g ? `${fmtNum(c.points % g)}<span class="of">/${fmtNum(g)}</span>` : fmtNum(c.points);
    const tier = (b.tiers || []).length > 1 ? tierFor(b.tiers, c.lifetimePoints) : null;
    return `<${editing ? 'div' : 'a'} class="wtile st-${esc(style)}" ${editing ? '' : `href="rewards.html?c=${esc(e.token)}"`} data-token="${esc(e.token)}"
      style="--cb:${esc(b.colors?.bg || '#0F6E5C')};--cs:${esc(b.colors?.secondary || '#E8A33D')};--ct:${esc(b.colors?.text || '#fff')}">
      <span class="wlogo">${b.logo ? `<img src="${esc(b.logo)}" alt="">` : icon(b.design?.icon || 'star')}</span>
      <span class="wnames"><b>${esc(programName(b))}</b><small>${esc(b.name)}${tier ? ` · ${esc(tierName(tier))}` : ''}</small></span>
      <span class="wbal"><b class="num">${bal}</b><small>${esc(unitWord(b.program, b.currency))}</small></span>
      ${sn.ready ? `<span class="wready">${icon('gift')}${t('w_rewards_ready', { n: fmtNum(sn.ready) })}</span>` : ''}
      ${editing ? `<button class="wremove" data-remove="${esc(e.token)}" aria-label="${t('w_remove')}">${icon('x')}</button>` : ''}
    </${editing ? 'div' : 'a'}>`;
  };

  function draw() {
    const ready = list.reduce((n, e) => n + (e.snap?.ready || 0), 0);
    root.className = 'cust'; root.style.removeProperty('--cb'); root.style.paddingBottom = '24px';
    root.innerHTML = `<header class="cust-head"><span class="wdot" aria-hidden="true"></span><b>${t('w_title')}</b>
        ${list.length ? `<button class="btn ghost sm" id="edit">${editing ? t('done') : t('edit')}</button>` : ''}
        <button class="btn ghost sm" id="lang">${t('switch_lang')}</button></header>
      <main class="cust-body">
        ${list.length ? `<p class="small muted">${list.length === 1 ? t('w_count_one') : t('w_count', { n: fmtNum(list.length) })}${ready ? ` · ${ready === 1 ? t('c_rewards_count_one') : t('c_rewards_count', { n: fmtNum(ready) })}` : ''}</p>
          <div class="wallet">${list.map(tile).join('')}</div>
          ${offline ? `<p class="tiny muted">${t('w_offline')}</p>` : ''}`
        : `<div class="empty" style="padding-top:48px">${icon('card')}<b style="color:var(--ink)">${t('w_empty_t')}</b><p>${t('w_empty_d')}</p></div>`}
        ${standalone ? '' : `<div class="note">${icon('info')}<span>${isIOS ? t('w_install_ios') : t('w_install')}</span></div>
        <button class="btn block" data-install ${installPrompt ? '' : 'hidden'}>${icon('dl')}${t('w_install_btn')}</button>`}
        ${list.length ? `<p class="small muted">${t('w_lost')}</p>` : ''}
        <p class="tiny muted" style="text-align:center;margin-top:8px">${esc(appName())}</p>
        ${legalLinks()}
      </main>`;
    $('#lang').onclick = () => { toggleLang(); draw(); };
    $('#edit')?.addEventListener('click', () => { editing = !editing; draw(); });
    const ib = root.querySelector('[data-install]'); if (ib) ib.onclick = async () => { if (installPrompt) { installPrompt.prompt(); installPrompt = null; draw(); } };
    root.querySelectorAll('[data-remove]').forEach((x) => (x.onclick = async (ev) => {
      ev.preventDefault();
      const e = list.find((y) => y.token === x.dataset.remove);
      const ok = await modal({ title: t('w_remove'), body: `<p>${esc(t('w_remove_d', { biz: e.snap?.biz?.name || '' }))}</p>`,
        actions: [{ label: t('cancel'), value: false }, { label: t('w_remove'), kind: 'danger', value: true }] });
      if (ok) { wallet.remove(e.token); list = wallet.all(); if (!list.length) editing = false; draw(); }
    }));
  }
  draw();

  // Refresh balances from the server; keep the saved snapshot if a request fails (offline).
  async function refresh() {
    const results = await Promise.allSettled(list.map((e) => S.getCard(e.token)));
    results.forEach((r, i) => {
      const e = list[i];
      if (r.status === 'rejected') { offline = true; return; }
      if (!r.value) { wallet.remove(e.token); return; }      // card no longer exists
      const d = r.value;
      wallet.save(e.token, d.business.id, snapshot(d.business, d.card, readyCount(d.business.program, d.rewards, d.card.points), stampGoal(d.business.program, d.rewards)), { opened: false });
    });
    list = wallet.all();
    if (!editing) draw();
  }
  await refresh();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
}

try {
  if (qs.get('c')) await cardApp(qs.get('c'));
  else if (qs.get('b')) await join(qs.get('b').toLowerCase());
  else if (qs.get('add')) {   // e.g. a shared link with several cards; also used by the demo
    for (const tok of qs.get('add').split(',').filter((x) => /^[A-Za-z0-9]{20,}$/.test(x))) wallet.save(tok, 'pending:' + tok, null, { opened: false });
    history.replaceState(null, '', 'rewards.html'); await walletPage();
  }
  else await walletPage();
} catch (e) { showError(e); }
