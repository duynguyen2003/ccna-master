# OPS-02 · Trần ngân sách, công tắc tắt, theo dõi

[Kế hoạch](../ai-lab-tasks.md#ops-02--trần-ngân-sách-công-tắc-tắt-theo-dõi) · [Backlog](../03-delivery-backlog.md) · [Quan sát và cảnh báo](../04-quality-and-operations.md#8-quan-sát-và-cảnh-báo)

**Ngày:** 27/12/2026. **Kết quả:** hoàn thành bản gọn. Trần ngày/tháng và công tắc tắt đã có từ BE-03/BE-04 và policy production; OPS-02 kiểm chúng bằng test cho cả lúc câu hỏi đang chờ và lúc AI đang chạy, rồi thêm phần còn thiếu: dòng log theo mã yêu cầu, lệnh tra một yêu cầu, báo cáo chi phí theo model và theo nhóm, và cảnh báo đã che khóa bí mật.

Không đổi schema, không thêm migration, không đổi giá trị nào trên Render/Supabase.

## 1. Đã có trước OPS-02 (kiểm lại, không viết lại)

| Phần                          | Ở đâu                                                                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Trần ngày/tháng               | `quota.reserve`: mỗi câu hỏi giữ trước chi phí tối đa trong `GLOBAL_DAY` và `GLOBAL_MONTH`; vượt trần thì từ chối `AI_BUDGET_PAUSED` ngay khi nhận câu hỏi.                                                                    |
| Giấy phép gọi AI              | `dispatch.claim` là bước cuối trước khi gọi model: khoá policy, kiểm lại công tắc, quyền, ngân sách rồi mới chuyển `PLANNED → DISPATCHED` đúng một lần.                                                                        |
| Công tắc ở máy chủ            | `AI_PRODUCTION_ENABLED` (biến môi trường) và cột `admission_enabled` / `dispatch_enabled` của `ai_runtime_policies`. Tắt bằng `pnpm ai:production:policy --disable --actor <adminId> --apply`. Từng lab bật/tắt ở trang admin. |
| Tự tắt khi vượt trần một lượt | Biên nhận có chi phí lớn hơn trần của lượt gọi thì tắt cả nhận câu hỏi và gọi AI trong cùng transaction, ghi `AI_COST_CAP_EXCEEDED`.                                                                                           |
| Mã theo dõi                   | Mỗi yêu cầu có `requestId`, mỗi lần gọi có `callId`, cả hai đi cùng token nội bộ tới Python và biên nhận. Lỗi trả cho trình duyệt dùng mã cố định.                                                                             |

## 2. Thêm trong OPS-02

| Phần                       | Cách làm                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Log theo yêu cầu           | Sau mỗi lượt xử lý, worker ghi một dòng JSON `ai.request.outcome`: `requestId`, `callId`, `workerId`, lease, trạng thái, mã lỗi, intent, lab, phiên bản prompt/model/giá, trạng thái lần gọi và usage, token, chi phí, thời gian chờ/gọi/tổng. Lỗi trong worker ghi `ai.worker.error` chỉ với mã lỗi dạng `AI_...`, không ghi câu chữ lỗi.                                                                                        |
| Tra một yêu cầu            | `pnpm ai:trace <requestId> [--json]` (`traceRequest`): vòng đời, từng lần gọi (trạng thái, model, giá, mã yêu cầu bên nhà cung cấp, token, chi phí, lý do chặn), phần giữ ngân sách và danh sách loại sự kiện. Chỉ chọn các cột cho phép; không đọc câu hỏi, bản chụp lab, đầu vào gửi AI, câu trả lời, user id, attempt id hay conversation id.                                                                                  |
| Chi phí theo model và nhóm | `pnpm ai:cost [--days 7] [--env production] [--json]` (`costReport`): trạng thái công tắc (cả `AI_PRODUCTION_ENABLED` của shell đang chạy lệnh và cờ policy), ngân sách ngày/tháng (đã tiêu, đang giữ, % so với trần thấp hơn giữa policy và bucket, đúng cách admission so), rồi tổng, theo model và theo nhóm. **Nhóm** = vai trò tài khoản (STUDENT/ADMIN) và lab. Lượt gọi chưa rõ usage được đếm riêng kèm số tiền đang giữ. |
| Cảnh báo                   | Sweeper (chạy cùng worker production) kiểm khoảng mỗi phút. Mỗi điều kiện gửi một lần cho mỗi khung thời gian. Luôn ghi log `ai.alert`; nếu đặt `AI_ALERT_WEBHOOK_URL` (https) thì gửi thêm JSON `{text, content}` dùng được cho webhook Slack/Discord. Nội dung chỉ gồm mã và con số, đi qua `redactor` với các secret của server và chính địa chỉ webhook.                                                                      |

Quy tắc cảnh báo (số tuyệt đối vì lưu lượng thấp, chỉnh được bằng `thresholds`):

| Mã                                      | Mức  | Khi nào                                                                                                          |
| --------------------------------------- | ---- | ---------------------------------------------------------------------------------------------------------------- |
| `AI_BUDGET_DAY_50/80/100`, `_MONTH_...` | 3/2  | Chi phí đã cam kết (tiêu + giữ) qua 50%, 80%, 100% trần                                                          |
| `AI_BUDGET_DAY_OVER_CAP`, `_MONTH_...`  | SEV1 | Cam kết vượt trần (không được xảy ra; nếu có là lỗi sổ sách)                                                     |
| `AI_COST_CAP_EXCEEDED`                  | SEV1 | Có sự kiện tự tắt vì một lượt vượt trần trong 24 giờ, của đúng môi trường                                        |
| `AI_PROVIDER_FAILURES`                  | SEV2 | Từ 3 lần gọi lỗi trong 5 phút                                                                                    |
| `AI_UNKNOWN_OUTCOMES`                   | SEV2 | Từ 3 kết quả không rõ trong 15 phút, hoặc 3 lần gần nhất đều không rõ                                            |
| `AI_QUEUE_STALE`                        | SEV2 | Có câu hỏi chờ quá 8 giây                                                                                        |
| `AI_KILL_SWITCH_OFF`                    | SEV3 | Tiến trình AI tắt (`AI_PRODUCTION_ENABLED`) hoặc policy tắt nhận câu hỏi hay gọi AI (một lần cho mỗi trạng thái) |

## 3. Cách dùng khi có chuyện

1. **Tắt ngay:** trên shell của backend production (có `DATABASE_URL`, `NODE_ENV=production`, `AI_ENVIRONMENT=production`) chạy `pnpm ai:production:policy --disable --actor <adminId>` để xem trước, thêm `--apply` để tắt. Có hiệu lực ngay, không cần deploy. Câu đang chờ bị huỷ và hoàn lượt; câu đã được phép gọi AI trước lúc tắt vẫn chạy xong, được tính tiền đúng một lần và vẫn hiện câu trả lời (lượt gọi đó đã trả tiền); câu hỏi mới bị từ chối.
2. **Tắt cả tiến trình AI:** đặt `AI_PRODUCTION_ENABLED=false` trên Render rồi khởi động lại; worker không nhận việc, API trả `AI_DISABLED`.
3. **Tra lỗi:** lấy `requestId` từ dòng `ai.request.outcome` hoặc `ai.alert` trong log, chạy `pnpm ai:trace <requestId>`.
4. **Xem tiền:** `pnpm ai:cost --env production --days 1`.

## 4. Nghiệm thu

| Điều kiện                                                     | Bằng chứng                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Chạm trần thì không phát thêm giấy phép                       | Có sẵn: `admission.integration.test.js` (từ chối khi nhận câu hỏi), `qa01.integration.test.js` (tranh trần), `worker.integration.test.js` (trần ngày = 0 thì `claim` trả `AI_BUDGET_PAUSED`). Mới: cảnh báo `AI_BUDGET_DAY_100` khi cam kết bằng trần.                                                                                                                                                                                                                   |
| Tắt công tắc khi đang chờ hoặc đang chạy thì kết quả vẫn đúng | Mới trong `worker.integration.test.js`: tắt gọi AI khi đang chờ → `FAILED`, không có lần gọi nào được gửi, hoàn lượt; tắt cả hai khi đang chờ → `REVOKED`, hoàn lượt; tắt gọi AI khi đang chạy → vẫn `COMPLETED`, tính 5 micro-USD một lần kể cả biên nhận gửi lại; tắt cả hai khi đang chạy → lượt đã được phép vẫn `COMPLETED`, tính tiền một lần, sweeper không huỷ nó, câu hỏi mới bị từ chối `AI_NOT_ELIGIBLE`. Có sẵn: `claim` chờ lệnh tắt đang chạy rồi từ chối. |
| Tra lỗi theo mã mà không mở nội dung                          | Mới: `traceRequest` trả đúng trạng thái, token, chi phí, ba phần giữ ngân sách, chuỗi sự kiện; kiểm câu hỏi, câu trả lời, email và attempt id không có trong kết quả hay dòng log. Worker với lỗi giả ghi `ai.request.outcome` và `ai.worker.error` đúng mã.                                                                                                                                                                                                             |
| Chi phí theo model/nhóm khớp sổ                               | Mới: tổng `ai:cost` bằng tổng `cost_micros` của các lần gọi đã gửi; cộng theo model và theo nhóm đều bằng tổng; ngân sách ngày bằng bucket.                                                                                                                                                                                                                                                                                                                              |
| Cảnh báo che khóa bí mật                                      | Mới (`observability.test.js`): secret của server và địa chỉ webhook không có trong log hay nội dung gửi; webhook phải là https không kèm tài khoản; lỗi webhook chỉ ghi mã.                                                                                                                                                                                                                                                                                              |

## 5. Giới hạn của bản gọn

- Chưa có bộ ngắt tự động cho lỗi nhà cung cấp hay kết quả không rõ; chỉ cảnh báo. Tự tắt chỉ có ở trường hợp một lượt vượt trần (có từ trước).
- Bộ nhớ chống gửi trùng nằm trong tiến trình: khởi động lại có thể gửi lại một cảnh báo còn đúng.
- Webhook chưa được đặt trên production. Không đặt thì cảnh báo chỉ nằm trong log Render.
- Học viên chưa thấy `requestId` trên giao diện; người vận hành lấy mã từ log.
- Chưa có đối soát tự động với hoá đơn nhà cung cấp, chưa có bảng điều khiển đồ hoạ.
- Log là JSON trên stdout; giữ bao lâu tuỳ gói Render.

## 6. Kiểm thử

Chạy trên GitHub Actions (PR #23, commit `43370a7`), Node 22, PostgreSQL 16:

| Kiểm tra                                                                                                                            | Kết quả                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `observability.test.js` (luật cảnh báo, chống gửi trùng, che bí mật, webhook, dòng log, CLI)                                        | 13/13 đạt; nằm trong `pnpm test:ai` **302/302**; eslint đạt. |
| Tích hợp PostgreSQL `worker.integration.test.js` › 4 bài OPS-02 (công tắc khi chờ, khi đang chạy, tra theo mã, chi phí và cảnh báo) | Đạt, cùng toàn bộ bài BE-04 có sẵn.                          |
| Toàn bộ tích hợp PostgreSQL/HTTP khác (CLI, lộ trình học, tài khoản, AI storage, Python)                                            | Đạt.                                                         |
| Frontend                                                                                                                            | **539/539**.                                                 |
| Docker production khởi động không gọi AI, quét khoá bí mật trong image                                                              | Đạt.                                                         |

Trên máy cloud chỉ chạy được `observability.test.js` (13/13) vì chưa cài gói dự án; các bài tích hợp chỉ chạy trên CI.

Quay lại bản trước: revert commit OPS-02. Không có migration nên không cần thao tác gì trên DB.
