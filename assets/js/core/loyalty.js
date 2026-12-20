// Pure loyalty logic — no DOM, no storage. Shared by every portal and by the tests.

export const DAY = 86400000;

export const BUSINESS_TYPES = ['restaurant', 'cafe', 'retail', 'salon', 'gym', 'beauty', 'grocery', 'other'];
export const PROGRAM_TYPES = ['points', 'visits', 'stamps', 'spend'];
export const ROLES = ['owner', 'manager', 'staff', 'marketing'];
export const CHANNELS = ['whatsapp', 'sms', 'email', 'push'];
// Campaigns can also go to customers' Google Wallet passes (push notification on the pass).
export const CAMPAIGN_CHANNELS = [...CHANNELS, 'gwallet'];

// What each role may open. Mirrored server-side in firestore.rules.
export const PERMISSIONS = {
  owner:     ['billing', 'dashboard', 'checkout', 'orders', 'menu', 'customers', 'transactions', 'rewards', 'program', 'designer', 'crm', 'campaigns', 'analytics', 'reports', 'locations', 'staff', 'settings', 'qr'],
  manager:   ['dashboard', 'checkout', 'orders', 'menu', 'customers', 'transactions', 'rewards', 'program', 'crm', 'analytics', 'reports', 'locations', 'qr'],
  staff:     ['checkout', 'orders', 'customers', 'transactions'],
  marketing: ['dashboard', 'customers', 'crm', 'campaigns', 'analytics', 'qr'],
};
export const can = (role, area) => !!PERMISSIONS[role]?.includes(area);

// ── Online ordering (pilot) ─────────────────────────────
// On only when the platform admin has switched it on for the platform AND for this business.
export const orderingOn = (platform, b) => !!(platform?.features?.ordering && b?.features?.ordering);
// Delivery: the admin turns it on per business (features.delivery); the business can pause it when busy.
export const deliveryOn = (platform, b) => orderingOn(platform, b) && !!b?.features?.delivery;
export const deliveryAreas = (b) => (Array.isArray(b?.orderSettings?.deliveryAreas) ? b.orderSettings.deliveryAreas : []).filter((a) => a && a.id && a.name);
export const deliveryOpen = (platform, b) => deliveryOn(platform, b) && !b?.orderSettings?.deliveryPaused && deliveryAreas(b).length > 0;
export const isDelivery = (o) => o?.type === 'delivery';

