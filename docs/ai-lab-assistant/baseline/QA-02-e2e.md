# QA-02 · Kiểm thử trọn luồng trên trình duyệt thật

[Kế hoạch](../ai-lab-tasks.md#qa-02--kiểm-thử-trọn-luồng-trên-trình-duyệt-thật) · [Backlog](../03-delivery-backlog.md) · [Ma trận kiểm thử](../04-quality-and-operations.md)

**Ngày:** 28/12/2026. **Kết quả:** hoàn thành bản gọn. Có bộ Playwright chạy trọn hành trình học viên trên app thật, chạy tự động trong CI ở mỗi PR và mỗi lần đẩy lên `developer`/`main`. Tìm ra và sửa 1 lỗi nhỏ về dữ liệu còn sót sau khi đăng xuất. Còn 2 điểm cần chủ dự án quyết định (mục 4).

## 1. Môi trường

Chạy bằng `pnpm test:e2e`, Playwright tự dựng toàn bộ qua `src/agent/tests/e2e/stack.cjs`:

| Thành phần      | Cách chạy                                                                                                                   |
| --------------- | --------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL 16   | DB riêng `ai_lab_be01_fresh_e2e` trên 127.0.0.1 (script từ chối DB khác), xóa sạch rồi `prisma migrate deploy` mỗi lần chạy |
| Backend         | `src/backend/src/Server.js` thật, `AI_WORKER_MODE=python-gemini`                                                            |
| Python          | Dịch vụ Python thật qua HTTP (`tests/fixtures/run_service.py`); chỉ phía Google là giả bằng `httpx.MockTransport`, khóa giả |
| Worker, sweeper | Code production `aiWorker`/`aiSweeper`, chạy trong tiến trình của script để tạm dừng được khi cần                           |
| Frontend        | Bản build production của job Test & Build, gọi backend khác cổng như trên Vercel → Render                                   |
| Trình duyệt     | Chromium 1440×900; WebKit giả lập iPhone 14                                                                                 |
| Dữ liệu         | 1 khóa học, 1 bài, lab DISC-03 “IPv4 và trạng thái interface” (mở tự do), policy `e2e` cho mọi học viên                     |

Không thay backend bằng đồ giả. Sổ ngân sách cục bộ của Gemini thật (`.tmp/ai-lab-live/budget.json`, khoảng cách 6 giây giữa hai lần gọi) được tắt riêng cho bộ này qua `stackGuard.cjs`, vì không gọi Google thật.

Cổng điều khiển nội bộ 127.0.0.1:5099 chỉ dùng cho test: tạm dừng worker, đếm số lần gọi AI giả, giữ câu trả lời AI lại vài giây, đọc trạng thái câu hỏi trong DB, tạo một học viên đã đăng nhập cho bài điện thoại (tránh giới hạn 10 lần đăng nhập mỗi 15 phút).

## 2. Kịch bản và kết quả

CI trên PR #26: **5/5 đạt** (API 3, Chromium 1, iPhone giả lập 1), khoảng 1 phút.

| #   | Bước                                                                                                                                   | Kết quả                                                                                                                                                                                                       |
| --- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Hai học viên đăng ký, đăng nhập, mở phiên lab của mình (HTTP)                                                                          | Đạt: mỗi người một phiên                                                                                                                                                                                      |
| 2   | Câu hỏi chờ khi worker dừng, rồi được trả lời                                                                                          | Đạt: `QUEUED` → `COMPLETED`, đúng 1 lần gọi AI giả, lịch sử có câu hỏi                                                                                                                                        |
| 3   | Học viên B dùng phiên của A (đọc phiên, câu hỏi, lịch sử, khả năng, gửi câu hỏi, gõ lệnh), kể cả khi DB còn giá trị `members` cũ ghi B | Đạt: tất cả 404, không lộ nội dung                                                                                                                                                                            |
| 4   | Câu trả lời chậm 12 giây                                                                                                               | Đạt: vẫn `RUNNING` sau 11 giây (không bị hết hạn 10 giây), rồi `COMPLETED`, 1 lần gọi                                                                                                                         |
| 5   | Trên trình duyệt: đăng ký, đăng nhập, lộ trình, trang khóa học, danh sách lab, mở CLI Lab                                              | Đạt                                                                                                                                                                                                           |
| 6   | Hỏi trợ lý, trong lúc chờ vẫn gõ 5 lệnh cấu hình R1                                                                                    | Đạt: có nút “Hủy yêu cầu”, terminal không bị khóa                                                                                                                                                             |
| 7   | Tải lại trang khi câu trả lời chưa về                                                                                                  | Đạt: câu hỏi và trạng thái chờ vẫn còn                                                                                                                                                                        |
| 8   | Câu trả lời về                                                                                                                         | Đạt: hiện câu trả lời, có ghi chú “Dựa trên cấu hình lúc …” vì lab đã đổi, đúng 1 lần gọi AI                                                                                                                  |
| 9   | Mất mạng (Playwright tắt mạng)                                                                                                         | Đạt: báo “Mất kết nối. Terminal vẫn chạy…”, nút gửi bị khóa, bản nháp giữ nguyên; có mạng lại thì hết báo, gửi được                                                                                           |
| 10  | A hỏi tiếp, đăng xuất trước khi câu trả lời về; B đăng nhập trên cùng tab, mở lab (T-AUTH-06)                                          | Đạt sau khi sửa lỗi ở mục 3: trang, localStorage và sessionStorage của B không có câu hỏi, câu trả lời hay mã phiên của A; B mở phiên của A qua địa chỉ nhận 404. Câu của A được chốt `REVOKED` (xem mục 4.1) |
| 11  | A đăng nhập lại                                                                                                                        | Đạt: thấy lại lịch sử của mình                                                                                                                                                                                |
| 12  | Gõ nốt lệnh, chấm bài, giải thích kết quả                                                                                              | Đạt: “Cấu hình đã đạt yêu cầu.”, giải thích có nhãn “Giải thích từ kết quả chấm”, không gọi AI                                                                                                                |
| 13  | Xem lại mốc thao tác 3 (T-STATE-05)                                                                                                    | Đạt: “Đang xem lại · chỉ đọc”, không có ô hỏi, không có yêu cầu AI nào được gửi; quay lại hiện tại được                                                                                                       |
| 14  | Tải lại sau khi đã nộp                                                                                                                 | Đạt: phiên đã chấm vẫn `PASSED`, của A, lịch sử còn nguyên (đọc qua API, xem mục 4.2)                                                                                                                         |
| 15  | Không có lỗi JavaScript trên trang trong cả hành trình                                                                                 | Đạt                                                                                                                                                                                                           |
| 16  | Điện thoại (WebKit, iPhone 14 giả lập): mở lab bằng chạm, terminal, gõ lệnh, mở trợ lý từ thanh dưới, hỏi và nhận câu trả lời          | Đạt: ô hỏi và nút gửi nằm trong màn hình, trang không tràn ngang                                                                                                                                              |

## 3. Lỗi tìm thấy và đã sửa

**Mã câu hỏi đang chờ của A còn trong tab sau khi đăng xuất.** Sau bước 10, sessionStorage còn khóa `ccna.ai.pending.v1:<id A>:<mã phiên A>` chứa mã câu hỏi của A. Giao diện của B không đọc khóa này (khóa theo từng tài khoản) và không có nội dung câu hỏi, nhưng tài khoản sau không nên thấy dấu vết của tài khoản trước. Đã sửa: `@ccna/agent-ui/session` có `clearAssistantSession()`, gọi khi đăng xuất, khi phiên hết hạn lúc mở app và khi backend báo phiên không hợp lệ. Có test đơn vị trong `AuthContext.test.jsx`; bước 10 của bộ E2E giờ kiểm cả storage.

## 4. Cần chủ dự án quyết định

1. **Đăng xuất khi câu trả lời đang về thì câu đó bị hủy.** Đăng xuất tăng phiên đăng nhập, nên câu trả lời đến sau được chốt `REVOKED`: không hiện cho ai, hoàn lượt và tiền giữ chỗ. Đây là hành vi an toàn đúng thiết kế, nhưng học viên đăng nhập lại sẽ thấy câu hỏi đó không có câu trả lời. Đề xuất giữ nguyên.
2. **Lab đã đạt, tải lại trang thì mở phiên luyện mới.** Phiên đã chấm vẫn còn đủ kết quả và lịch sử trợ lý, nhưng trang lab tạo phiên mới (0/7 mục tiêu, trợ lý trống) và chưa có chỗ mở lại phiên đã nộp. Học viên có thể nghĩ mình mất bài. Đề xuất một việc nhỏ cho FE: hiện kết quả lần đạt gần nhất và nút xem lại phiên đó ở chế độ chỉ đọc. Chưa làm trong QA-02 vì đổi hành vi sản phẩm.
   **Đã làm sau QA-02 (28/12):** khi mở lại lab đã đạt, trang lab hiện dải “Bạn đã đạt lab này (lúc …, … điểm)” với nút **Xem lại bài đã nộp**. Nút mở phiên đã chấm ở chế độ chỉ đọc (terminal khóa, nút Chấm bài tắt, trợ lý hiện lịch sử cũ, chỉ đọc); nút **Về phiên luyện** đưa về phiên đang luyện. `POST /lab-attempts/labs/:labId/start` trả thêm `lastSubmitted` (phiên PASSED/MASTERED mới nhất khác phiên vừa mở).

Đã biết từ GATE-01 §4.2, không đổi: câu hỏi chưa có worker nhận sẽ hết hạn sau 10 giây (FE-03 đã có nút “Gửi lại”).

## 5. Chưa kiểm và giới hạn

- **iPhone và Safari thật:** bài điện thoại chạy WebKit giả lập trong CI, bắt được lỗi bố cục và luồng chạm, không thay được máy thật (bàn phím ảo, vùng an toàn, cuộn của Safari). Chủ dự án tự thử theo mục 7.
- Firefox chưa chạy; Chrome thật trên máy người dùng chưa chạy.
- Không gọi Gemini thật, không chạy trên production hay bản preview Vercel.
- Máy dựng của Claude không tải được Chromium nên phần trình duyệt chỉ chạy trên CI; phần HTTP chạy được cả ở máy.
- Backend giới hạn 10 lần đăng ký/đăng nhập mỗi 15 phút cho mỗi địa chỉ, nên bộ chạy tuần tự, không tự chạy lại khi lỗi. Thêm bài có đăng nhập thì dùng `POST /auth/session` của cổng điều khiển.

## 6. Cách chạy lại

1. PostgreSQL 16 trên 127.0.0.1, tạo DB `ai_lab_be01_fresh_e2e` (người dùng `postgres`/`postgres`, hoặc đặt `DATABASE_URL`).
2. `pnpm install`, `uv sync --project src/agent/python --frozen`, `pnpm build`, `pnpm exec playwright install chromium webkit`.
3. `pnpm test:e2e` (hoặc `--project api` để chạy phần HTTP không cần trình duyệt). Báo cáo HTML ở `.tmp/qa02-report`, ảnh và video khi lỗi ở `.tmp/qa02-results`; trên CI là artifact `qa02-playwright`.

## 7. Thử tay trên iPhone thật (chủ dự án)

Trên Safari iPhone, với một tài khoản học viên được bật trợ lý:

1. Mở một CLI Lab, xoay dọc rồi xoay ngang: không tràn ngang, thanh dưới (Sơ đồ, Terminal, Mục tiêu, Trợ lý AI) bấm được.
2. Mở Terminal, chạm vào terminal: bàn phím hiện, gõ `enable` rồi Enter chạy được, dòng gõ không bị bàn phím che.
3. Mở Trợ lý AI, chạm vào ô hỏi: ô hỏi và nút gửi vẫn thấy khi bàn phím mở; gửi một câu.
4. Trong lúc chờ, chuyển sang Terminal gõ một lệnh, rồi quay lại trợ lý: câu trả lời hiện.
5. Bật chế độ máy bay vài giây: thấy báo mất kết nối, tắt chế độ máy bay thì hết báo.
6. Kéo xuống để tải lại trang khi đang chờ câu trả lời: câu hỏi vẫn còn.
7. Đăng xuất, đăng nhập tài khoản khác: không thấy câu hỏi của tài khoản trước.
