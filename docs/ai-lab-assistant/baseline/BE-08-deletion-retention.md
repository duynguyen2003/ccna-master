# BE-08 · Xóa hội thoại và thời hạn lưu

[Kế hoạch](../ai-lab-tasks.md#be-08--xóa-hội-thoại-và-thời-hạn-lưu) · [Backlog](../03-delivery-backlog.md) · [Thời hạn lưu đề xuất](../04-quality-and-operations.md#72-retention-đề-xuất-cần-chốt-trước-pilot) · [Xóa dữ liệu và cascade](../02-architecture-and-contracts.md#52-xóa-dữ-liệu-và-cascade)

**Ngày:** 28/12/2026. **Kết quả:** hoàn thành bản gọn. Xóa hội thoại, hủy câu đang chờ và chặn câu trả lời đến muộn đã có từ BE-04/FE-02; BE-08 gom phần xóa vào một chỗ dùng chung, thêm sổ xóa để áp lại sau khi khôi phục backup, xử lý tài khoản bị xóa mà vẫn giữ sổ chi phí, tự dọn theo thời hạn, số đo thời gian xóa kèm cảnh báo, nhật ký truy cập tối thiểu và dòng thông báo dữ liệu trên giao diện.

Có **một migration mới** chỉ thêm bảng (`20261228000000_ai_deletion_ledger`), không đổi bảng cũ. Chưa áp lên DB production: repo không tự chạy migration khi deploy, người vận hành chạy `pnpm db:deploy` khi đưa bản này lên.

## 1. Đã có trước BE-08 (kiểm lại, không viết lại)

| Phần                        | Ở đâu                                                                                                                                                                                                |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Xóa hội thoại               | `DELETE /api/lab-attempts/:attemptId/ai/conversations/:id` (`conversation.reset`): tăng epoch, hủy câu đang chờ, xóa tin nhắn, bản chụp và đầu vào gửi AI ngay trong một transaction. Nút "Hội thoại mới" trên panel gọi API này. |
| Hủy một câu đang chờ        | `POST .../requests/:id/cancel`, nút "Hủy yêu cầu".                                                                                                                                                   |
| Chặn câu trả lời "sống lại" | `canRetain` so epoch của câu hỏi với epoch hiện tại; câu trả lời đến sau khi xóa không tạo tin nhắn. Biên nhận muộn vẫn chốt chi phí.                                                               |
| Xóa tài khoản               | Admin xóa mềm (`deletedAt`, khóa phiên). Dữ liệu AI vẫn gắn với tài khoản (khóa ngoại `Restrict`).                                                                                                  |

## 2. Thêm trong BE-08

| Phần                                 | Cách làm                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Dịch vụ xóa dùng chung               | `node/retention.js` `purgeConversationContent`: kết thúc câu đang chờ (`DELETED`, chốt hạn mức một lần, trả chỗ chạy nếu chưa gọi AI), xóa tin nhắn (đánh giá đi kèm), bản chụp, đầu vào gửi AI và biên nhận thô. Giữ id câu hỏi, lần gọi, phần giữ ngân sách và điều chỉnh chi phí để biên nhận muộn vẫn chốt được tiền. Dùng cho xóa hội thoại, xóa tài khoản, hết hạn và áp lại sổ xóa.                                     |
| Sổ xóa                               | Bảng `ai_deletion_ledger`: mỗi lần xóa hội thoại một dòng (conversation id + epoch mới), mỗi tài khoản bị xóa một dòng (user id). Chỉ có id và thời gian, không có nội dung chat, email hay tên. Không có khóa ngoại để sổ sống lâu hơn dữ liệu nó mô tả.                                                                                                                                                                       |
| Áp lại sau khi khôi phục             | `pnpm ai:retention export-ledger --out <file>` trước khi khôi phục một backup cũ; `pnpm db:deploy` rồi `pnpm ai:retention apply-ledger <file>` sau khi khôi phục (backup cũ có thể chưa có bảng sổ xóa). Hội thoại trong file: xóa các epoch cũ hơn và nâng epoch; tài khoản trong file: xóa mềm lại nếu backup còn ở trạng thái hoạt động rồi dọn như dưới. Chạy lại nhiều lần không đổi kết quả. Quy trình đã ghi vào [docs/operations.md](../../operations.md#backup-và-restore). |
| Xóa tài khoản không mất sổ chi phí   | Nút xóa tài khoản của admin ghi dòng sổ xóa ngay trong cùng transaction với xóa mềm, nên lần xuất sổ ngay sau đó đã có tài khoản này. Sweeper tìm tài khoản đã xóa còn dữ liệu AI (kể cả chỉ có sự kiện mở panel trong outbox/analytics): dọn từng hội thoại như trên, tách `user_id`/`attempt_id`/`conversation_id` khỏi câu hỏi, xóa hội thoại và đánh giá. Lần gọi, phần giữ ngân sách (kể cả `UNRESOLVED`) và điều chỉnh chi phí giữ nguyên; câu hỏi giữ `owner_key` đã băm. Analytics giữ số đếm nhưng bỏ khóa người học và attempt id; sự kiện outbox bỏ `userId`/`attemptId`.                                 |
| Vẫn xóa được khi AI bị tắt           | Chủ hội thoại xóa được cả khi công tắc tắt hoặc đã ra khỏi nhóm thử nghiệm. Vẫn kiểm tài khoản, phiên, quyền với bài lab và lab còn xuất bản.                                                                                                                                                                                                                                                                                  |
| Tự dọn theo thời hạn                 | Sweeper chạy một lượt mỗi phút (`retention.run`), mỗi bước một transaction ngắn, theo lô. Thời hạn ở `node/retentionPolicy.js`, đúng bảng đề xuất mục 7.2 (xem dưới).                                                                                                                                                                                                                                                          |
| Số đo thời hạn xóa và cảnh báo       | `pnpm ai:retention status [--json]`: số mục đến hạn và quá hạn (quá thời hạn thêm 24 giờ) theo loại (tài khoản, chat, bản chụp, fact gửi AI, biên nhận thô), thời gian từ lúc yêu cầu xóa đến lúc xóa xong (p95 và lâu nhất, 30 ngày, lấy từ sổ xóa), số mục sổ chờ áp lại. Có mục quá hạn thì lệnh thoát mã 2 và sweeper gửi cảnh báo `AI_RETENTION_OVERDUE` (SEV2, một lần mỗi giờ) qua kênh cảnh báo của OPS-02.                                                                   |
| Nhật ký truy cập tối thiểu           | Dòng `[REQUEST LOG]` của các đường dẫn trợ lý AI chỉ còn phương thức, dạng đường dẫn (id thay bằng `:id`), mã trạng thái và thời gian; không ghi IP, trình duyệt hay query string. Các đường dẫn khác giữ như cũ.                                                                                                                                                                                                              |
| Thông báo dữ liệu trên giao diện     | Màn hình trống của panel ghi câu hỏi và trạng thái bài lab được gửi tới dịch vụ AI, chỉ người học xem được và tự xóa sau 90 ngày không hỏi thêm. Hộp xác nhận "Hội thoại mới" ghi nội dung được xóa khỏi máy chủ ngay, không khôi phục được.                                                                                                                                                                                  |

Thời hạn đang dùng:

| Dữ liệu                                         | Thời hạn                                         |
| ----------------------------------------------- | ------------------------------------------------ |
| Chat, bằng chứng đã hiển thị, đánh giá          | 90 ngày từ câu hỏi cuối; xóa sớm bằng nút        |
| Bản chụp đầy đủ của câu hỏi, fact gửi AI        | 7 ngày sau khi câu hỏi kết thúc                  |
| Biên nhận thô giữ lại                           | Tới `receipt_expires_at` (24 giờ sau khi nhận)   |
| Sự kiện outbox đã xuất (chỉ id và mã)           | 30 ngày                                          |
| Analytics ẩn danh                               | 13 tháng (395 ngày)                              |
| Sổ xóa                                          | 90 ngày sau khi áp xong, dài hơn vòng backup     |
| Hội thoại hoặc tài khoản đã yêu cầu xóa          | Xóa xong trong 24 giờ (thường dưới 1 phút)       |

## 3. Những chỗ tự chọn khi đặc tả chưa rõ

- Dùng đúng các mốc "đề xuất cần chốt trước pilot" ở mục 7.2 làm mặc định; đổi bằng cách sửa `RETENTION` trong `node/retentionPolicy.js`.
- Chat hết hạn chỉ bị xóa nội dung, **không** tăng epoch: một tab còn mở vẫn hỏi tiếp được, hội thoại chỉ trống đi.
- "Hoạt động cuối" là câu hỏi cuối (hoặc lần đổi hội thoại), không tính lần bấm đánh giá.
- Sổ xóa giữ user id của tài khoản đã xóa (không có email/tên) vì cần nó để xóa lại sau khi khôi phục. Từ BE-08 mọi lần admin xóa tài khoản đều ghi sổ; tài khoản xóa trước đó chỉ được ghi khi sweeper dọn dữ liệu AI của nó.
- Analytics của tài khoản đã xóa vẫn được đếm nhưng không còn gắn với người học; trang admin đã có sẵn dòng "Một số sự kiện không còn gắn được người học vì dữ liệu gốc đã xóa".
- Siêu dữ liệu câu hỏi và sổ chi phí (180 ngày trong bảng đề xuất) chưa tự xóa; để OPS-06 (đối soát chi phí) quyết định cùng việc đối soát.
- Áp lại sổ xóa là bước chạy tay trong quy trình khôi phục, không gắn vào `pnpm restore`, vì DB đích luôn rỗng và sổ mới hơn phải lấy từ nơi khác.

## 4. Nghiệm thu

| Điều kiện                                                 | Bằng chứng                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Xóa đúng lúc AI đang trả lời không tạo lại cuộc chat     | Mới (`context.integration.test.js`): xóa sau khi lần gọi đã được phép, rồi gửi một câu trả lời hợp lệ → câu hỏi `DELETED`, không có tin nhắn, không giữ biên nhận thô, chi phí chốt một lần, sổ xóa có dòng epoch 1. Có sẵn: biên nhận lỗi đến muộn sau khi xóa.                                                   |
| Khôi phục từ sao lưu thì áp lại danh sách đã xóa          | Mới: giả lập DB khôi phục còn hội thoại ở epoch 0 có chat và một tài khoản còn hoạt động; áp file sổ xóa → chat mất, epoch thành 1, tài khoản bị xóa mềm và dọn, mọi dòng sổ đã áp; áp lần hai không đổi gì; file sai định dạng bị từ chối. Unit test kiểm file chỉ có id/thời gian và từ chối trường lạ.      |
| Xóa tài khoản không làm mất khoản chi phí chưa đối soát   | Mới: tài khoản có chat, đánh giá và một câu đang gọi AI bị xóa mềm → sweeper xóa chat/đánh giá/hội thoại, tách định danh khỏi câu hỏi, phần giữ ngân sách vẫn `UNRESOLVED`; biên nhận đến sau vẫn chốt tiền (`FINAL`, hết `UNRESOLVED`). Analytics và outbox không còn khóa người học, attempt id hay user id. |
| Có số đo thời hạn xóa                                     | Mới: `status()` thấy hội thoại 91 ngày và bản chụp 8 ngày là quá hạn trước khi chạy, về 0 sau khi chạy; có thời gian xóa của hội thoại và tài khoản. Unit test cảnh báo `AI_RETENTION_OVERDUE`.                                                                                                              |
| Vẫn xóa được khi AI tắt                                   | Mới: tắt nhận câu hỏi → đọc lịch sử bị từ chối `AI_NOT_ELIGIBLE`, `DELETE` qua HTTP vẫn 200 và chat mất.                                                                                                                                                                                                      |
| Nhật ký truy cập tối thiểu                                | Mới (`security/accessLog.test.js`): đường dẫn AI không còn id, IP, trình duyệt hay query string; đường dẫn khác giữ nguyên trường.                                                                                                                                                                             |

## 5. Giới hạn của bản gọn

- Việc dọn chạy trong sweeper của tiến trình AI. Nơi nào không chạy sweeper (ví dụ production chưa bật AI) thì tài khoản bị xóa chưa được dọn cho tới khi sweeper chạy; `pnpm ai:retention run` chạy tay một lượt.
- Bản backup đã tạo vẫn chứa dữ liệu cũ cho tới khi hết vòng lưu; sổ xóa chỉ bảo đảm dữ liệu không quay lại khi khôi phục theo quy trình.
- Không xóa được dữ liệu đã gửi cho nhà cung cấp AI; giao diện chỉ hứa xóa khỏi máy chủ của mình.
- Tài khoản bị xóa trước BE-08 được dọn ở lượt sweeper đầu tiên sau khi deploy.
- Học viên chưa có nút xóa toàn bộ dữ liệu AI của mình trên mọi bài lab; xóa theo từng hội thoại hoặc qua xóa tài khoản.

## 6. Kiểm thử

Chạy trên GitHub Actions (PR #25, commit `0fca23c`), Node 22, PostgreSQL 16:

| Kiểm tra                                                                                     | Kết quả  |
| -------------------------------------------------------------------------------------------- | -------- |
| Unit test agent (`pnpm test:ai`, gồm `retention.test.js` 4 bài)                              | 308/308  |
| Frontend (`AiLabAssistant.test.jsx` kiểm thêm dòng thông báo dữ liệu)                        | 549/549  |
| `test:core` (gồm `security/accessLog.test.js` 3 bài, backup/restore trên PostgreSQL)          | Đạt      |
| Tích hợp PostgreSQL: migration trên DB mới và DB nâng cấp, bảng `ai_deletion_ledger`, bài BE-08 | Đạt      |
| AI production Docker readiness                                                               | Đạt      |

Ở máy làm việc chỉ chạy được các unit test không cần cài gói (retention, observability, access log); phần còn lại chỉ chạy trên CI.
