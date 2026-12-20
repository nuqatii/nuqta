// Visit and sign-up counting for the public pages only (home, sign-up, onboarding).
// Uses GoatCounter: free, no cookies, no personal data. Off until GOATCOUNTER_CODE is filled.
// Never loaded on customers' cards (rewards.html) or inside the business app.
//
// Set up once: make a free account at goatcounter.com, pick the code "nuqatii",
// then write it below and upload this file. Your stats are at https://<code>.goatcounter.com
const GOATCOUNTER_CODE = '';

let loading = null;
function load() {
  if (!GOATCOUNTER_CODE || loading) return loading;
  // Don't count the test site or the in-browser demo as real visits.
  if (/^test\./.test(location.hostname) || /[?&]mode=demo/.test(location.search)) return null;
  window.goatcounter = { allow_local: false };
  loading = new Promise((resolve) => {
    const s = document.createElement('script');
    s.async = true;
    s.src = 'https://gc.zgo.at/count.js';
    s.dataset.goatcounter = `https://${GOATCOUNTER_CODE}.goatcounter.com/count`;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
  return loading;
}

// Counts this page visit. GoatCounter counts it by itself once its script loads.
export function trackPage() { load(); }

// Counts a step in the sign-up path, e.g. track('signup-account-created').
// Shows in GoatCounter as an event with that name.
export async function track(name) {
  const ok = await load();
  if (!ok) return;
  try { window.goatcounter?.count?.({ path: name, title: name, event: true }); } catch { /* never break the page */ }
}

// Counts clicks on links marked data-track="name".
export function trackClicks(rootEl) {
  rootEl.querySelectorAll('[data-track]').forEach((el) => el.addEventListener('click', () => track(el.dataset.track)));
}
