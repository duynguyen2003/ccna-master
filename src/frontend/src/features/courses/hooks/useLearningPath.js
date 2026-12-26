import { useState, useEffect, useRef, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../../../context/AuthContext';
import { api } from '../../../services/Api';
import { normalizeLearningPath } from '../utils/learningPathAdapter';
import { cacheKeys, readCache, writeCache } from '../../../services/offlineCache';

export const learningKeys = {
  all: ['learning'],
  path: (userId) => ['learning-path', userId],
  courses: (userId) => ['courses', userId ?? 'guest'],
  progress: (userId) => ['user-progress', userId],
  profile: (userId) => ['profile', userId],
};

const COLD_START_THRESHOLD_MS = 4000;

export const useLearningPath = () => {
  const { user, token, isAuthenticated, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const [isColdStarting, setIsColdStarting] = useState(false);
  const prevUserIdRef = useRef(user?.id);

  // Quản lý dọn cache khi chuyển user hoặc logout
  useEffect(() => {
    const prevUserId = prevUserIdRef.current;
    if (prevUserId && prevUserId !== user?.id) {
      queryClient.cancelQueries({ queryKey: learningKeys.path(prevUserId) });
      queryClient.removeQueries({ queryKey: learningKeys.path(prevUserId) });
      queryClient.removeQueries({ queryKey: learningKeys.progress(prevUserId) });
    }
    prevUserIdRef.current = user?.id;
  }, [user?.id, queryClient]);

  // Bản sao lần tải trước giúp lộ trình hiện ngay, kể cả khi máy chủ còn ngủ.
  // initialDataUpdatedAt giữ đúng tuổi của bản sao nên React Query vẫn tải lại
  // từ máy chủ ngay khi trang mở. Khóa cache gắn với user nên không lẫn tài khoản.
  const cached = useMemo(
    () => (user?.id ? readCache(cacheKeys.learningPath(user.id)) : null),
    [user?.id]
  );

  const query = useQuery({
    queryKey: learningKeys.path(user?.id),
    queryFn: async ({ signal }) => {
      const data = await api.getLearningPath(token, { signal });
      if (user?.id && data) writeCache(cacheKeys.learningPath(user.id), data);
      return normalizeLearningPath(data);
    },
    initialData: cached ? () => normalizeLearningPath(cached.data) : undefined,
    initialDataUpdatedAt: cached?.savedAt,
    enabled: !authLoading && isAuthenticated && Boolean(token),
    staleTime: 30_000,
    gcTime: 5 * 60_000,
    retry: (failureCount, error) => {
      // 401, 403, 404, 400 không retry
      if (error?.status && error.status < 500) return false;
      return failureCount < 2;
    },
  });

  // Theo dõi Render cold start (> 4s khi đang fetch)
  useEffect(() => {
    let timer = null;
    // Cũng báo khi đang hiện bản sao cũ mà máy chủ trả lời chậm (cold start).
    if (query.isLoading || query.isFetching) {
      timer = setTimeout(() => {
        setIsColdStarting(true);
      }, COLD_START_THRESHOLD_MS);
    } else {
      setIsColdStarting(false);
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [query.isLoading, query.isFetching, query.data]);

  return {
    learningPath: query.data || null,
    courses: query.data?.courses || [],
    stats: query.data?.stats || { streakDays: 0, xp: 0, badges: 0, overallProgress: 0 },
    currentCourseId: query.data?.currentCourseId || null,
    isLoading: query.isLoading,
    isPending: query.isPending,
    isFetching: query.isFetching,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
    isColdStarting,
    isAuthenticated,
    authLoading,
  };
};

export default useLearningPath;