// Ready time. leadMinutes = the least notice the business needs; hours = { open: '09:00', close: '23:30' } or none (always open).
export const LEAD_CHOICES = [0, 15, 30, 60, 120, 180, 360, 1440, 2880];
export const SLOT_MIN = 15;
export const MAX_DAYS_AHEAD = 7;
const hm = (x) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(x || '')); return m ? Math.min(24 * 60, Number(m[1]) * 60 + Number(m[2])) : null; };
export function cleanHours(h) {
  const open = hm(h?.open), close = hm(h?.close);
  if (open == null || close == null || open === close) return null;
  const f = (n) => `${String(Math.floor(n / 60) % 24).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  return { open: f(open), close: close === 24 * 60 ? '24:00' : f(close) };
}
// Is the business open at this moment (local time)? A closing time before the opening time runs past midnight.
export function isOpenAt(hours, ts) {
  const h = cleanHours(hours); if (!h) return true;
  const d = new Date(ts); const m = d.getHours() * 60 + d.getMinutes();
  const o = hm(h.open), c = hm(h.close);
  return o < c ? m >= o && m < c : m >= o || m < c;
}
export const leadOf = (b) => (LEAD_CHOICES.includes(Number(b?.orderSettings?.leadMinutes)) ? Number(b.orderSettings.leadMinutes) : 0);
// "As soon as possible" is offered when the business needs less than a day and is open now.
export const asapOk = (b, now = Date.now()) => leadOf(b) < 1440 && isOpenAt(b?.orderSettings?.hours, now);
// The times a customer can choose, grouped by day: [{ day: <midnight ms>, times: [ms, …] }].
export function orderSlots(b, now = Date.now(), days = MAX_DAYS_AHEAD) {
  const step = SLOT_MIN * 60000;
  const first = Math.ceil((now + leadOf(b) * 60000 + 5 * 60000) / step) * step;
  const end = new Date(now); end.setHours(0, 0, 0, 0); end.setDate(end.getDate() + days + 1);
  const out = [];
  for (let ts = first; ts < end.getTime(); ts += step) {
    if (!isOpenAt(b?.orderSettings?.hours, ts)) continue;
    const day = new Date(ts); day.setHours(0, 0, 0, 0);
    let g = out[out.length - 1]; if (!g || g.day !== day.getTime()) { g = { day: day.getTime(), times: [] }; out.push(g); }
    g.times.push(ts);
  }
  return out;
}
export function whenOk(b, when, now = Date.now()) {
  const ts = Number(when);
  return Number.isFinite(ts) && ts >= now + leadOf(b) * 60000 - 2 * 60000 && ts <= now + (MAX_DAYS_AHEAD + 1) * DAY && isOpenAt(b?.orderSettings?.hours, ts);
}

export const ORDER_OPEN = ['new', 'accepted', 'ready'];          // still in progress
export const ORDER_STATUSES = ['new', 'accepted', 'ready', 'collected', 'declined', 'cancelled'];
export const MAX_OPEN_ORDERS = 3;                                // per card at a time
// Prices always come from the menu, never from what the phone sent.
export function priceOrder(items, menu) {
  const byId = new Map((menu || []).map((m) => [m.id, m]));
  const lines = [];
  for (const it of items || []) {
    const m = byId.get(it.id); const qty = Math.min(20, Math.max(1, Math.trunc(Number(it.qty) || 1)));
    if (!m || m.available === false) continue;
    lines.push({ id: m.id, name: String(m.name || '').slice(0, 60), nameAr: String(m.nameAr || '').slice(0, 60), price: Math.max(0, Number(m.price) || 0), qty, note: String(it.note || '').trim().slice(0, 120) });
  }
  return { lines, total: round2(lines.reduce((s, l) => s + l.price * l.qty, 0)), count: lines.reduce((s, l) => s + l.qty, 0) };
}

// ── Subscription ────────────────────────────────────────
// A business runs on a free trial, then on paid time that the platform admin adds.
// Keep GRACE_DAYS / DEFAULT_TRIAL_DAYS in sync with firestore.rules.
// Two plans with every feature: Basic for up to 3 branches, Enterprise for 4 or more.
export const PLANS = ['trial', 'basic', 'enterprise'];
export const PAID_PLANS = ['basic', 'enterprise'];
export const BASIC_MAX_LOCATIONS = 3;
// Older plan names (before 26 Oct 2026) count as Basic.
export const planKey = (p) => (p === 'starter' || p === 'professional' ? 'basic' : PLANS.includes(p) ? p : 'trial');
export const maxLocations = (b) => (planKey(b?.plan) === 'enterprise' ? Infinity : BASIC_MAX_LOCATIONS);
export const planForLocations = (n) => (n > BASIC_MAX_LOCATIONS ? 'enterprise' : 'basic');
export const GRACE_DAYS = 3;
export const DEFAULT_TRIAL_DAYS = 30;
export const trialEnd = (b) => b?.trialEndsAt ?? ((b?.createdAt || Date.now()) + DEFAULT_TRIAL_DAYS * DAY);
//   trial     → inside the free trial
//   active    → paid time remaining
//   grace     → trial/subscription ended less than GRACE_DAYS ago: everything still works, with warnings
//   expired   → locked: no new points, joins or redemptions; dashboard shows only the Subscription page
//   suspended → paused by the platform admin
export function accessState(b, now = Date.now()) {
  if (!b) return { state: 'expired', endsAt: 0, daysLeft: 0 };
  if (b.status === 'suspended') return { state: 'suspended', endsAt: 0, daysLeft: 0 };
  const tEnd = trialEnd(b); const paid = b.paidUntil || 0;
  const end = Math.max(tEnd, paid);
  const days = (ms) => Math.max(0, Math.ceil((ms - now) / DAY));
  if (paid > now) return { state: 'active', endsAt: paid, daysLeft: days(paid) };
  if (tEnd > now) return { state: 'trial', endsAt: tEnd, daysLeft: days(tEnd) };
  const lockAt = end + GRACE_DAYS * DAY;
  if (now < lockAt) return { state: 'grace', endsAt: end, lockAt, daysLeft: days(lockAt) };
  return { state: 'expired', endsAt: end, daysLeft: 0 };
}
export const canOperate = (b, now) => ['trial', 'active', 'grace'].includes(accessState(b, now).state);
// New paid time starts after whatever the business already has (trial or earlier payment).
export function extendPaid(b, months, now = Date.now()) {
  const start = new Date(Math.max(now, b?.paidUntil || 0, trialEnd(b)));
  const end = new Date(start); end.setMonth(end.getMonth() + months);
  return end.getTime();
}
export const extendTrial = (b, days, now = Date.now()) => Math.max(now, trialEnd(b)) + days * DAY;

// ── Programs ────────────────────────────────────────────────
// Every program type is stored as a single integer balance ("units"):
//   points  → `earn` points for every `per` of currency spent
//   visits  → 1 unit per visit
//   stamps  → 1 stamp per item (qty) bought
//   spend   → 1 unit per `per` of currency spent; rewards unlock at spend thresholds
export function defaultProgram(type = 'points', currency = 'SYP') {
  // New Syrian pound (two zeros removed in 2026): 10 SYP → 1 point keeps numbers human.
  const per = currency === 'SYP' ? 10 : 1;
  switch (type) {
    case 'visits': return { type, per: 0, earn: 1, goal: 10, welcomeBonus: 0 };
    case 'stamps': return { type, per: 0, earn: 1, goal: 10, welcomeBonus: 0 };
    case 'spend':  return { type, per: currency === 'SYP' ? 1 : 1, earn: 1, goal: currency === 'SYP' ? 10000 : 100, welcomeBonus: 0 };
    default:       return { type: 'points', per, earn: 1, goal: 0, welcomeBonus: 0 };
  }
}

export function earnFor(program, { amount = 0, qty = 1 } = {}) {
  const p = program || defaultProgram();
  amount = Math.max(0, Number(amount) || 0);
  qty = Math.max(1, Math.floor(Number(qty) || 1));
  switch (p.type) {
    case 'visits': return 1 * (p.earn || 1);
    case 'stamps': return qty * (p.earn || 1);
    case 'spend':
    case 'points':
    default: {
      const per = Number(p.per) > 0 ? Number(p.per) : 1;
      return Math.floor((amount / per) * (Number(p.earn) || 1));
    }
  }
}

// Number of circles on a stamp/visit card: the cheapest live reward, so the grid fills up
// exactly when a reward becomes available. Falls back to the program's goal.
export function stampGoal(program, rewards) {
  const costs = (rewards || []).filter((r) => rewardIsLive(r)).map((r) => r.cost).filter((n) => n > 0);
  const g = costs.length ? Math.min(...costs) : (program?.goal || 10);
  return Math.min(20, Math.max(2, Math.round(g)));
}
// Stamp & visit cards count in rounds: the card shows stamps toward the NEXT reward and
// how many full cards (rewards) are saved up. The stored balance is the plain total, so
// redeeming one reward simply subtracts one card's worth.
export const isStampy = (program) => program?.type === 'stamps' || program?.type === 'visits';
// Days until the customer's next birthday (0 = today), or null without a birthday.
// 29 Feb birthdays are celebrated on 28 Feb in other years.
export function daysToBirthday(birthday, now = Date.now()) {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(birthday || ''); if (!m) return null;
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const on = (y) => { const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; const d = +m[1] === 2 && +m[2] === 29 && !leap ? 28 : +m[2]; return new Date(y, +m[1] - 1, d); };
  let next = on(today.getFullYear());
  if (next < today) next = on(today.getFullYear() + 1);
  return Math.round((next - today) / DAY);
}
export const BIRTHDAY_FILTERS = { bday_today: 0, bday_week: 7 };

export function stampState(program, rewards, points) {
  const goal = stampGoal(program, rewards);
  const p = Math.max(0, Math.floor(points || 0));
  return { goal, progress: p % goal, ready: Math.floor(p / goal), left: goal - (p % goal) };
}
// How many rewards the customer can take right now (shown as "N rewards ready").
export function readyCount(program, rewards, points) {
  if (isStampy(program)) return stampState(program, rewards, points).ready;
  return (rewards || []).filter((r) => rewardIsLive(r) && (points || 0) >= r.cost).length;
}
export const unitKey = (type) => ({ points: 'u_points', visits: 'u_visits', stamps: 'u_stamps', spend: 'u_spend' }[type] || 'u_points');

// ── Tiers ───────────────────────────────────────────────────
export function defaultTiers() {
  return [
    { id: 'bronze', name: 'Bronze', nameAr: 'برونزي', min: 0,     color: '#A86B3C', benefits: '' },
    { id: 'silver', name: 'Silver', nameAr: 'فضي',    min: 1000,  color: '#8A97A8', benefits: '' },
    { id: 'gold',   name: 'Gold',   nameAr: 'ذهبي',   min: 5000,  color: '#C9A227', benefits: '' },
    { id: 'vip',    name: 'VIP',    nameAr: 'VIP',    min: 10000, color: '#1D2433', benefits: '' },
  ];
}

// Tier is earned on lifetime units (spending points never drops a tier).
export function tierFor(tiers, lifetime) {
  const sorted = [...(tiers || [])].sort((a, b) => a.min - b.min);
  let cur = sorted[0] || null;
  for (const t of sorted) if ((lifetime || 0) >= t.min) cur = t;
  return cur;
}
export function nextTier(tiers, lifetime) {
  return [...(tiers || [])].sort((a, b) => a.min - b.min).find((t) => t.min > (lifetime || 0)) || null;
}

// ── Rewards ─────────────────────────────────────────────────
export function rewardIsLive(r, now = Date.now()) {
  if (!r || !r.active) return false;
  if (r.expiresAt && r.expiresAt < now) return false;
  if (r.usageLimit && (r.redeemedCount || 0) >= r.usageLimit) return false;
  return true;
}
export function affordableRewards(rewards, balance, now = Date.now()) {
  return (rewards || []).filter((r) => rewardIsLive(r, now) && balance >= r.cost);
}
// Rewards that became affordable because balance went from `before` to `after`.
export function newlyUnlocked(rewards, before, after, now = Date.now()) {
  return (rewards || []).filter((r) => rewardIsLive(r, now) && before < r.cost && after >= r.cost);
}

// ── Purchase (the heart of checkout) ────────────────────────
// Returns the full set of field changes so every backend applies identical math.
// `extra` = units added on top of what the purchase earns (a friend's welcome stamps, a referrer's carried-over bonus).
export function applyPurchase({ customer, program, tiers, rewards, amount, qty, now = Date.now(), extra = 0 }) {
  const earned = earnFor(program, { amount, qty }) + Math.max(0, Math.floor(Number(extra) || 0));
  const before = customer.points || 0;
  const after = before + earned;
  const lifetime = (customer.lifetimePoints || 0) + earned;
  const oldTier = tierFor(tiers, customer.lifetimePoints || 0);
  const newTier = tierFor(tiers, lifetime);
  return {
    earned,
    patch: {
      points: after,
      lifetimePoints: lifetime,
      visits: (customer.visits || 0) + 1,
      spend: round2((customer.spend || 0) + (Number(amount) || 0)),
      lastVisitAt: now,
      tierId: newTier?.id || null,
    },
    unlocked: newlyUnlocked(rewards, before, after, now),
    tierUp: newTier && oldTier && newTier.id !== oldTier.id ? newTier : null,
  };
}

// ── Referrals (bring a friend) ──────────────────────────────
// A cardholder shares an invite link (rewards.html?b=<slug>&r=<code>). The friend joins with 0 extra units
// and a note that a welcome gift is waiting. Nothing is earned at sign-up: on the friend's FIRST purchase the
// friend gets `welcome` units on top of the purchase, and the referrer gets `bonus` units, up to `cap` friends
// per calendar month (0 = no limit). With `carry` on, bonuses over the cap wait for the next month.
export const REFERRAL_DEFAULT = { on: false, welcome: 1, bonus: 1, cap: 5, carry: true };
const int0 = (v, max, dflt) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : dflt; };
export function referralSettings(program) {
  const r = { ...REFERRAL_DEFAULT, ...(program?.referral || {}) };
  return { on: !!r.on, welcome: int0(r.welcome, 1000, 1), bonus: int0(r.bonus, 1000, 1), cap: int0(r.cap, 100, 5), carry: r.carry !== false };
}
export const referralOn = (program) => referralSettings(program).on;
export const REF_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
export const referralCode = () => randomString(8, SAFE);
export const monthKey = (ts = Date.now()) => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
// Joined from a friend's link and has not had a purchase yet ("joined, not visited yet").
export const referralWaiting = (c) => !!c?.referredBy && !(c.visits > 0);
// What the referrer gets. Banked bonuses from earlier months are paid first, as far as this month's cap allows.
// newFriend = a referred friend just made their first purchase; false = only release banked bonuses.
export function referralCredit(referrer, cfg, { now = Date.now(), newFriend = true } = {}) {
  const m = monthKey(now);
  let count = referrer?.refMonth === m ? Math.max(0, referrer.refMonthCount || 0) : 0;
  let bank = Math.max(0, Math.floor(referrer?.refBanked || 0));
  const room = () => (cfg.cap > 0 ? Math.max(0, cfg.cap - count) : Infinity);
  const released = Math.min(bank, room()); bank -= released; count += released;
  let paidNow = 0, banked = 0, lost = 0;
  if (newFriend) {
    if (room() > 0) { paidNow = 1; count++; } else if (cfg.carry) { banked = 1; bank++; } else lost = 1;
  }
  const units = (released + paidNow) * cfg.bonus;
  const patch = { refMonth: m, refMonthCount: count, refBanked: bank };
  if (newFriend) patch.refCount = Math.max(0, referrer?.refCount || 0) + 1;
  return { units, released, paidNow, banked, lost, patch };
}

// ── Segments ────────────────────────────────────────────────
export const AUTO_SEGMENTS = ['new', 'active', 'loyal', 'vip', 'at_risk', 'inactive'];

export function autoSegment(c, tiers, now = Date.now()) {
  const sinceVisit = c.lastVisitAt ? (now - c.lastVisitAt) / DAY : Infinity;
  const sinceJoin = (now - (c.joinedAt || now)) / DAY;
  const top = [...(tiers || [])].sort((a, b) => b.min - a.min)[0];
  if (sinceJoin <= 14 && (c.visits || 0) <= 2) return 'new';
  if (sinceVisit > 60) return 'inactive';
  if (sinceVisit > 30) return 'at_risk';
  if (top && c.tierId === top.id) return 'vip';
  if ((c.visits || 0) >= 5) return 'loyal';
  return 'active';
}

export const RULE_FIELDS = {
  daysSinceVisit: (c, now) => (c.lastVisitAt ? Math.floor((now - c.lastVisitAt) / DAY) : 9999),
  joinedDaysAgo:  (c, now) => Math.floor((now - (c.joinedAt || now)) / DAY),
  spend:          (c) => c.spend || 0,
  points:         (c) => c.points || 0,
  lifetimePoints: (c) => c.lifetimePoints || 0,
  visits:         (c) => c.visits || 0,
  redeemedCount:  (c) => c.redeemedCount || 0,
  tierId:         (c) => c.tierId || '',
  birthdayMonth:  (c) => (c.birthday ? Number(String(c.birthday).slice(5, 7)) : 0),
  marketingConsent: (c) => (c.marketingConsent ? 1 : 0),
};
const OPS = {
  gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b,
  eq: (a, b) => String(a) === String(b), neq: (a, b) => String(a) !== String(b),
};
export function matchesRules(c, rules, now = Date.now()) {
  return (rules || []).every((r) => {
    const f = RULE_FIELDS[r.field]; const op = OPS[r.op];
    if (!f || !op) return false;
    const v = typeof f(c, now) === 'number' ? Number(r.value) : r.value;
    return op(f(c, now), v);
  });
}
export function presetSegments() {
  return [
    { id: 'preset_30d',      name: "Haven't visited in 30 days", nameAr: 'لم يزوروا منذ ٣٠ يوماً', rules: [{ field: 'daysSinceVisit', op: 'gte', value: 30 }] },
    { id: 'preset_month',    name: 'Joined this month',          nameAr: 'انضموا هذا الشهر',        rules: [{ field: 'joinedDaysAgo', op: 'lte', value: 30 }] },
    { id: 'preset_never',    name: 'Never redeemed a reward',    nameAr: 'لم يستبدلوا أي مكافأة',    rules: [{ field: 'redeemedCount', op: 'eq', value: 0 }] },
    { id: 'preset_1000',     name: 'More than 1,000 points',     nameAr: 'أكثر من ١٠٠٠ نقطة',       rules: [{ field: 'points', op: 'gt', value: 1000 }] },
  ];
}

// ── Messaging templates ─────────────────────────────────────
export const TEMPLATE_VARS = ['first_name', 'business_name', 'points', 'reward', 'tier'];
export function renderTemplate(body, vars) {
  return String(body || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m));
}
export function defaultTemplates() {
  return [
    { id: 'welcome',      channel: 'wallet', active: true, body: 'أهلاً {{first_name}}! انضممت إلى برنامج مكافآت {{business_name}}. رصيدك الآن {{points}}.' },
    { id: 'reward_ready', channel: 'wallet', active: true, body: 'خبر حلو يا {{first_name}} — صار عندك رصيد كافٍ لـ {{reward}} عند {{business_name}}.' },
    { id: 'tier_up',      channel: 'wallet', active: true, body: 'مبروك {{first_name}}! وصلت إلى مستوى {{tier}} في {{business_name}}.' },
    { id: 'birthday',     channel: 'wallet', active: false, body: 'كل عام وأنت بخير {{first_name}}! هديتك بانتظارك في {{business_name}} هذا الأسبوع.' },
    { id: 'winback',      channel: 'wallet', active: false, afterDays: 30, body: 'اشتقنا لك يا {{first_name}}! رصيدك {{points}} ما زال بانتظارك في {{business_name}}.' },
  ];
}

// ── Codes & identifiers ─────────────────────────────────────
const SAFE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
export function randomString(n, alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789') {
  const out = []; const buf = new Uint32Array(n);
  globalThis.crypto.getRandomValues(buf);
  for (let i = 0; i < n; i++) out.push(alphabet[buf[i] % alphabet.length]);
  return out.join('');
}
export const redemptionCode = () => 'R-' + randomString(6, SAFE);
export const cardToken = () => randomString(24, 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789');
export const memberNumber = (seq) => String(100000 + seq);

// Rough Arabic → Latin transliteration so Arabic business names get readable join links.
const AR = { 'ا': 'a', 'أ': 'a', 'إ': 'i', 'آ': 'a', 'ب': 'b', 'ت': 't', 'ث': 'th', 'ج': 'j', 'ح': 'h', 'خ': 'kh', 'د': 'd', 'ذ': 'th', 'ر': 'r', 'ز': 'z', 'س': 's', 'ش': 'sh', 'ص': 's', 'ض': 'd', 'ط': 't', 'ظ': 'z', 'ع': 'a', 'غ': 'gh', 'ف': 'f', 'ق': 'q', 'ك': 'k', 'ل': 'l', 'م': 'm', 'ن': 'n', 'ه': 'h', 'ة': 'a', 'و': 'w', 'ي': 'y', 'ى': 'a', 'ئ': 'e', 'ؤ': 'o', 'ء': '' };
export function slugify(name) {
  const s = String(name || '').replace(/[\u064B-\u0652]/g, '').replace(/[\u0621-\u064A]/g, (ch) => AR[ch] ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return s.length >= 3 ? s : 'biz-' + randomString(5);
}

// ── Input normalisation ─────────────────────────────────────
export function toLatinDigits(s) {
  return String(s ?? '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d));
}
// Syrian-first phone normalisation to E.164. Returns '' if clearly invalid.
export function normalizePhone(raw) {
  let s = toLatinDigits(raw).replace(/[^\d+]/g, '');
  if (!s) return '';
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('+')) return /^\+\d{8,15}$/.test(s) ? s : '';
  if (/^09\d{8}$/.test(s)) return '+963' + s.slice(1);   // 09xx xxx xxx
  if (/^9\d{8}$/.test(s)) return '+963' + s;              // 9xx xxx xxx
  if (/^963\d{9}$/.test(s)) return '+' + s;
  if (/^\d{8,15}$/.test(s)) return '+' + s;
  return '';
}
export function parseAmount(raw) {
  const n = Number(toLatinDigits(raw).replace(/[,،\s]/g, ''));
  return Number.isFinite(n) && n >= 0 ? round2(n) : NaN;
}
export const validEmail = (e) => !e || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(e).trim());
export const round2 = (n) => Math.round(n * 100) / 100;
export const clampStr = (s, n = 120) => String(s ?? '').trim().slice(0, n);
