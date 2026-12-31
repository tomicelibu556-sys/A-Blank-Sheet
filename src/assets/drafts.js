// Browser drafts belong to one tab and one unchanged paper. Never use a
// shared origin-wide storage key, a URL, or a drawing-history row for these.
export function tabDraft(sheetId, author, revision) {
  const paper = 'sheet:v3:' + sheetId + ':';
  const key = paper + author + ':' + revision;
  try {
    // A new revision means a confirmed handoff or paper expansion. Only
    // retire older versions, including when navigating backwards in history.
    const storage = window.sessionStorage;
    for (let i = storage.length-1; i >= 0; i--) {
      const old = storage.key(i);
      if (old.startsWith(paper) && +old.split(':').at(-1) < +revision) storage.removeItem(old);
    }
  } catch { /* disabled browser storage */ }
  return {
    load() {
      try { return JSON.parse(window.sessionStorage.getItem(key)) ?? undefined; }
      catch { return undefined; }
    },
    save(value) {
      try {
        window.sessionStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch { return false; }
    },
    clear() {
      try { window.sessionStorage.removeItem(key); }
      catch { /* disabled browser storage */ }
    },
  };
}
