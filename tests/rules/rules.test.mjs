// Firestore security-rules tests. Requires Java + the Firebase emulator:
//   npm install && npm run test:rules
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, writeBatch, increment, query, where, collectionGroup } from 'firebase/firestore';

let env;
const JOE = 'joe', OTHER = 'karim', CASHIER = 'lina', MKT = 'sara', ADMIN = 'admin';
const BID = 'joespizza01', OBID = 'urban01', TOKEN = 'cardTokenMaya0123456789ab', CID = 'cust_maya';

before(async () => {
  env = await initializeTestEnvironment({ projectId: 'nuqta-rules', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 } });
});
after(async () => env?.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (c) => {
    const db = c.firestore(); const b = writeBatch(db);
    const biz = (owner, status = 'active', trialEndsAt = Date.now() + 10 * 86400000) => ({ name: 'B', slug: 's', ownerUid: owner, status, plan: 'trial', trialEndsAt, paidUntil: null, createdAt: Date.now(), memberSeq: 1, program: { type: 'points', per: 10, earn: 1, welcomeBonus: 50 }, tiers: [] });
    b.set(doc(db, 'platformAdmins', ADMIN), { at: 1 });
    b.set(doc(db, 'platform/settings'), { signupsOpen: true });
    b.set(doc(db, 'businesses', BID), biz(JOE));
    b.set(doc(db, 'businesses', OBID), biz(OTHER));
    b.set(doc(db, 'businesses', 'expired01'), biz('x', 'active', Date.now() - 10 * 86400000));
    b.set(doc(db, 'businesses/expired01/members/' + CASHIER), { uid: CASHIER, role: 'staff', businessId: 'expired01' });
    b.set(doc(db, 'businesses/expired01/customers/c1'), { firstName: 'A', phone: '+9639', points: 0, lifetimePoints: 0, cardToken: 'expTok0123456789abcdefgh', businessId: 'expired01' });
    b.set(doc(db, 'stats', BID), { statCustomers: 1, statRevenue: 1000 });
    for (const [uid, role] of [[JOE, 'owner'], [CASHIER, 'staff'], [MKT, 'marketing']]) b.set(doc(db, `businesses/${BID}/members/${uid}`), { uid, role, businessId: BID });
    b.set(doc(db, `businesses/${OBID}/members/${OTHER}`), { uid: OTHER, role: 'owner', businessId: OBID });
    b.set(doc(db, `businesses/${BID}/customers/${CID}`), { firstName: 'Maya', phone: '+963944123456', points: 600, lifetimePoints: 600, cardToken: TOKEN, businessId: BID });
    b.set(doc(db, `businesses/${BID}/rewards/rw1`), { name: 'Dessert', cost: 500, active: true, redeemedCount: 0 });
    b.set(doc(db, `businesses/${BID}/activity/a1`), { customerId: CID, type: 'purchase', points: 60, staffUid: CASHIER, at: 1 });
    b.set(doc(db, `cards/${TOKEN}`), { businessId: BID, customerId: CID, points: 600 });
    await b.commit();
  });
});
const as = (uid, email) => env.authenticatedContext(uid, { email: email || `${uid}@x.test`, firebase: { sign_in_provider: 'password' } }).firestore();
const anon = () => env.unauthenticatedContext().firestore();

