import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { upgradeLegacyLocation } from './components/routing/legacyRoutes';
import { AuthProvider } from './context/AuthContext';
import { GoogleOAuthProvider } from '@react-oauth/google';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_URL } from './services/Api';

// Máy chủ Render gói miễn phí ngủ sau ~15 phút không có truy cập. Gửi một yêu
// cầu nhẹ ngay khi app khởi động để máy chủ (và kết nối DB) bắt đầu thức dậy
// song song với lúc trình duyệt tải các phần JS của trang, thay vì chờ tới khi
// trang gọi API. no-cors: không cần đọc kết quả, không phát sinh preflight.
if (/^https:\/\//.test(API_URL) && typeof fetch === 'function') {
  fetch(`${API_URL}/health/ready`, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
}

// Suppress benign cross-origin "Script error." (usually from YouTube ad-blockers)
// from triggering the big red Webpack Dev Server error overlay.
window.addEventListener('error', (e) => {
  if (e.message === 'Script error.') {
    e.stopImmediatePropagation();
  }
});

const queryClient = new QueryClient();

const root = ReactDOM.createRoot(document.getElementById('root'));
upgradeLegacyLocation();
root.render(
  <React.StrictMode>
    <GoogleOAuthProvider
      clientId={process.env.REACT_APP_GOOGLE_CLIENT_ID || 'google-client-id-placeholder'}
    >
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <App />
        </AuthProvider>
      </QueryClientProvider>
    </GoogleOAuthProvider>
  </React.StrictMode>
);
