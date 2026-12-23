// Storage may be blocked (private mode, embedded page): the game works without it.
const PREFIX = 'winigolf:';
const attempt = <T>(run: () => T): T | null => { try { return run(); } catch { return null; } };

export const store = {
  get: (key: string) => attempt(() => localStorage.getItem(PREFIX + key)),
  set: (key: string, value: string) => { attempt(() => localStorage.setItem(PREFIX + key, value)); },
  session: (key: string) => attempt(() => sessionStorage.getItem(PREFIX + key)),
  setSession: (key: string, value: string) => { attempt(() => sessionStorage.setItem(PREFIX + key, value)); },
};
