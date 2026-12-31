// Browser drafts belong to one tab and one unchanged paper. Never use a
// shared origin-wide storage key, a URL, or a drawing-history row for these.
export function tabDraft(sheetId, author, revision) {
  // Another window can advance the paper while this tab has unsent work.
  // Opening a newer revision (even as the same artist) never acknowledges it.
  const key = 'sheet:v3:' + sheetId + ':' + author + ':' + revision;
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

// Older drafts stay in the tab that made them. Only offer one artist's own
// records, and never try to rebase paths or edit targets onto a new revision.
export function earlierVersions(sheetId, author, revision) {
  const prefix = 'sheet:v3:' + sheetId + ':' + author + ':';
  const versions = [];
  try {
    const storage = window.sessionStorage;
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const n = Number(key.slice(prefix.length));
      if (Number.isSafeInteger(n) && n >= 0 && n < revision) versions.push(n);
    }
  } catch { /* disabled browser storage */ }
  return versions.sort((a,b) => b - a);
}

// A native POST navigates away. Its successful 303 supplies this one-time
// receipt as a fragment. No other window or failed POST can retire the draft.
export function acknowledgeDraft(sheetId, revision, receipt) {
  if (!receipt) return;
  for (const n of earlierVersions(sheetId,'xiaolong',revision)) {
    const draft = tabDraft(sheetId,'xiaolong',n);
    if (draft.load()?.receipt === receipt) {
      draft.clear();
      return;
    }
  }
}
