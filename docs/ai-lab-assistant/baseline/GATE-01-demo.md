# GATE-01 · Báo cáo demo nội bộ (cổng G1)

Ngày chạy: 13/12/2026. Người chạy: Claude (tự động bằng Playwright trên trình duyệt Chromium thật).
Đề xuất: **qua G1**, kèm 4 việc nhỏ ghi ở mục 4. Quyết định cuối cùng thuộc về chủ dự án.

**Quyết định 27/12/2026:** chủ dự án duyệt qua G1. BE-07 không còn bị chặn bởi GATE-01.

## 1. Môi trường demo

Chạy toàn bộ trên máy, **không gọi AI thật**:

| Thành phần | Cách chạy |
|---|---|
| PostgreSQL 16 | DB `ai_lab_local`, `prisma migrate deploy` từ trắng |
| Backend | `node src/backend/src/Server.js`, `AI_WORKER_MODE=python-gemini`, `AI_ENVIRONMENT=local` |
| Python | `src/agent/python/tests/fixtures/run_service.py`: dịch vụ Python thật, Google được thay bằng bản giả (`httpx.MockTransport`), khóa giả |
| Worker và sweeper | `src/agent/workers/aiWorker.js`, `aiSweeper.js` |
| Frontend | `pnpm --dir src/frontend start` (CRA dev, cổng 3000) |
| Dữ liệu | 2 học viên (`hv1`, `hv2`), lab DISC-03 “IPv4 và trạng thái interface”, policy `local` (10 câu/phút, 30 câu/ngày, trần 5800 micro-USD/câu) |

## 2. Kết quả từng bước

Luồng chạy trên dữ liệu sạch. Bằng chứng: ảnh trong [gate-01/](gate-01/) và số liệu lấy từ DB.

| # | Bước | Kết quả | Bằng chứng |
|---|---|---|---|
| 1 | Học viên 1 mở lab, hỏi AI khi worker đang tắt | Câu hỏi vào hàng đợi (`QUEUED`), giao diện hiện “Đã nhận câu hỏi. Đang chờ phân tích…” | [01](gate-01/01-asked-waiting.jpg) |
| 2 | Vẫn gõ lệnh trong lúc chờ | 6 lệnh cấu hình R1 chạy bình thường (khoảng 2,9 giây), revision 0 → 6, câu hỏi vẫn `QUEUED`; terminal không bị khóa | [02](gate-01/02-cli-while-waiting.jpg) |
| 3 | Tải lại trang | Câu hỏi đang chờ vẫn hiện sau khi tải lại | [03](gate-01/03-after-reload.jpg) |
| 4 | Bật worker | Câu trả lời đến, request `COMPLETED`, **1 lần gọi model**. Có cảnh báo “Dựa trên cấu hình trước đó. Lab đã thay đổi từ lúc bạn hỏi.” vì revision đã đổi | [04](gate-01/04-answer.jpg) |
| 5 | Chấm bài và mở giải thích | 29/100 điểm (2/7 yêu cầu). Giải thích có nhãn “Giải thích từ kết quả chấm”, chỉ ghi id yêu cầu, không lộ đáp án; **không gọi thêm model** | [06](gate-01/06-explanation.jpg) |
| 6 | Đăng xuất, đăng nhập học viên 2 trên cùng trình duyệt | Không thấy câu hỏi hay câu trả lời của học viên 1; không có lỗi JavaScript | [07](gate-01/07-switched-account.jpg) |
| 7 | Thu hồi thành viên qua API | hv1 thêm hv2 (200), hv2 hỏi trên phiên của hv1 (202), hv1 gỡ hv2 (200), rồi bật worker: request `REVOKED`, **0 lần gọi model**, hv2 đọc lại được 404, lượt và tiền giữ chỗ hoàn về 0 | DB |
| 8 | Câu hỏi chờ quá lâu vì worker tắt | Sau khoảng 12 giây sweeper chuyển sang `EXPIRED`; giao diện báo “Không thể hoàn tất câu hỏi này”, tải lại vẫn còn thông báo; hoàn lượt, không tốn tiền | [08](gate-01/08-expired-live.jpg) |

Tổng cả demo: 1 lần gọi model (ở bước 4); sổ ngân sách local cũng ghi đúng 1 lần.

## 3. Quyền, chi phí, khóa: không có vấn đề chặn