test('another business owner cannot read or write our customers', async () => {
  const db = as(OTHER);
  await assertFails(getDoc(doc(db, `businesses/${BID}/customers/${CID}`)));
  await assertFails(getDocs(collection(db, `businesses/${BID}/customers`)));
  await assertFails(updateDoc(doc(db, `businesses/${BID}/customers/${CID}`), { points: 99999 }));
  await assertFails(getDoc(doc(db, `stats/${BID}`)));
});
test('the public sees branding, rewards and a card by token — nothing else', async () => {
  const db = anon();
  await assertSucceeds(getDoc(doc(db, `businesses/${BID}`)));
  await assertSucceeds(getDocs(collection(db, `businesses/${BID}/rewards`)));
  await assertSucceeds(getDoc(doc(db, `cards/${TOKEN}`)));
  await assertFails(getDocs(collection(db, 'cards')));
  await assertFails(getDoc(doc(db, `businesses/${BID}/customers/${CID}`)));
  await assertFails(getDoc(doc(db, `stats/${BID}`)));
  await assertFails(updateDoc(doc(db, `businesses/${BID}`), { name: 'Hacked' }));
  await assertSucceeds(updateDoc(doc(db, `businesses/${BID}`), { memberSeq: 2 }));
  await assertFails(updateDoc(doc(db, `businesses/${BID}`), { memberSeq: 50 }));
});
test('cashier adds points but cannot manage rewards, team or settings', async () => {
  const db = as(CASHIER);
  await assertSucceeds(updateDoc(doc(db, `businesses/${BID}/customers/${CID}`), { points: 660, lifetimePoints: 660, visits: 1 }));
  await assertFails(updateDoc(doc(db, `businesses/${BID}/customers/${CID}`), { businessId: OBID }));
  await assertFails(setDoc(doc(db, `businesses/${BID}/rewards/rw2`), { name: 'Free everything', cost: 1, active: true }));
  await assertFails(setDoc(doc(db, `businesses/${BID}/members/hacker`), { uid: 'hacker', role: 'owner', businessId: BID }));
  await assertFails(updateDoc(doc(db, `businesses/${BID}`), { name: 'X' }));
});
test('ledger entries are immutable; marketing cannot read them', async () => {
  await assertFails(updateDoc(doc(as(JOE), `businesses/${BID}/activity/a1`), { points: 9999 }));
  await assertFails(deleteDoc(doc(as(JOE), `businesses/${BID}/activity/a1`)));
  await assertFails(getDoc(doc(as(MKT), `businesses/${BID}/activity/a1`)));
});
test('reward codes: valid request accepted, forged ones rejected, single use enforced', async () => {
  const red = { customerId: CID, cardToken: TOKEN, rewardId: 'rw1', rewardName: 'Dessert', cost: 500, status: 'pending', source: 'customer', createdAt: Date.now(), expiresAt: Date.now() + 3600e3 };
  await assertSucceeds(setDoc(doc(anon(), `businesses/${BID}/redemptions/R-AAAAAA`), red));
  await assertFails(setDoc(doc(anon(), `businesses/${BID}/redemptions/R-BBBBBB`), { ...red, cost: 1 }));
  await assertFails(setDoc(doc(anon(), `businesses/${BID}/redemptions/R-CCCCCC`), { ...red, status: 'redeemed' }));
  const db = as(CASHIER);
  await assertSucceeds(setDoc(doc(db, `businesses/${BID}/redemptions/R-AAAAAA`), { ...red, status: 'redeemed', staffUid: CASHIER, redeemedAt: Date.now() }));
  await assertFails(setDoc(doc(db, `businesses/${BID}/redemptions/R-AAAAAA`), { ...red, status: 'redeemed', staffUid: CASHIER, redeemedAt: Date.now() + 1 }));
});
test('public join: one customer per phone', async () => {
  const join = (phone, cid, token) => {
    const db = anon(); const b = writeBatch(db);
    b.set(doc(db, `businesses/${BID}/customers/${cid}`), { firstName: 'L', phone, businessId: BID, points: 50, lifetimePoints: 50, visits: 0, spend: 0, redeemedCount: 0, lastVisitAt: null, cardToken: token, source: 'qr' });
    b.set(doc(db, `businesses/${BID}/phones/${phone}`), { at: 1 });
    b.set(doc(db, `cards/${token}`), { businessId: BID, customerId: cid, points: 50 });
    b.set(doc(db, `businesses/${BID}/activity/j-${cid}`), { customerId: cid, type: 'join', points: 50, staffUid: null, at: 1 });
    b.set(doc(db, `cards/${token}/activity/j-${cid}`), { type: 'join', points: 50, at: 1 });
    b.update(doc(db, `businesses/${BID}`), { memberSeq: 2 });
    b.set(doc(db, `stats/${BID}`), { statCustomers: increment(1) }, { merge: true });
    return b.commit();
  };
  await assertSucceeds(join('+963955000111', 'cidNew000000000001', 'tokNew0000000000000000001'));
  await assertFails(join('+963955000111', 'cidNew000000000002', 'tokNew0000000000000000002'));
});
test('a forged join with free points is rejected', async () => {
  const db = anon();
  await assertFails(setDoc(doc(db, `businesses/${BID}/customers/rich`), { firstName: 'R', phone: '+9639', businessId: BID, points: 100000, lifetimePoints: 100000, visits: 0, spend: 0, redeemedCount: 0, lastVisitAt: null, cardToken: 'x'.repeat(24), source: 'qr' }));
});
test('platform admin lists businesses; owners cannot', async () => {
  await assertSucceeds(getDocs(collection(as(ADMIN), 'businesses')));
  await assertFails(getDocs(collection(as(JOE), 'businesses')));
  await assertSucceeds(updateDoc(doc(as(ADMIN), `businesses/${BID}`), { status: 'suspended' }));
  await assertFails(getDoc(doc(as(ADMIN), `businesses/${BID}/customers/${CID}`)));
});
test('memberships are discoverable only by their own user', async () => {
  await assertSucceeds(getDocs(query(collectionGroup(as(CASHIER), 'members'), where('uid', '==', CASHIER))));
  await assertFails(getDocs(query(collectionGroup(as(CASHIER), 'members'), where('uid', '==', JOE))));
});

