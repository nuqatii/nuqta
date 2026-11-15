// Automatic messages to Apple / Google Wallet passes.
// The business writes the texts on Campaigns → Automatic messages (businesses/{id}/templates/{id}).
//
//   welcome       when the card is first added to a phone wallet (only for cards that joined in the last 7 days)
//   reward_ready  when the number of rewards the customer can take goes up (after a purchase)
//   tier_up       when the customer moves up to a higher tier
//   birthday      on the customer's birthday (daily job, needs marketing consent)
//   winback       once, when a customer hasn't visited for N days (daily job, needs marketing consent)
//
// What was already sent is remembered on the card as `auto` = { welcome, ready, tier, bday, winback }.
// Apple shows the text on the pass's "Messages" line (lock-screen notification); Google adds a pass message.

export const AUTO_IDS = ['welcome', 'reward_ready', 'tier_up', 'birthday', 'winback'];
export const WINBACK_DAYS = [14, 21, 30, 45, 60, 90];
const DAY = 86400000;
const KEEP_DAYS = { welcome: 30, reward_ready: 14, tier_up: 14, birthday: 7, winback: 14 };   // how long Google keeps showing it

const nameIn = (x, lang) => (x ? (lang === 'ar' ? x.nameAr || x.name : x.name || x.nameAr) || '' : '');

// Values for {{first_name}}, {{business_name}}, {{points}}, {{reward}}, {{tier}}.
export function varsFor({ L, card, business, rewards }) {
  const lang = business.lang === 'en' ? 'en' : 'ar';
  const prog = business.program || {};
  const live = (rewards || []).filter((r) => L.rewardIsLive(r));
  const ready = L.isStampy(prog) ? live.sort((a, b) => (a.cost || 0) - (b.cost || 0))[0]
    : live.filter((r) => (card.points || 0) >= (r.cost || 0)).sort((a, b) => (b.cost || 0) - (a.cost || 0))[0];
  return {
    first_name: card.firstName || '',
    business_name: business.name || '',
    points: L.isStampy(prog) ? (() => { const st = L.stampState(prog, live, card.points || 0); return `${st.progress}/${st.goal}`; })() : String(Math.floor(card.points || 0)),
    reward: nameIn(ready, lang),
    tier: nameIn(L.tierFor(business.tiers, card.lifetimePoints || 0), lang),
  };
}

const text = (L, tpl, vars) => L.clampStr(L.renderTemplate(tpl.body, vars), 440).trim();

// Messages caused by a change on the card (called after each purchase / redemption sync).
// Returns { messages: [{ id, body, days }], auto } where `auto` is the card's new memory.
export function eventMessages({ L, card, business, rewards, templates, now = Date.now(), adding = false }) {
  const prev = card.auto || {};
  const auto = { ...prev };
  const messages = [];
  const on = (id) => templates[id]?.active && String(templates[id].body || '').trim();
  const vars = varsFor({ L, card, business, rewards });
  const push = (id) => { const body = text(L, templates[id], vars); if (body) messages.push({ id, body, days: KEEP_DAYS[id] }); };

  if (adding && !prev.welcome) {
    auto.welcome = now;
    if (on('welcome') && now - (card.joinedAt || 0) < 7 * DAY) push('welcome');
  }
  const live = (rewards || []).filter((r) => L.rewardIsLive(r));
  const ready = L.readyCount(business.program || {}, live, card.points || 0);
  if (prev.ready != null && ready > prev.ready && on('reward_ready')) push('reward_ready');
  auto.ready = ready;

  const tier = L.tierFor(business.tiers, card.lifetimePoints || 0);
  const before = (business.tiers || []).find((x) => x.id === prev.tier);
  if (tier && before && tier.id !== before.id && (tier.min || 0) > (before.min || 0) && on('tier_up')) push('tier_up');
  auto.tier = tier?.id || null;
  return { messages, auto };
}

// Birthday and win-back for one customer, checked once a day.
export function dailyMessages({ L, card, customer, business, rewards, templates, now = Date.now() }) {
  const prev = card.auto || {};
  const auto = { ...prev };
  const messages = [];
  if (!customer?.marketingConsent) return { messages, auto };
  const vars = varsFor({ L, card, business, rewards });
  const on = (id) => templates[id]?.active && String(templates[id].body || '').trim();
  const year = new Date(now).getFullYear();

  if (on('birthday') && prev.bday !== year && L.daysToBirthday(customer.birthday || card.profile?.birthday, now) === 0) {
    const body = text(L, templates.birthday, vars); if (body) { messages.push({ id: 'birthday', body, days: KEEP_DAYS.birthday }); auto.bday = year; }
  }
  const after = WINBACK_DAYS.includes(Number(templates.winback?.afterDays)) ? Number(templates.winback.afterDays) : 30;
  const last = customer.lastVisitAt || customer.joinedAt || card.joinedAt || 0;
  if (on('winback') && last && now - last >= after * DAY && (prev.winback || 0) < last) {
    const body = text(L, templates.winback, vars); if (body) { messages.push({ id: 'winback', body, days: KEEP_DAYS.winback }); auto.winback = now; }
  }
  return { messages, auto };
}
