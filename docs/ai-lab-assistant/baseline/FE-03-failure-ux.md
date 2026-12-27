# FE-03 · Hoàn thiện lỗi, bản cũ, gợi ý

[Kế hoạch](../ai-lab-tasks.md#fe-03--hoàn-thiện-lỗi-bản-cũ-gợi-ý) · [Backlog](../03-delivery-backlog.md)

**Ngày:** 27/12/2026. **Kết quả:** hoàn thành bản gọn, làm theo bản demo FE-03 đã được chủ dự án duyệt cùng ngày (10 trạng thái, có hiệu ứng). PR #24 gộp vào nhánh `developer`, chưa gộp vào `main`.

Chỉ sửa giao diện trong `src/agent/browser` và điểm nối ở `CliLabWorkspace.js`. Không đổi schema, contract, máy chủ hay cấu hình Render/Supabase.

## 1. Mười trạng thái

| Trạng thái              | Học viên thấy gì                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Chọn nguồn và đích      | Với "Phân tích kết nối", hai hàng nút thiết bị "Từ" và "Đến" thay cho ô chọn; nút đích trùng nguồn bị khoá; dòng tóm tắt "Phân tích kết nối · R1 → PC1".                          |
| Gợi ý tăng dần          | Thanh 3 vạch cạnh "Mức gợi ý n/3". Nút "Gợi ý rõ hơn (mức n+1)" có ghi "Dùng 1 lượt" khi hạn mức có giới hạn.                                                                    |
| Câu trả lời đã cũ       | Nhãn "Bản cũ" và dòng "Dựa trên cấu hình lúc HH:MM. Bạn đã thao tác thêm N lần trên lab từ lúc đó…", nút "Kiểm tra lại" kèm "Dùng 1 lượt". Nhãn không mất khi hỏi câu mới.        |
| Hết hạn khi chờ         | "Câu hỏi chưa được xử lý kịp", nói rõ không mất lượt; "Gửi lại" gửi đúng câu cũ (trong tab này), "Bỏ qua" ẩn thông báo.                                                           |
| Mất mạng                | Dải "Mất kết nối. Terminal vẫn chạy…", giữ câu đang soạn, khoá nút gửi. Nếu đang chờ: "Có mạng lại sẽ tìm câu này trước, không gửi lần hai."                                      |
| Máy chủ trả lỗi lạ      | Trang lỗi không phải JSON (HTML của proxy, thân rỗng) thành `AI_PROXY_ERROR`. Câu hỏi vẫn ở trạng thái chờ; chỉ có "Kiểm tra trạng thái" (tìm lại bằng mã cũ) và "Mã yêu cầu".    |
| Không rõ kết quả        | Gợi ý dự phòng có nhãn "Gợi ý có sẵn của hệ thống, không phải AI", thông báo không tốn thêm lượt, nút "Kiểm tra lại trạng thái" chỉ đọc lại yêu cầu.                              |
| AI tạm tắt              | Với `AI_DISABLED`: dải "Trợ lý AI đang tạm tắt…", ô soạn vẫn hiện nhưng khoá ("Trợ lý sẽ nhận câu hỏi khi được bật lại"), nút "Thử lại".                                          |
| Hết lượt / gửi quá nhanh | "Bạn đã dùng hết lượt hôm nay" kèm giờ có lượt lại; "Bạn gửi hơi nhanh" kèm số giây chờ và "Lượt của bạn không bị trừ".                                                          |
| Xem lại                 | Khi xem lại (replay) hoặc bài đã nộp, tab trợ lý mở được ở chế độ chỉ đọc: nhãn chế độ, lịch sử và nút sao chép; không có ô soạn, đánh giá, tạo lại; replay có "Về bài lab đang làm". |

Câu hỏi cũ trong lịch sử không có câu trả lời ghi "Chưa có câu trả lời · không trừ lượt" (theo contract, chỉ câu trả lời LLM mới tiêu lượt).

Hiệu ứng theo demo (thông báo trượt lên, dải trên trượt xuống, thẻ lỗi proxy rung một lần, nhãn bản cũ sáng viền một lần, nút nguồn/đích nảy nhẹ, chấm mất mạng nhấp nháy) chỉ chạy khi không bật Giảm chuyển động.

## 2. Tiêu chí "Xong khi"

- **Không tự thử lại gây tốn tiền:** `AI_PROXY_ERROR` sau POST được coi là chưa rõ, giữ mã câu hỏi; `checkStatus()` chỉ tìm lại hoặc đọc lại, không bao giờ tạo câu hỏi mới. Có test ở controller và panel.
- **Người dùng hiểu hạn mức và câu dự phòng:** ghi "Dùng 1 lượt", thông báo hết lượt và gửi nhanh, nhãn gợi ý hệ thống.
- **Nhãn "bản cũ" không biến mất sau lần hỏi lại:** test hỏi câu mới rồi kiểm nhãn vẫn còn trên câu cũ.
- **Không khóa terminal:** test khi AI tạm tắt và khi mất mạng.

## 3. Khác với demo

| Demo                                   | Bản thật và lý do                                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Bạn đã sửa lab 3 lần"                 | "Bạn đã thao tác thêm N lần": `revision` tăng ở mọi thao tác được nhận (cả lệnh `show`), không chỉ khi sửa cấu hình.                                            |
| "Hết hạn lúc 15:41, không trừ lượt"    | "Chưa có câu trả lời · không trừ lượt": tin nhắn lịch sử không có trạng thái yêu cầu.                                                                          |
| AI tạm tắt vẫn hiện lịch sử, hoàn lượt | Công tắc production tắt cả nhận câu hỏi nên máy chủ trả `AI_NOT_ELIGIBLE` cho mọi lệnh đọc; panel vẫn hiện "chưa được bật". Dải "tạm tắt" chỉ hiện với `AI_DISABLED`. Cần sửa máy chủ nếu muốn đủ như demo. |
| Luôn hiện số lượt ở đầu khung          | Giữ cách cũ: chỉ hiện khi còn 3 lượt trở xuống.                                                                                                                |
| "Gợi ý có sẵn và terminal vẫn dùng được" | "Terminal và chấm bài vẫn dùng được": chưa có gợi ý có sẵn khi hết lượt.                                                                                     |
| Xem trước bản nháp                     | Vẫn không có trợ lý: bản xem trước không có phiên lab trên máy chủ.                                                                                            |
| Không có nút ở dải AI tạm tắt          | Thêm "Thử lại" để không phải tải lại trang.                                                                                                                    |

## 4. Kiểm thử

Chạy trên CI của PR #24 (commit `fb53ef8`): agent 304/304 (gồm 2 test controller và 1 test API mới), frontend 549/549 (gồm 11 test panel mới), tích hợp PostgreSQL đạt, kiểm Docker AI production đạt. Codex review không có góp ý.

Các test mới kiểm: hết hạn rồi "Gửi lại" gửi đúng câu cũ và "Bỏ qua" không gửi; trang lỗi proxy chỉ tìm lại bằng mã cũ, không gọi tạo câu hỏi; không rõ kết quả chỉ đọc lại; AI tạm tắt vẫn để terminal dùng được; gửi nhanh báo số giây và không trừ lượt; mất mạng giữ bản nháp, không gửi; nhãn bản cũ ghi giờ hỏi, số thao tác và vẫn còn sau khi hỏi câu mới; câu cũ chưa có trả lời có ghi chú; chế độ xem lại không có ô soạn, đánh giá hay tạo lại và không gửi sự kiện mở khung.

Chưa kiểm trên trình duyệt thật và iPhone; phần đó thuộc QA-02.