test('an expired business cannot add points; owners cannot extend their own trial; admin can', async () => {
  await assertFails(updateDoc(doc(as(CASHIER), 'businesses/expired01/customers/c1'), { points: 100, lifetimePoints: 100 }));
  await assertFails(updateDoc(doc(as(JOE), `businesses/${BID}`), { trialEndsAt: Date.now() + 999 * 86400000 }));
  await assertFails(updateDoc(doc(as(JOE), `businesses/${BID}`), { paidUntil: Date.now() + 999 * 86400000 }));
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'businesses/expired01'), { paidUntil: Date.now() + 30 * 86400000, plan: 'starter' }));
  await assertSucceeds(updateDoc(doc(as(CASHIER), 'businesses/expired01/customers/c1'), { points: 100, lifetimePoints: 100 }));
});
test('a new business must start on a normal trial', async () => {
  const mk = (data) => setDoc(doc(as('newowner'), 'businesses/newbiz'), { name: 'N', ownerUid: 'newowner', status: 'active', plan: 'trial', memberSeq: 0, paidUntil: null, trialEndsAt: Date.now() + 30 * 86400000, ...data });
  await assertFails(mk({ trialEndsAt: Date.now() + 400 * 86400000 }));
  await assertFails(mk({ paidUntil: Date.now() + 400 * 86400000 }));
  await assertSucceeds(mk({}));
});

test('a customer can request deletion only for their own card; only the owner reads requests', async () => {
  await assertSucceeds(setDoc(doc(anon(), `businesses/${BID}/deletionRequests/${CID}`), { cardToken: TOKEN, memberNumber: '100001', at: Date.now() }));
  await assertFails(setDoc(doc(anon(), `businesses/${BID}/deletionRequests/someoneElse`), { cardToken: TOKEN, memberNumber: '100001', at: Date.now() }));
  await assertFails(getDocs(collection(as(CASHIER), `businesses/${BID}/deletionRequests`)));
  await assertSucceeds(getDocs(collection(as(JOE), `businesses/${BID}/deletionRequests`)));
});

test('platform admin: reads owner contacts, keeps private notes, lists all payments', async () => {
  await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), `businesses/${BID}/private/settings`), { ownerEmail: 'joe@x.test', ownerPhone: '+963944000111' }));
  await assertSucceeds(getDoc(doc(as(ADMIN), `businesses/${BID}/private/settings`)));
  await assertFails(getDoc(doc(as(CASHIER), `businesses/${BID}/private/settings`)));
  await assertSucceeds(updateDoc(doc(as(ADMIN), `businesses/${BID}/private/settings`), { ownerPhone: '+963944000999' }));
  await assertFails(updateDoc(doc(as(ADMIN), `businesses/${BID}/private/settings`), { ownerEmail: 'evil@x.test' }));
  await assertSucceeds(setDoc(doc(as(ADMIN), 'adminNotes', BID), { text: 'hi' }));
  await assertFails(getDoc(doc(as(JOE), 'adminNotes', BID)));
  await assertSucceeds(getDocs(collectionGroup(as(ADMIN), 'payments')));
  await assertFails(getDocs(collectionGroup(as(JOE), 'payments')));
});