- **Quyền:** đổi tài khoản không lộ dữ liệu; thành viên bị gỡ không đọc được và không làm model chạy.
- **Chi phí:** mỗi câu trả lời chỉ tốn 1 lần gọi; câu bị thu hồi hoặc hết hạn được hoàn lượt và tiền giữ chỗ; giải thích kết quả chấm không dùng AI.
- **Khóa:** terminal và chấm bài chạy bình thường trong lúc câu hỏi đang chờ.

Cơ chế chống dò mật khẩu cũng hoạt động đúng: khi script đăng nhập quá nhiều lần, backend trả “Quá nhiều lần thử”.

Các bước trên trùng với test tự động QA-01 và OPS-01 (CI đạt).

## 4. Phát hiện và việc cần làm

1. **[Đã xử lý 13/12/2026: bỏ chức năng thành viên]** **Giao diện chưa có chức năng thành viên.** Backend hỗ trợ tối đa 8 thành viên mỗi phiên, nhưng frontend chưa có chỗ thêm thành viên hay mở phiên của người khác, nên bước 7 chỉ chạy được qua API. Cần chọn một trong hai: làm UI thành viên, hoặc ghi rõ pilot chỉ dùng phiên cá nhân. Đề xuất: pilot chỉ dùng phiên cá nhân, UI thành viên để sau.
2. **Hàng đợi hết hạn sau 10 giây nếu chưa có worker nhận.** Khi Render khởi động lại hoặc deploy (thường mất 1–2 phút), các câu đang chờ sẽ `EXPIRED`. Học viên thấy thông báo và không mất lượt, nhưng phải gửi lại. Đề xuất cho FE-03: thêm nút “Gửi lại” trên thông báo này.
3. **Câu hỏi hết hạn cũ trong lịch sử không có ghi chú.** Chỉ câu mới nhất có thông báo; câu cũ hơn chỉ còn bong bóng câu hỏi. Lỗi nhỏ, ghép vào FE-03.
4. **Câu trả lời giả bằng tiếng Anh** (do bản Google giả); câu trả lời thật dùng prompt tiếng Việt. Cần kiểm ngôn ngữ ở AI-01/AI-02.

## 5. Cập nhật giờ công và phạm vi

- GATE-01 mất khoảng 2–3 giờ (ước tính 4–6), vì QA-01 và OPS-01 đã tự động hóa phần lớn kiểm tra.
- Phạm vi pilot: chỉ phiên cá nhân (mục 4.1), nên bớt khoảng 6–10 giờ làm UI thành viên trong giai đoạn 2.
- Thêm khoảng 1–2 giờ vào FE-03 cho mục 4.2 và 4.3.

## 6. Cách chạy lại

1. Dựng PostgreSQL, tạo DB `ai_lab_local` và chạy `pnpm db:deploy`.
2. Seed 2 học viên, lab `labs[0]` từ `src/agent/fixtures/labs/disc03.js` và policy `local` với provider `local-gemini-v1`. Khởi tạo sổ ngân sách bằng `require('./src/agent/node/localGeminiBudget').initializeBudget()`.
3. Chạy backend, worker và sweeper với `AI_WORKER_MODE=python-gemini` và `GEMINI_API_KEY` giả. Chạy Python bằng `tests/fixtures/run_service.py`, dùng biến môi trường lấy từ `pythonEnvironment()` của `start-python.cjs`. Chạy frontend.
4. Thực hiện các bước ở mục 2 trên trình duyệt (bằng tay hoặc Playwright).

## 7. Cập nhật sau demo: bỏ chức năng thành viên (13/12/2026)

Chủ dự án quyết định bỏ hẳn chức năng thành viên. Từ nay chỉ chủ phiên mới truy cập được phiên lab của mình.

- Đã xóa API `POST /api/lab-attempts/:id/members`; response của phiên lab không còn trường `members`.
- `mayAccess` chỉ cho chủ phiên truy cập. Giá trị `members` cũ còn trong DB không còn cấp quyền: người được thêm trước đây sẽ nhận 404, kể cả với trợ lý AI, câu hỏi đang chờ và luồng SSE.
- Cột `members` vẫn giữ trong DB nhưng không còn được đọc, để tránh migration xóa dữ liệu trên production lúc này; có thể xóa cột bằng một migration riêng sau.
- Test đã chuyển sang kiểm “người khác không dùng được phiên của mình, kể cả khi còn giá trị `members` cũ”. Kết quả: agent 275/275, frontend 538/538, CLI/PostgreSQL 126/126, AI integration 67/67.
