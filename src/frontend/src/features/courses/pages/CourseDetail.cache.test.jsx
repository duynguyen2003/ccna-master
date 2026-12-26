import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import CourseDetail from './CourseDetail';
import { api } from '../../../services/Api';
import { cacheKeys, readCache, writeCache } from '../../../services/offlineCache';

jest.mock('react-router-dom', () => ({
  useParams: () => ({ courseId: 'ITN' }),
  useNavigate: () => jest.fn(),
  useSearchParams: () => [new URLSearchParams()],
  Link: ({ to, children, ...props }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
jest.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({ token: null, isAuthenticated: false, user: null }),
}));
jest.mock('../../../services/Api', () => ({ api: { getCourses: jest.fn() } }));

const course = (title) => ({
  id: 'ITN',
  code: 'ITN',
  title,
  canAccess: true,
  modules: [{ id: 'm1', title: 'Chương 1', status: 'active', canAccess: true, lessons: [] }],
});

beforeEach(() => {
  window.scrollTo = jest.fn();
  window.localStorage.clear();
});

test('shows the cached course at once, then the fresh copy from the server', async () => {
  writeCache(cacheKeys.courses(null), [course('Bản lưu trước')]);
  let resolve;
  api.getCourses.mockReturnValue(new Promise((done) => (resolve = done)));

  render(<CourseDetail />);
  expect(screen.getAllByText('Bản lưu trước').length).toBeGreaterThan(0);

  resolve([course('Bản mới')]);
  await waitFor(() => expect(screen.getAllByText('Bản mới').length).toBeGreaterThan(0));
  expect(readCache(cacheKeys.courses(null)).data[0].title).toBe('Bản mới');
});

test('keeps the cached course when the server is unreachable', async () => {
  writeCache(cacheKeys.courses(null), [course('Bản lưu trước')]);
  api.getCourses.mockResolvedValue([]);

  render(<CourseDetail />);
  await waitFor(() => expect(api.getCourses).toHaveBeenCalled());
  expect(screen.getAllByText('Bản lưu trước').length).toBeGreaterThan(0);
  expect(readCache(cacheKeys.courses(null)).data[0].title).toBe('Bản lưu trước');
});
