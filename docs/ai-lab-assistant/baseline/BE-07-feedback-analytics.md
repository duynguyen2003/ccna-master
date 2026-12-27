# BE-07 · Đánh giá của học viên và số liệu đầu tiên

[Kế hoạch](../ai-lab-tasks.md#be-07--đánh-giá-của-học-viên-và-số-liệu-đầu-tiên) · [Backlog](../03-delivery-backlog.md) · [Event contract](../01-product-and-learning.md)

**Ngày:** 27/12/2026. **Kết quả:** hoàn thành bản gọn. Học viên vẫn chấm 👍/👎 kèm lý do như trước; nay mỗi lần chấm, mở khung, gửi câu hỏi, xem câu trả lời và bài chuyển sang đạt đều thành sự kiện. Bản sao ẩn danh của sự kiện cho ra số liệu đường đi đầu tiên, kèm cỡ mẫu và dữ liệu còn thiếu.

## 1. Làm gì

| Phần                   | Cách làm                                                                                                                                                                                                                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Đánh giá               | API cũ `POST /messages/:id/feedback` (chỉ chủ hội thoại, 8 mã lý do) nay ghi `AI_FEEDBACK_RECORDED` vào outbox **trong cùng transaction**. Gửi lại đúng đánh giá cũ không ghi gì thêm.                                                                                                                    |
| Sự kiện từ trình duyệt | `POST /api/lab-attempts/:attemptId/ai/events` nhận `ai_panel_opened` (mỗi học viên, mỗi bài, mỗi 10 phút một sự kiện) và `ai_answer_viewed` (mỗi học viên, mỗi câu trả lời một sự kiện, kiểm câu trả lời thuộc đúng người). Chỉ nhận loại sự kiện, điểm mở hoặc id câu trả lời; không nhận chữ.           |
| Bài chuyển trạng thái  | Khi gõ lệnh, nếu bài làm đã có hội thoại AI thì so tiến độ trước/sau và ghi `LAB_CHECK_TRANSITION` (task, từ, tới, revision) trong transaction lệnh. Bài không dùng trợ lý không chấm thêm lần nào.                                                                                                       |
| Gửi yêu cầu / kết thúc | Dùng lại sự kiện có sẵn `AI_REQUEST_QUEUED` và `AI_REQUEST_<trạng thái>`; bộ xuất lấy thêm intent, mức gợi ý, kết quả, câu dự phòng và khoảng thời gian chờ từ bảng yêu cầu.                                                                                                                              |
| Bộ xuất                | Chạy trong vòng sweeper (worker production chạy sweeper cùng tiến trình). Mỗi sự kiện một transaction ngắn: khoá, chép sang `ai_analytics_events` bằng `ON CONFLICT (event_id) DO NOTHING`, đánh dấu đã xuất. Lỗi thì lùi lại 5 giây, gấp đôi mỗi lần, tối đa 1 giờ.                                      |
| Ẩn danh                | Người học thành `actor_key` = HMAC-SHA256 của `AI_OWNER_SECRET` theo môi trường (32 ký tự hex). Mỗi loại sự kiện có danh sách trường được phép; trường khác bị bỏ, kể cả trường thêm nhầm sau này.                                                                                                        |
| Số liệu                | `analyticsMetrics`: đường đi theo lượt làm bài (mở khung → gửi câu hỏi → xem trả lời → bài chuyển đạt trong 15 phút sau khi xem), tỷ lệ hữu ích và lý do, tỷ lệ chấm, kết quả yêu cầu, cỡ mẫu và dữ liệu thiếu. Hiện ở trang admin của lab (30 ngày) và `pnpm ai:metrics [--days N] [--lab ID] [--json]`. |

Bảng mới `ai_analytics_events` (migration `20261227000000_ai_analytics_events`) chỉ thêm, không sửa bảng cũ và không có khoá ngoại, nên số liệu còn lại khi hội thoại bị xóa.

## 2. Nghiệm thu

| Điều kiện                                    | Bằng chứng                                                                                                                                                                                                                                                    |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ghi DB lỗi thì không có sự kiện “thành công” | Test tích hợp chèn lỗi ngay sau khi ghi sự kiện đánh giá: không còn dòng đánh giá, không còn sự kiện.                                                                                                                                                         |
| Gửi lại không đếm đôi                        | Chấm cùng một đánh giá hai lần chỉ có một sự kiện; mở khung và xem trả lời lần hai trả `recorded: false`. Bộ xuất lỗi sau khi đã ghi thì cả bản sao bị hoàn tác; xuất lại sau khi giả lập sập vẫn giữ nguyên số dòng.                                         |
| Không chứa câu hỏi hay kết quả CLI           | Test kiểm câu hỏi, ghi chú đánh giá, tên và email mẫu không xuất hiện trong bản sao; không có `userId`; mọi `actor_key` là 32 ký tự hex.                                                                                                                      |
| Có cỡ mẫu và dữ liệu thiếu                   | Trả về số lượt làm bài, người học, sự kiện; số bài có bước sau mà thiếu bước trước (sự kiện trình duyệt mất), sự kiện không gắn được người học, số chờ xuất, số đang lỗi, tuổi sự kiện chờ lâu nhất. Cảnh báo khi dưới 20 lượt làm bài hoặc dưới 30 đánh giá. |

## 3. Giới hạn của bản gọn

- Chưa đo bước “đủ điều kiện → mở khung”: hiện chỉ người đủ điều kiện mới mở được khung.
- “15 phút” là thời gian thực, chưa trừ lúc không thao tác (chưa có heartbeat hoạt động).
- Chưa tách theo nhóm thử nghiệm hay phiên bản ứng dụng; chưa có kho analytics riêng ngoài PostgreSQL.
- Đổi `AI_OWNER_SECRET` thì `actor_key` mới khác cũ, số người học sẽ bị đếm lại từ đầu.
- Sự kiện trình duyệt có thể thiếu khi mất mạng; không dùng chúng để tính tiền hay hạn mức.
- Thời hạn giữ `ai_analytics_events` và xóa theo tài khoản thuộc BE-08.

## 4. Kiểm thử

Chạy trên GitHub Actions (PR #22), Node 22, PostgreSQL 16:

| Kiểm tra                                                                                              | Kết quả                                                                                                             |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `analytics.test.js` (khoá ẩn danh, id sự kiện, danh sách trường, chuyển trạng thái, cảnh báo, script) | 11/11 đạt; nằm trong `pnpm test:ai` **289/289**.                                                                    |
| Test trình duyệt `assistantController` (gửi một lần, lỗi không hiện cho học viên, tab ẩn không gửi)   | Đạt.                                                                                                                |
| Giao diện admin (`AiLabSettings.test.jsx`)                                                            | Đạt; toàn bộ frontend **539/539**.                                                                                  |
| Tích hợp PostgreSQL `context.integration.test.js` › BE-07                                             | Đạt: lỗi giữa transaction, chống trùng, bộ xuất lỗi rồi thử lại, xuất lại sau sập, kiểm nội dung riêng tư, số liệu. |
| Migration mới trên DB mới và DB nâng cấp, `migrate diff --exit-code`, bảng cũ không đổi               | Đạt (`test:ai:python:integration`).                                                                                 |
| CLI/HTTP với PostgreSQL (đường gõ lệnh có tra hội thoại AI)                                           | Đạt.                                                                                                                |
| Docker production khởi động không gọi AI                                                              | Đạt.                                                                                                                |

Trên máy cloud chỉ chạy được `analytics.test.js` (11/11) với module giả cho contract, vì chưa cài gói dự án.

Quay lại bản trước: revert commit BE-07. Bảng `ai_analytics_events` có thể để lại vì code cũ không đọc tới.
