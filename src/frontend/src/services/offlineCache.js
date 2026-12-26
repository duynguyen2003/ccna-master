// Bản sao gần nhất của dữ liệu khóa học, lưu trong localStorage để trang hiện
// ngay khi mở lại, kể cả lúc máy chủ Render còn đang khởi động. Dữ liệu từ
// máy chủ luôn được tải lại ngay sau đó và ghi đè bản sao này.

const PREFIX = 'nm-cache:v1:';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const storage = () => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
};

export const cacheKeys = {
  learningPath: (userId) => `learning-path:${userId}`,
  courses: (userId) => `courses:${userId ?? 'guest'}`,
};

/** Trả về { data, savedAt } hoặc null nếu không có / quá cũ / hỏng. */
export const readCache = (key) => {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry.savedAt !== 'number' || entry.data === undefined) return null;
    if (Date.now() - entry.savedAt > MAX_AGE_MS) {
      store.removeItem(PREFIX + key);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
};

export const writeCache = (key, data) => {
  const store = storage();
  if (!store || data === undefined || data === null) return;
  try {
    store.setItem(PREFIX + key, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // Hết dung lượng hoặc bị chặn: bỏ qua, trang vẫn tải từ máy chủ như cũ.
  }
};

/** Xóa toàn bộ bản sao (gọi khi đăng xuất để không lộ tiến độ cho người sau). */
export const clearCache = () => {
  const store = storage();
  if (!store) return;
  try {
    const keys = [];
    for (let index = 0; index < store.length; index += 1) {
      const key = store.key(index);
      if (key && key.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach((key) => store.removeItem(key));
  } catch {
    // ignore
  }
};
