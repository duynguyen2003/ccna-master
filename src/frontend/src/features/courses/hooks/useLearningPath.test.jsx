import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLearningPath } from './useLearningPath';
import { api } from '../../../services/Api';
import { cacheKeys, readCache, writeCache } from '../../../services/offlineCache';

jest.mock('../../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 42 },
    token: 'synthetic',
    isAuthenticated: true,
    loading: false,
  }),
}));
jest.mock('../../../services/Api', () => ({ api: { getLearningPath: jest.fn() } }));

const path = (title) => ({
  currentCourseId: 'ITN',
  stats: { streakDays: 1, xp: 10, badges: 0, overallProgress: 5 },
  courses: [{ id: 'ITN', code: 'ITN', title, status: 'current', canAccess: true, modules: [] }],
});

const wrapper = ({ children }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
);

beforeEach(() => window.localStorage.clear());

test('renders the cached learning path while the server answers, then replaces it', async () => {
  // Bản sao từ lần mở trước, cũ hơn staleTime nên phải tải lại ngay.
  const now = Date.now();
  const spy = jest.spyOn(Date, 'now').mockReturnValue(now - 5 * 60_000);
  writeCache(cacheKeys.learningPath(42), path('Bản lưu trước'));
  spy.mockRestore();
  let resolve;
  api.getLearningPath.mockReturnValue(new Promise((done) => (resolve = done)));

  const { result } = renderHook(() => useLearningPath(), { wrapper });
  expect(result.current.isLoading).toBe(false);
  expect(result.current.courses[0].title).toBe('Bản lưu trước');
  await waitFor(() => expect(api.getLearningPath).toHaveBeenCalled());

  resolve(path('Bản mới'));
  await waitFor(() => expect(result.current.courses[0].title).toBe('Bản mới'));
  expect(readCache(cacheKeys.learningPath(42)).data.courses[0].title).toBe('Bản mới');
});

test('loads normally when nothing is cached', async () => {
  api.getLearningPath.mockResolvedValue(path('Từ máy chủ'));
  const { result } = renderHook(() => useLearningPath(), { wrapper });
  expect(result.current.isLoading).toBe(true);
  await waitFor(() => expect(result.current.courses[0].title).toBe('Từ máy chủ'));
});
