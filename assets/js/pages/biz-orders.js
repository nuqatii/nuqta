// Online ordering (pilot): the live Orders board and the Menu editor.
import { t, fmtNum, fmtMoney, ago, lang } from '../core/i18n.js';
import { DAY, LEAD_CHOICES, isDelivery, cleanHours } from '../core/loyalty.js';
import { esc, icon, $, modal, showError, toast, confirmBox, readImage } from '../ui/ui.js';
import { empty } from './biz-common.js';

export default async function orders(ctx, el, { page }) {
  return page === 'menu' ? menuPage(ctx, el) : board(ctx, el);
}

const itemName = (m) => (lang === 'ar' && m.nameAr) || m.name || m.nameAr || '';

let menuCache = null;
// ── Live board: New → Preparing → Ready → Collected ─────────
async function board(ctx, el) {
  const b = ctx.biz; const list = await ctx.orders();
  // Item photos for the board (the menu is fetched again at most once a minute).
  if (!menuCache || menuCache.bid !== ctx.bid || Date.now() - menuCache.at > 60000) { try { menuCache = { bid: ctx.bid, at: Date.now(), img: new Map((await ctx.S.listMenu(ctx.bid)).filter((m) => m.image).map((m) => [m.id, m.image])) }; } catch { menuCache = { bid: ctx.bid, at: Date.now(), img: new Map() }; } }
  const pic = (l) => { const src = menuCache.img.get(l.id); return src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ''; };
  const money = (n) => fmtMoney(n, b.currency);
  const due = (o) => o.when || o.createdAt;
  // Orders scheduled more than an hour ahead wait in "Scheduled for later" instead of the columns.
  const later = (o) => o.when && o.when - Date.now() > 3600e3 && ['new', 'accepted'].includes(o.status);
  const col = (status) => list.filter((o) => o.status === status && !later(o)).sort((a, c) => due(a) - due(c));
  const upcoming = list.filter(later).sort((a, c) => a.when - c.when);
  const loc = lang === 'ar' ? 'ar-SY-u-nu-latn' : 'en-GB';
  const whenText = (ts) => { const d = new Date(ts); const today = new Date(); today.setHours(0, 0, 0, 0); const diff = Math.floor((d - today) / DAY);
    const time = new Intl.DateTimeFormat(loc, { hour: 'numeric', minute: '2-digit' }).format(d);
    return diff === 0 ? `${t('o_today')} ${time}` : diff === 1 ? `${t('o_tomorrow')} ${time}` : new Intl.DateTimeFormat(loc, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(d); };
  const stLabel = (o) => t(isDelivery(o) && o.status === 'ready' ? 'o_st_out' : isDelivery(o) && o.status === 'collected' ? 'o_st_delivered' : 'o_st_' + o.status);
  const mapUrl = (a) => (a?.lat != null ? `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}` : '');
  const done = list.filter((o) => ['collected', 'declined', 'cancelled'].includes(o.status)).sort((a, c) => c.updatedAt - a.updatedAt).slice(0, 20);
  const nextFor = (o) => ({ new: ['accepted', 'o_accept'], accepted: ['ready', isDelivery(o) ? 'o_mark_out' : 'o_mark_ready'], ready: ['collected', isDelivery(o) ? 'o_mark_delivered' : 'o_mark_collected'] })[o.status];
  const card = (o) => `<article class="o-card ${o.status}">
    <div class="spread"><b class="ltr" style="font-size:1.15rem">#${esc(o.code)}</b><span class="small muted">${ago(o.createdAt)}</span></div>
    <div><b>${esc(o.firstName)}</b> <span class="small muted ltr">${esc(o.memberNumber || '')}</span></div>
    <div class="row wrap" style="gap:6px"><span class="chip ${isDelivery(o) ? 'brand' : ''}">${isDelivery(o) ? '🛵 ' + t('o_badge_delivery') : '🛍️ ' + t('o_badge_pickup')}</span><span class="chip ${o.when ? 'warn' : ''}">${icon('clock')} ${o.when ? esc(whenText(o.when)) : t('o_asap')}</span></div>
    ${isDelivery(o) && o.address ? `<div class="o-addr small"><b>${esc(o.address.area)}</b> · ${esc(o.address.details)}${o.address.landmark ? `<br><span class="muted">${esc(o.address.landmark)}</span>` : ''}
      <div class="row" style="gap:6px;margin-top:6px"><a class="btn sm" href="tel:${esc(o.address.phone)}">📞 ${t('o_call')} <span class="ltr">${esc(o.address.phone)}</span></a>${mapUrl(o.address) ? `<a class="btn sm" href="${mapUrl(o.address)}" target="_blank" rel="noopener">📍 ${t('o_map')}</a>` : ''}</div></div>` : ''}
    <ul class="o-items">${o.items.map((l) => `<li>${pic(l)}<span><b>${fmtNum(l.qty)}×</b> ${esc(itemName(l))}${l.note ? `<small>${esc(l.note)}</small>` : ''}</span></li>`).join('')}</ul>
    ${o.note ? `<div class="note small">${icon('info')}<span>${esc(o.note)}</span></div>` : ''}
    <div class="spread"><span class="small muted">${o.deliveryFee ? `${t('o_d_fee')} ${money(o.deliveryFee)}` : ''}</span><b>${money(o.total)}</b></div>
    <div class="row" style="gap:6px">${nextFor(o) ? `<button class="btn primary sm grow" data-go="${esc(o.id)}" data-to="${nextFor(o)[0]}">${t(nextFor(o)[1])}</button>` : ''}
      ${o.status !== 'ready' ? `<button class="btn sm" data-decline="${esc(o.id)}">${t('o_decline')}</button>` : ''}</div>
  </article>`;
  const paused = !!b.orderSettings?.paused; const dPaused = !!b.orderSettings?.deliveryPaused; const hasDelivery = !!b.features?.delivery;
  el.innerHTML = `<div class="page-head"><div><h1>${t('nav_orders')}</h1><p>${t('o_board_sub')}</p></div>
    <div class="actions">${ctx.can('menu') ? `<label class="check" style="margin:0"><input type="checkbox" id="pause" ${paused ? 'checked' : ''}><span>${t('o_pause')}</span></label>${hasDelivery ? `<label class="check" style="margin:0"><input type="checkbox" id="pauseD" ${dPaused ? 'checked' : ''}><span>${t('o_pause_delivery')}</span></label>` : ''}<a class="btn" href="#/menu">${icon('list')}${t('nav_menu')}</a>` : ''}</div></div>
    ${paused ? `<div class="note" style="margin-bottom:12px">${icon('clock')}<span>${t('o_paused_staff')}</span></div>` : ''}
    ${hasDelivery && dPaused && !paused ? `<div class="note" style="margin-bottom:12px">🛵<span>${t('o_delivery_paused_staff')}</span></div>` : ''}
    ${hasDelivery && !(b.orderSettings?.deliveryAreas || []).length ? `<div class="note" style="margin-bottom:12px">🛵<span>${t('o_no_areas_staff')} ${ctx.can('menu') ? `<a href="#/menu">${t('m_settings')}</a>` : ''}</span></div>` : ''}
    <div class="o-board">${[['new', 'o_col_new'], ['accepted', 'o_col_accepted'], ['ready', 'o_col_ready']].map(([s, label]) => `<section class="o-col"><h2>${t(label)} <span class="chip">${fmtNum(col(s).length)}</span></h2>
      ${col(s).map(card).join('') || `<p class="small muted">${t('o_col_empty')}</p>`}</section>`).join('')}</div>
    ${upcoming.length ? `<section class="panel" style="margin-top:16px"><div class="panel-h"><div><h2>${t('o_upcoming')} <span class="chip">${fmtNum(upcoming.length)}</span></h2><p class="small muted" style="margin:2px 0 0">${t('o_upcoming_d')}</p></div></div><div class="panel-b o-board">${upcoming.map(card).join('')}</div></section>` : ''}
    <section class="panel" style="margin-top:16px"><div class="panel-h"><h2>${t('o_done')}</h2></div><div class="panel-b">
      ${done.length ? `<ul class="list">${done.map((o) => `<li><span class="grow"><span class="t"><span class="ltr">#${esc(o.code)}</span> · ${esc(o.firstName)}</span><span class="s">${o.items.map((l) => `${fmtNum(l.qty)}× ${esc(itemName(l))}`).join(' · ')} · ${ago(o.updatedAt)}</span></span>
        <span class="chip ${o.status === 'collected' ? 'ok' : 'bad'}">${stLabel(o)}</span><b class="small">${money(o.total)}</b></li>`).join('')}</ul>` : `<p class="small muted">${t('o_col_empty')}</p>`}
    </div></section>`;

  el.querySelectorAll('[data-go]').forEach((x) => (x.onclick = async () => {
    x.disabled = true;
    try {
      const r = await ctx.S.setOrderStatus(ctx.bid, x.dataset.go, x.dataset.to);
      if (x.dataset.to === 'collected') { toast(r.earned != null ? t('o_collected_pts', { n: fmtNum(r.earned) }) : t('saved')); ctx.invalidateCustomersSoon?.(); }
    } catch (e) { showError(e); x.disabled = false; }
  }));
  el.querySelectorAll('[data-decline]').forEach((x) => (x.onclick = async () => {
    const reasons = ['o_r_soldout', 'o_r_closing', 'o_r_busy'];
    const reason = await modal({ title: t('o_decline'), body: `<form class="form" id="df">${reasons.map((r, i) => `<label class="check"><input type="radio" name="r" value="${t(r)}" ${i ? '' : 'checked'}><span>${t(r)}</span></label>`).join('')}
      <label class="field"><span>${t('o_r_other')}</span><input class="input" name="other" maxlength="120"></label></form>`,
      actions: [{ label: t('cancel'), value: null }, { label: t('o_decline'), kind: 'danger', onClick: (m) => { const f = $('#df', m); return f.other.value.trim() || f.r.value; } }] });
    if (!reason) return;
    try { await ctx.S.setOrderStatus(ctx.bid, x.dataset.decline, 'declined', { reason }); } catch (e) { showError(e); }
  }));
  $('#pauseD', el)?.addEventListener('change', async (e) => {
    try { await ctx.S.setOrderSettings(ctx.bid, { deliveryPaused: e.target.checked }); await ctx.reloadBiz(); board(ctx, el); } catch (err) { showError(err); e.target.checked = !e.target.checked; }
  });
  $('#pause', el)?.addEventListener('change', async (e) => {
    try { await ctx.S.setOrderSettings(ctx.bid, { paused: e.target.checked }); await ctx.reloadBiz(); } catch (err) { showError(err); e.target.checked = !e.target.checked; }
  });
}

// ── Menu editor ─────────────────────────────────────────────
let menuPageAgain = () => {};
async function menuPage(ctx, el) {
  menuPageAgain = (c, e) => menuPage(c, e).then(() => { const d = $('#osPanel', e); if (d) d.open = true; });
  const b = ctx.biz; const list = await ctx.S.listMenu(ctx.bid);
  const money = (n) => fmtMoney(n, b.currency);
  const cats = [...new Set(list.map((m) => m.category || ''))];
  const stampy = b.program?.type === 'stamps' || b.program?.type === 'visits';
  el.innerHTML = `<div class="page-head"><div><h1>${t('nav_menu')}</h1><p>${t('m_sub')}</p></div>
    <div class="actions"><a class="btn" href="#/orders">${icon('bag')}${t('nav_orders')}</a><button class="btn primary" id="add">${icon('plus')}${t('m_add')}</button></div></div>
    ${b.program?.type === 'stamps' ? `<section class="panel" style="margin-bottom:14px"><div class="panel-b row wrap" style="gap:12px"><span class="grow small">${t('m_stamp_per')}</span>
      <div class="seg" role="group">${['order', 'item'].map((x) => `<button type="button" data-sp="${x}" aria-pressed="${(b.orderSettings?.stampPer || 'order') === x}">${t('m_stamp_' + x)}</button>`).join('')}</div></div></section>` : ''}
    ${settingsPanel(b, money)}
    <section class="panel"><div class="panel-b">${list.length ? cats.map((c) => `${c ? `<h3 class="menu-cat">${esc(c)}</h3>` : ''}<ul class="list">${list.filter((m) => (m.category || '') === c).map((m) => `<li>
      <span class="av sq" style="width:48px;height:48px;${m.image ? `background:url('${esc(m.image)}') center/cover` : ''}">${m.image ? '' : icon('coffee')}</span>
      <span class="grow"><span class="t">${esc(m.name)}${m.nameAr ? ` · ${esc(m.nameAr)}` : ''}</span><span class="s">${money(m.price)}${m.description ? ' · ' + esc(m.description) : ''}</span></span>
      <label class="switch" title="${t('m_available')}"><input type="checkbox" data-av="${esc(m.id)}" ${m.available !== false ? 'checked' : ''} aria-label="${t('m_available')}"><i></i></label>
      <button class="btn sm icon ghost" data-edit="${esc(m.id)}" aria-label="${t('edit')}">${icon('edit')}</button></li>`).join('')}</ul>`).join('')
      : empty(t('m_empty'), `<button class="btn primary" data-add2>${icon('plus')}${t('m_add')}</button>`)}</div></section>
    ${stampy && b.program?.type === 'visits' ? `<p class="small muted">${t('m_visits_note')}</p>` : ''}`;
  const open = (m) => itemDialog(ctx, m, cats.filter(Boolean)).then((ok) => ok && menuPage(ctx, el));
  $('#add', el).onclick = () => open();
  el.querySelector('[data-add2]')?.addEventListener('click', () => open());
  el.querySelectorAll('[data-edit]').forEach((x) => (x.onclick = () => open(list.find((m) => m.id === x.dataset.edit))));
  el.querySelectorAll('[data-av]').forEach((x) => (x.onchange = async () => {
    const m = list.find((y) => y.id === x.dataset.av);
    try { await ctx.S.saveMenuItem(ctx.bid, { ...m, available: x.checked }); m.available = x.checked; toast(x.checked ? t('m_back_on') : t('m_sold_out_now')); } catch (e) { x.checked = !x.checked; showError(e); }
  }));
  wireSettings(ctx, el);
  el.querySelectorAll('[data-sp]').forEach((x) => (x.onclick = async () => {
    try { await ctx.S.setOrderSettings(ctx.bid, { stampPer: x.dataset.sp }); await ctx.reloadBiz(); toast(t('saved')); } catch (e) { showError(e); }
  }));
}

function itemDialog(ctx, m = {}, cats) {
  let image = m.image || null;
  const body = `<form class="form" id="mf">
    <div class="grid2"><label class="field"><span>${t('m_name_en')}</span><input class="input" name="name" maxlength="60" value="${esc(m.name || '')}" dir="auto"></label>
    <label class="field"><span>${t('m_name_ar')}</span><input class="input" name="nameAr" maxlength="60" value="${esc(m.nameAr || '')}" dir="rtl"></label></div>
    <div class="grid2"><label class="field"><span>${t('m_price')} (${esc(ctx.biz.currency)})</span><input class="input num" name="price" inputmode="decimal" value="${m.price ?? ''}" required></label>
    <label class="field"><span>${t('m_category')}</span><input class="input" name="category" maxlength="40" list="mcats" value="${esc(m.category || '')}" placeholder="${t('m_category_ph')}"><datalist id="mcats">${cats.map((c) => `<option>${esc(c)}</option>`).join('')}</datalist></label></div>
    <label class="field"><span>${t('m_desc')} <span class="muted">(${t('optional')})</span></span><input class="input" name="description" maxlength="200" value="${esc(m.description || '')}"></label>
    <div class="field"><span>${t('m_photo')} <span class="muted">(${t('optional')})</span></span><div class="row"><span class="av sq" id="mimg" style="width:88px;height:88px;border-radius:14px;${image ? `background:url('${esc(image)}') center/cover` : ''}"></span>
      <label class="btn sm">${icon('upload')}${t('ob_upload')}<input type="file" accept="image/*" id="mfile" hidden></label>${image ? `<button type="button" class="btn sm ghost" id="mrm">${t('ds_remove')}</button>` : ''}</div></div>
    <label class="check"><input type="checkbox" name="available" ${m.available !== false ? 'checked' : ''}><span>${t('m_available')}</span></label></form>`;
  return modal({ title: m.id ? t('edit') : t('m_add'), wide: true, body,
    onMount: (el) => {
      $('#mfile', el).onchange = async (e) => { try { image = await readImage(e.target.files[0], 480, { jpeg: true, quality: 0.78 }); $('#mimg', el).style.background = `url('${image}') center/cover`; } catch (err) { showError(err); } };
      $('#mrm', el)?.addEventListener('click', () => { image = null; $('#mimg', el).style.background = ''; });
    },
    actions: [
      ...(m.id ? [{ label: t('delete'), kind: 'danger', onClick: async () => { if (!(await confirmBox(t('delete'), m.name || m.nameAr, t('delete'), 'danger'))) return false; await ctx.S.deleteMenuItem(ctx.bid, m.id); return true; } }] : []),
      { label: t('cancel'), value: false },
      { label: t('save'), kind: 'primary', onClick: async (el) => {
        const f = $('#mf', el);
        if (!f.name.value.trim() && !f.nameAr.value.trim()) { f.name.focus(); return false; }
        if (!(Number(f.price.value.replace(/[^\d.]/g, '')) >= 0) || f.price.value === '') { f.price.focus(); return false; }
        await ctx.S.saveMenuItem(ctx.bid, { id: m.id, name: f.name.value || f.nameAr.value, nameAr: f.nameAr.value, price: f.price.value, category: f.category.value, description: f.description.value, image, available: f.available.checked, order: m.order });
        toast(t('saved')); return true;
      } },
    ] });
}

// ── Order settings: notice needed, opening hours, delivery areas ──
function leadLabel(n) { return n === 0 ? t('m_lead_0') : n < 60 ? t('m_lead_n', { n: fmtNum(n) }) : n === 60 ? t('m_lead_1h') : n === 1440 ? t('m_lead_1d') : n === 2880 ? t('m_lead_2d') : t('m_lead_h', { n: fmtNum(n / 60) }); }
function areaRow(a = {}) {
  return `<div class="row area-row" style="gap:8px" data-area="${esc(a.id || '')}"><input class="input grow" name="aname" maxlength="40" placeholder="${t('m_area')}" value="${esc(a.name || '')}" aria-label="${t('m_area')}">
    <input class="input" name="afee" type="number" min="0" step="any" inputmode="decimal" placeholder="${t('m_fee')}" value="${a.fee ?? ''}" style="width:120px" aria-label="${t('m_fee')}">
    <button type="button" class="btn icon ghost sm" data-rmarea aria-label="${t('delete')}">${icon('x')}</button></div>`;
}
function settingsPanel(b) {
  const os = b.orderSettings || {}; const h = cleanHours(os.hours);
  const lead = LEAD_CHOICES.includes(Number(os.leadMinutes)) ? Number(os.leadMinutes) : 0;
  return `<details class="panel" id="osPanel" style="margin-bottom:14px"><summary class="panel-h" style="cursor:pointer"><h2>${t('m_settings')}</h2></summary><form class="panel-b form" id="osf">
    <label class="field"><span>${t('m_lead')}</span><select class="input" name="lead">${LEAD_CHOICES.map((n) => `<option value="${n}" ${n === lead ? 'selected' : ''}>${leadLabel(n)}</option>`).join('')}</select></label>
    <div class="field"><span>${t('m_hours')}</span>
      <label class="check"><input type="checkbox" name="always" ${h ? '' : 'checked'}><span>${t('m_always')}</span></label>
      <div class="row" id="oshours" style="gap:8px;${h ? '' : 'display:none'}"><label class="grow"><span class="small muted">${t('m_open')}</span><input class="input" type="time" name="open" value="${h?.open || '09:00'}"></label>
        <label class="grow"><span class="small muted">${t('m_close')}</span><input class="input" type="time" name="close" value="${h?.close === '24:00' ? '00:00' : h?.close || '23:00'}"></label></div>
      <p class="tiny muted">${t('m_hours_note')}</p></div>
    ${b.features?.delivery ? `<div class="hr"></div><h3 style="margin:0">🛵 ${t('m_delivery')}</h3><p class="small muted" style="margin:0">${t('m_delivery_d')}</p>
      <div id="areas" class="stack" style="gap:8px">${(os.deliveryAreas || []).map(areaRow).join('')}</div>
      <button type="button" class="btn sm" id="addArea" style="justify-self:start">${icon('plus')}${t('m_add_area')}</button>
      ${(os.deliveryAreas || []).length ? '' : `<p class="small muted" style="margin:0">${t('m_no_areas')}</p>`}
      <label class="field"><span>${t('m_min')} <span class="muted small">(${t('m_min_none')})</span></span><input class="input" type="number" min="0" step="any" name="dmin" value="${os.deliveryMin || 0}" style="max-width:200px"></label>` : ''}
    <button class="btn primary" type="submit" style="justify-self:start">${t('m_save_settings')}</button></form></details>`;
}
function wireSettings(ctx, el) {
  const f = $('#osf', el); if (!f) return;
  f.always.onchange = () => { $('#oshours', el).style.display = f.always.checked ? 'none' : ''; };
  const wireRm = () => el.querySelectorAll('[data-rmarea]').forEach((x) => (x.onclick = () => x.closest('.area-row').remove()));
  wireRm();
  $('#addArea', el)?.addEventListener('click', () => { $('#areas', el).insertAdjacentHTML('beforeend', areaRow()); wireRm(); $('#areas .area-row:last-child input', el).focus(); });
  f.onsubmit = async (e) => {
    e.preventDefault();
    const patch = { leadMinutes: Number(f.lead.value), hours: f.always.checked ? null : { open: f.open.value, close: f.close.value === '00:00' ? '24:00' : f.close.value } };
    if ($('#areas', el)) {
      patch.deliveryAreas = [...el.querySelectorAll('.area-row')].map((r) => ({ id: r.dataset.area || undefined, name: $('[name=aname]', r).value.trim(), fee: Number($('[name=afee]', r).value) || 0 })).filter((a) => a.name);
      patch.deliveryMin = Number(f.dmin.value) || 0;
    }
    try { await ctx.S.setOrderSettings(ctx.bid, patch); await ctx.reloadBiz(); toast(t('saved')); menuPageAgain(ctx, el); } catch (err) { showError(err); }
  };
}
