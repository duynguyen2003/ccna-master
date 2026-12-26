import { cacheKeys, clearCache, readCache, writeCache } from './offlineCache';

beforeEach(() => {
  window.localStorage.clear();
  jest.restoreAllMocks();
});

test('stores data with its save time and reads it back', () => {
  writeCache(cacheKeys.learningPath(7), { courses: [{ id: 'ITN' }] });
  const entry = readCache(cacheKeys.learningPath(7));
  expect(entry.data).toEqual({ courses: [{ id: 'ITN' }] });
  expect(typeof entry.savedAt).toBe('number');
  expect(readCache(cacheKeys.learningPath(8))).toBeNull();
});

test('drops entries older than seven days', () => {
  const now = Date.now();
  jest.spyOn(Date, 'now').mockReturnValue(now - 8 * 24 * 60 * 60 * 1000);
  writeCache(cacheKeys.courses(null), [{ id: 'ITN' }]);
  Date.now.mockReturnValue(now);
  expect(readCache(cacheKeys.courses(null))).toBeNull();
});

test('ignores corrupt entries', () => {
  window.localStorage.setItem('nm-cache:v1:courses:guest', '{not json');
  expect(readCache(cacheKeys.courses(null))).toBeNull();
});

test('clearCache removes only cached course data', () => {
  writeCache(cacheKeys.courses(1), [{ id: 'ITN' }]);
  writeCache(cacheKeys.learningPath(1), { courses: [] });
  window.localStorage.setItem('netmaster-theme', 'dark');
  clearCache();
  expect(readCache(cacheKeys.courses(1))).toBeNull();
  expect(readCache(cacheKeys.learningPath(1))).toBeNull();
  expect(window.localStorage.getItem('netmaster-theme')).toBe('dark');
});
