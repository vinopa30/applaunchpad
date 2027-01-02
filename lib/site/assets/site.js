// Counts a visit and a press of a store button. No cookie, no id, nothing about the reader: the message
// holds only the two words below.
(() => {
  const stores = document.documentElement.dataset.stores.split(' ').filter(Boolean);
  const send = (message) => navigator.sendBeacon && navigator.sendBeacon('/api/count', JSON.stringify(message));
  const [entry] = performance.getEntriesByType('navigation');
  // a page opened from another page of this site, a reload and "back" are the same visit
  const inside = document.referrer !== '' && new URL(document.referrer).origin === location.origin;
  if (!inside && (!entry || entry.type === 'navigate')) send({ what: 'visit', stores });
  for (const link of document.querySelectorAll('a[data-store]')) {
    link.addEventListener('click', () => send({ what: 'store', stores: [link.dataset.store] }));
  }
})();