test('online ordering: only when both switches are on; customers cancel only new orders; staff move them', async () => {
  const order = { businessId: BID, customerId: CID, cardToken: TOKEN, code: 'K7P', items: [{ id: 'm1', qty: 1, price: 100 }], total: 100, status: 'new', createdAt: 1, updatedAt: 1 };
  await assertFails(setDoc(doc(anon(), `businesses/${BID}/orders/o1`), order));          // switches off
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(), 'platform/settings'), { signupsOpen: true, features: { ordering: true } });
    await updateDoc(doc(c.firestore(), 'businesses', BID), { features: { ordering: true } });
  });
  await assertSucceeds(setDoc(doc(anon(), `businesses/${BID}/orders/o1`), order));
  await assertFails(setDoc(doc(anon(), `businesses/${BID}/orders/o2`), { ...order, customerId: 'someone_else' }));
  await assertFails(getDoc(doc(anon(), `businesses/${BID}/orders/o1`)));
  await assertSucceeds(getDoc(doc(as(CASHIER), `businesses/${BID}/orders/o1`)));
  await assertSucceeds(updateDoc(doc(as(CASHIER), `businesses/${BID}/orders/o1`), { status: 'accepted', updatedAt: 2 }));
  await assertFails(updateDoc(doc(anon(), `businesses/${BID}/orders/o1`), { status: 'cancelled', updatedAt: 3 }));   // already started
  await assertFails(updateDoc(doc(as(MKT), `businesses/${BID}/orders/o1`), { status: 'ready', updatedAt: 3 }));
  await assertSucceeds(setDoc(doc(as(JOE), `businesses/${BID}/menu/m1`), { name: 'Tea', price: 100 }));
  await assertFails(setDoc(doc(as(CASHIER), `businesses/${BID}/menu/m2`), { name: 'Tea', price: 1 }));
  await assertSucceeds(getDoc(doc(anon(), `businesses/${BID}/menu/m1`)));
});

// ── Bring a friend ─────────────────────────────────────────────────────
test('bring a friend: a cardholder sets their invite code once, and cannot take someone else\'s', async () => {
  const db = anon();
  const make = (code) => { const b = writeBatch(db);
    b.set(doc(db, `businesses/${BID}/refCodes/${code}`), { at: 1 });
    b.update(doc(db, `cards/${TOKEN}`), { refCode: code });
    b.update(doc(db, `businesses/${BID}/customers/${CID}`), { refCode: code });
    return b.commit(); };
  await assertSucceeds(make('ABCD2345'));
  await assertFails(make('ABCD2346'));   // only once
  await assertFails(setDoc(doc(db, `businesses/${BID}/refCodes/bad`), { at: 1 }));
  await assertFails(setDoc(doc(db, `businesses/${BID}/refCodes/ZZZZ2345`), { at: 1, owner: 'x' }));
});
test('bring a friend: an existing code cannot be copied onto another card', async () => {
  await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), `businesses/${BID}/refCodes/TAKEN234`), { at: 1 }); });
  await assertFails(updateDoc(doc(anon(), `cards/${TOKEN}`), { refCode: 'TAKEN234' }));
});
test('bring a friend: a referred join is pending and earns nothing; forged referral fields are rejected', async () => {
  await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), `businesses/${BID}/refCodes/REAL2345`), { at: 1 }); });
  const join = (phone, cid, token, extra, seq = 3) => {
    const db = anon(); const b = writeBatch(db);
    b.set(doc(db, `businesses/${BID}/customers/${cid}`), { firstName: 'F', phone, businessId: BID, points: 50, lifetimePoints: 50, visits: 0, spend: 0, redeemedCount: 0, lastVisitAt: null, cardToken: token, source: 'qr', ...extra });
    b.set(doc(db, `businesses/${BID}/phones/${phone}`), { at: 1 });
    b.set(doc(db, `cards/${token}`), { businessId: BID, customerId: cid, points: 50, refWelcome: 1 });
    b.update(doc(db, `businesses/${BID}`), { memberSeq: seq });
    b.set(doc(db, `stats/${BID}`), { statCustomers: increment(1) }, { merge: true });
    return b.commit();
  };
  await assertSucceeds(join('+963955000201', 'cidRef00000000001', 'tokRef0000000000000000001', { referredBy: 'REAL2345', refStatus: 'pending' }, 2));
  await assertFails(join('+963955000202', 'cidRef00000000002', 'tokRef0000000000000000002', { referredBy: 'FAKE2345', refStatus: 'pending' }));
  await assertFails(join('+963955000203', 'cidRef00000000003', 'tokRef0000000000000000003', { referredBy: 'REAL2345', refStatus: 'done' }));
  await assertFails(join('+963955000204', 'cidRef00000000004', 'tokRef0000000000000000004', { refBanked: 40 }));
  await assertFails(join('+963955000205', 'cidRef00000000005', 'tokRef0000000000000000005', { refCode: 'REAL2345' }));
});
test('bring a friend: staff can record the referral on the first paid visit', async () => {
  await assertSucceeds(updateDoc(doc(as(CASHIER), `businesses/${BID}/customers/${CID}`), { points: 610, lifetimePoints: 610, refCount: 1, refMonth: '2026-12', refMonthCount: 1, refBanked: 0 }));
  await assertFails(updateDoc(doc(anon(), `businesses/${BID}/customers/${CID}`), { refBanked: 5 }));
});
