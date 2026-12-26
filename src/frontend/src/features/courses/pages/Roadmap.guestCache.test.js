import { fetchGuestCourses } from './Roadmap';
import { api } from '../../../services/Api';
import { cacheKeys, readCache, writeCache } from '../../../services/offlineCache';

jest.mock('../../../services/Api', () => ({ api: { getCourses: jest.fn() } }));
jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }));
jest.mock('../utils/learningPathMotion', () => ({}));

const raw = (title) => [
  { id: 'ITN', code: 'ITN', title, modules: [] },
  { id: 'SRW', code: 'SRW', title: 'Switching', modules: [] },
];

beforeEach(() => window.localStorage.clear());

test('saves the guest course list and locks every course after the first', async () => {
  api.getCourses.mockResolvedValue(raw('Từ máy chủ'));
  const courses = await fetchGuestCourses();
  expect(courses.map((course) => course.status)).toEqual(['current', 'locked']);
  expect(readCache(cacheKeys.courses(null)).data[0].title).toBe('Từ máy chủ');
});

test('keeps the cached guest roadmap when the API falls back to an empty list', async () => {
  writeCache(cacheKeys.courses(null), raw('Bản lưu trước'));
  api.getCourses.mockResolvedValue([]);
  const courses = await fetchGuestCourses();
  expect(courses).toHaveLength(2);
  expect(courses[0].title).toBe('Bản lưu trước');
  expect(readCache(cacheKeys.courses(null)).data[0].title).toBe('Bản lưu trước');
});

test('returns an empty roadmap when there is neither data nor a cached copy', async () => {
  api.getCourses.mockResolvedValue([]);
  expect(await fetchGuestCourses()).toEqual([]);
});
