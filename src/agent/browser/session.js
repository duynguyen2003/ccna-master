// Per-tab assistant state that must not outlive the signed-in account (T-AUTH-06).
export const PENDING_PREFIX = 'ccna.ai.pending.v1:';

export const pendingKey = (userId, attemptId) =>
  `${PENDING_PREFIX}${encodeURIComponent(userId)}:${encodeURIComponent(attemptId)}`;

// Called on logout and when the session ends, so the next account in this tab finds no
// request ids or attempt ids of the previous one.
export function clearAssistantSession(storage) {
  try {
    const target = storage === undefined ? window.sessionStorage : storage;
    if (!target) return;
    const keys = [];
    for (let index = 0; index < target.length; index++) {
      const key = target.key(index);
      if (key?.startsWith(PENDING_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => target.removeItem(key));
  } catch {
    // Storage can be disabled in private browsing.
  }
}
