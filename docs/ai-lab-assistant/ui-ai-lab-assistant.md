# UI cần thêm cho tích hợp AI — CCNA Master

**Triển khai28/10/2026 — UX-01/FE-01/FE-02:** ngăn Trợ lý lab đã chạy với contract
async v1, history/cancel/quota/feedback, recovery và scope tài khoản. Xem
[thiết kế](baseline/UX-01-assistant-design.md) và [báo cáo kiểm](baseline/FE-01-02-browser.md).
Phần triển khai ở `src/agent/browser` theo Agent.md, frontend chỉ có bridge.
**Hoàn thiện29/10/2026:** mục A, đặt lại hội thoại và tab quản trị AI đã được
triển khai thêm. Các checkbox dưới đây phản ánh code hiện tại; bằng chứng kiểm
được ghi ở cuối tài liệu. Runtime chỉ gọi Gemini bằng key server, không có fallback giả.

**Tinh gọn workspace29/10/2026:** đã hoãn “Cùng thực hành” (mời/gỡ/vào phiên)
và bỏ nút “Ưu tiên CLI” để tập trung ổn định thực hành cá nhân. Thanh phiên còn
Thành tích và Trợ lý AI; terminal/topology giữ một bố cục. Các thiết kế tiếp theo
không đưa hai mục đã hoãn trở lại nếu chưa có yêu cầu mới.

Tài liệu này liệt kê phần giao diện cần bổ sung khi tích hợp AI vào lab, dựa trên cấu trúc hiện tại của `src/frontend/src/features/labs/components/CliLabWorkspace.js` (1.254 dòng).

**Cập nhật ADR-01 ngày 19/10/2026:** R1 đã chốt API bất đồng bộ, lịch sử/cancel/delete và recovery theo [ADR-001](adr/ADR-001-async-api.md), sử dụng [contract v1](../../src/agent/contracts/ai-lab/v1/README.md). Dùng báo cáo28/10 để phân biệt phần đã chạy với backlog còn lại.

## 0. Hiện trạng UI có thể tái dùng

| Thành phần hiện có                       | Vị trí / tên trong code                                   | Dùng cho AI như thế nào                               |
| ---------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| Thanh gợi ý tĩnh                         | `cli-lab-hint-bar`, state `hintOpen`                      | Thêm liên kết "Hỏi trợ lý"                            |
| Panel phụ                                | state `secondaryPanel` ("Thành tích", "Trợ lý AI")        | Mở trợ lý hoặc thành tích, không có panel cộng tác     |
| Checklist nhiệm vụ                       | `cli-lab-checklist`, `focusedTaskId`, `pulseTaskId`       | Gắn câu hỏi với một nhiệm vụ; tái dùng hiệu ứng pulse |
| Khối feedback + nút "Giải thích kết quả" | `cli-lab-feedback`, `api.cliExplain`, state `explanation` | Nâng cấp (mục A)                                      |
| Chế độ preview / replay                  | `isPreview`, `replay`                                     | Vô hiệu hóa AI trong hai chế độ này                   |
| Chọn thiết bị, đích ping                 | `deviceId`, `destination`                                 | Làm ngữ cảnh cho "Phân tích kết nối"                  |
| Khóa thao tác                            | `busy`, `busyRef`, hàm `perform`                          | **Không** dùng cho AI (xem A)                         |

Nguyên tắc: tách phần AI thành component và hook riêng, không thêm trực tiếp vào file workspace hiện có.

---

## A. Sửa nút "Giải thích kết quả" hiện có

Việc cần làm (ưu tiên cao, ít rủi ro):

- [x] **Loading riêng.** `FeedbackExplanation` giữ `aiLoading` độc lập, nút hiện "Đang giải thích…". Không dùng `perform`/`busyRef`; terminal vẫn dùng được.
- [x] **Nhãn nguồn.** "Giải thích từ AI" chỉ khi API trả `provider: gemini`. Không dùng nhánh `configured/deterministic` cũ; lỗi503 hiện "AI tạm thời không khả dụng".
- [x] **Cảnh báo ngắn:** "AI có thể sai, hãy đối chiếu với kết quả chấm điểm".
- [x] **Giữ kết quả theo lần nộp.** Bấm ẩn/xem lại dùng kết quả trong memory, không gọi lại. Scope gồm auth/attempt/feedbackRecordedAt/feedbackRevision; đổi scope hoặc đăng xuất xóa nội dung và bỏ response muộn. Không lưu câu trả lời vào localStorage.
- [x] **Lượt còn lại có điều kiện.** Component đọc quota nếu response có cung cấp. Panel chat dùng quota chung từ backend; endpoint explain chuyển tiếp chưa công bố quota người dùng riêng, UI không suy số lượt từ budget toàn hệ thống.
- [x] **Lỗi429/503/mạng.** Lỗi nằm trong khối feedback; retry do người dùng chủ động. Backend giữ mã phân biệt hết lượt/gửi nhanh; không phát thêm toast lỗi500 chung cho request này.
- [x] **Accessibility.** Nội dung có `aria-live="polite"`, nút có `aria-busy`/`aria-expanded`; khóa click lặp trong lúc chờ.

Từ BE-06 (13/12/2026), explain không gọi AI: server soạn lời giải thích từ kết quả
chấm (`provider: "deterministic"`) và UI hiện nhãn “Giải thích từ kết quả chấm”. `LAB_REVIEW`
qua queue/context đầy đủ vẫn là hạng mục backend riêng, không được giả lập ở UI.

---

## B. Panel "Trợ lý lab" (gợi ý trong lúc đang làm bài)

> Endpoint R1 đã có ở `/api/lab-attempts/:attemptId/ai`; FE-02 đã nối contract thật,
> bổ sung history/feedback và đặt lại hội thoại. Test doubles chỉ thuộc harness
> kiểm thử; runtime sản phẩm chỉ đăng ký Gemini.

### B.1. Điểm vào

- Nút **"Trợ lý AI"** ở thanh session, cạnh **"Thành tích"**, mở bằng `secondaryPanel`.
- Liên kết **"Hỏi trợ lý"** trong thanh gợi ý tĩnh.

### B.2. Nội dung panel

| Thành phần                         | Mô tả                                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Ô câu hỏi và 3 chế độ              | Ô câu hỏi là chính; "Gợi ý", "Kết nối", "Giải thích" chọn intent R1. Thiết bị/mức gợi ý nâng cao thu gọn |
| Chọn thiết bị và đích              | Tái dùng `deviceId`, `destination`; bắt buộc chọn đích khi phân tích kết nối                         |
| Cấp gợi ý 1 → 2 → 3                | Học viên chủ động bấm "Gợi ý chi tiết hơn"; không tự động lộ đáp án                                  |
| Thẻ trả lời                        | Tóm tắt, danh sách bằng chứng (thiết bị, interface, quan sát), bước kiểm tra tiếp theo               |
| Lệnh gợi ý                         | Hiển thị dạng code kèm nút **Sao chép**; không có nút "Chạy"                                         |
| Badge "Dựa trên cấu hình trước đó" | Hiện khi state lab đã đổi sau lúc hỏi; kèm nút "Kiểm tra lại" tạo yêu cầu mới                        |
| Trạng thái chờ                     | State riêng của panel, không đụng `busyRef`                                                          |
| Lượt còn lại hôm nay               | Lấy từ API quota                                                                                     |
| Đánh giá 👍 / 👎                   | Kèm lý do ngắn (sai, không hữu ích, lộ đáp án, khó hiểu)                                             |
| Thông báo dữ liệu                  | Disclosure ngắn, đọc lại được; không chấm điểm hoặc tự chạy lệnh                                   |
| Thiếu dữ liệu / chưa hỗ trợ        | Nhãn kết luận, giải thích và nút "Bổ sung thông tin" chuyển tới chọn nguồn/đích, focus ô câu hỏi      |
| Chỉnh chiều rộng                   | Kéo mép trái, phím mũi tên/Home/End hoặc nút Thu hẹp/Mở rộng/Mặc định; lưu riêng số đo               |

### B.3. Các trạng thái cần thiết kế

| Trạng thái                            | Hiển thị                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------- |
| Chưa hỏi                              | Ba nút ý định + giới thiệu ngắn                                            |
| Đang chờ                              | Skeleton / "Đang phân tích…", có thể hủy panel mà không ảnh hưởng terminal |
| Thành công                            | Thẻ trả lời + 👍/👎                                                        |
| Cũ (stale)                            | Thẻ trả lời kèm badge "cấu hình trước đó" + nút "Kiểm tra lại"             |
| Lịch sử hệ thống cũ                   | Giữ nhãn nguồn hệ thống; không sinh fallback mới                            |
| Hết lượt (429)                        | Số giờ/phút tới lúc reset; không có nút gửi                                |
| AI tắt hoặc lab chưa hỗ trợ (503/403) | Giải thích ngắn, ẩn ba nút ý định                                          |
| Lỗi mạng                              | Giữ nội dung đã chọn, nút "Thử lại"                                        |

Khi có câu trả lời, thẻ trả lời là xác nhận trực quan. Vùng trạng thái vẫn thông báo
“Đã trả lời.” cho trình đọc màn hình và không chiếm chỗ trong hội thoại.
Ngày 22/11/2026, 25 test trợ lý đạt. Chromium với dữ liệu kiểm thử xác nhận
trạng thái chờ và lỗi hiển thị, còn thông báo hoàn tất được ẩn trực quan ở
1440 px giao diện sáng và 375 px giao diện tối.

Tiến trình của lượt gần nhất dùng các sự kiện gửi, xếp hàng và xử lý đã nhận.
Nhãn đang chạy giữ shimmer, các bước đã qua hiện dần và cuộn theo bước mới
trong vùng giới hạn chiều cao. Khi có kết quả, vùng này thu lại thành nút
“Các bước xử lý” ngay trên thẻ trả lời. Nút mở bằng Enter/Space và hệ điều hành
có thể tắt chuyển động bằng `prefers-reduced-motion`. Danh sách chỉ giữ trong
phiên đang mở; phản hồi lỗi hoặc hủy giữ thông báo riêng.

Đã kiểm bằng 25 test panel, 25 test browser controller và Chromium 1440 px
(sáng) / 375 px (tối, giảm chuyển động). Kiểm bản dựng với fixture cục bộ.

Câu trả lời mới hiện lần lượt phần giải thích, các bước và câu kiểm tra khi
đã nhận kết quả hợp lệ. Thẻ giữ kích thước trong suốt hiệu ứng. Nguồn, lệnh
có thể sao chép và đánh giá xuất hiện ngay sau phần chữ. Trình đọc màn hình
nhận đoạn văn đầy đủ một lần; lịch sử và chế độ giảm chuyển động hiện ngay
chữ cùng các nút. Chromium đã kiểm thứ tự, kích thước và focus ở 1440/375 px.

---

## C. Điểm nối với UI cũ

- **Làm nổi bật thiết bị:** khi bằng chứng nhắc tới một thiết bị, highlight trên topology bằng cơ chế pulse hiện có. Không sửa dữ liệu topology để highlight.
- **Vô hiệu hóa đúng lúc:** tắt khi `replay` đang bật, `isPreview`, hoặc attempt không còn `IN_PROGRESS`. Luồng hiện tại tập trung thực hành cá nhân; phân quyền server và phạm vi hội thoại riêng từng người vẫn được giữ.
- **Dọn state:** reset panel khi đổi attempt, đổi tài khoản, đăng xuất.
- **Không auto-scroll** khi học viên đang đọc nội dung cũ.
- **Mobile:** panel chạy dạng ngăn kéo hoặc modal vì bố cục lab đã chật.
- **Nội dung do AI sinh:** chỉ render văn bản thường hoặc Markdown giới hạn; không bật raw HTML, không nhúng ảnh từ xa. (Khối giải thích hiện tại đã dùng thẻ `<p>`, giữ nguyên cách này.)
- **Câu hỏi vừa gửi:** hiện trong log ngay, dùng ID client và thay bằng bản server theo requestId; xóa ô soạn sau ACK. Nội dung chưa xác nhận không được ghi xuống storage.
- **Mức gợi ý:** nút "Gợi ý chi tiết hơn" gửi yêu cầu mức kế tiếp; luôn hiển thị mức thực tế server cho phép.

---

## D. Phía admin — đã triển khai

Trong `src/frontend/src/features/admin/pages/Labs.js`:

- [x] Tab **Trợ lý AI** trong trình sửa lab: bật/tắt theo lab và bấm Lưu cấu hình AI để áp dụng.
- [x] Lượt yêu cầu, chi phí đã ghi nhận và số call chưa quyết toán lấy từ PostgreSQL, đúng environment. Không biến usage chưa biết thành chi phí0.
- [x] Số đánh giá Hữu ích/Chưa hữu ích theo lab từ `ai_feedback`.
- [x] Kiểm role ADMIN và session hiện tại từ DB; version settings chặn ghi đè từ tab cũ. Công tắc chỉ sửa `disabledLabIds`, không mở cohort hoặc tăng cap, không đổi version provider policy của request đang chạy ở lab khác.

Lab mới cần lưu trước; lab không phải CLI hoặc chưa có policy sẽ không có toggle
ghi được. Bật lại vẫn cần máy chủ đang bật và tài khoản thuộc cohort hiện hành.

---

## E. Luồng bất đồng bộ bắt buộc ở R1

Các mục dưới đây dùng trong luồng R1 đã chốt; triển khai theo FE-02 và các endpoint backend tương ứng:

- [x] Lịch sử chat phân trang cursor, giữ neo cuộn khi tải câu hỏi trước.
- [x] Đặt lại hội thoại: xác nhận rồi DELETE conversation với epoch hiện tại. Xóa message/feedback/snapshot/provider text trong transaction, tăng epoch; request đang chạy bị đánh dấu DELETED. Giữ ID, usage và reservation để quyết toán receipt muộn. Không xóa hội thoại của thành viên khác.
- [x] Hủy request đang chạy, không chạy lại generation khi mất ACK.
- [x] Polling/recovery theo ID ổn định, mỗi tab đọc request server; đóng/ẩn/offline dừng IO.
- [x] Xử lý `recoveryEpoch`, `AI_RECOVERY_RECONFIRM`, epoch đổi từ tab khác; không hiển thị nội dung cũ trong scope mới.

Chat tự do không giới hạn ý định vẫn ngoài R1. Mục A có thể cải thiện nút cũ trong giai đoạn chuyển tiếp; khi tích hợp `LAB_REVIEW` phải đi qua request/quota chung, không mở thêm đường gọi model có phí trực tiếp.

---

## F. Gợi ý cấu trúc file

```text
src/agent/browser/
  components/AiLabPanel.jsx      # panel, composer, hint level và trạng thái
  components/AiMessage.jsx      # text/bằng chứng/copy/feedback
  hooks/useAiLabAssistant.js     # scope + subscription/lifecycle
  state/assistantController.js  # ID, reconcile, poll, cancel, history
  api/aiLabApi.js               # HTTP + strict contract
  styles/AiLab.css              # token lab, desktop/mobile
  components/FeedbackExplanation.jsx # loading/cache/lỗi riêng cho explain chuyển tiếp
  components/AdminLabAi.jsx     # công tắc và số liệu thật theo lab
  hooks/usePanelWidth.js        # resize bằng kéo/bàn phím/nút
src/frontend/src/features/labs/components/AiLabAssistant.jsx # bridge Dialog/API URL
src/frontend/src/features/labs/components/CliLabWorkspace.js # hai điểm mở/props
src/agent/node/conversation.js   # history cursor + feedback có kiểm quyền
src/agent/node/admin.js          # per-lab policy + thống kê DB, kiểm ADMIN
```

- Load lazy cho panel để không tăng bundle ban đầu.
- Dùng token màu/khoảng cách của `src/frontend/src/features/labs/styles/CliLabTokens.css` để khớp theme dark/light hiện có.

---

## G. Thứ tự thực hiện đề xuất

1. [x] Mục A (sửa nút "Giải thích kết quả") — giữ endpoint chuyển tiếp hiện có.
2. [x] Dựng `AiLabPanel` và các trạng thái R1; dữ liệu tổng hợp chỉ ở test harness.
3. [x] Nối contract HTTP/backend/quota/recovery và Gemini thật; giữ gate cohort hiện hành.
4. [x] Chọn thiết bị từ bằng chứng, đánh giá và thông báo dữ liệu lần đầu.
5. [x] Test component/controller và hồi quy workspace; chặn replay/preview, reset auth/attempt.
6. [x] Admin: công tắc theo lab, thống kê chi phí/lượt/feedback và kiểm quyền.

## H. Tiêu chí nghiệm thu UI

Các tiêu chí được kiểm bằng component/controller, PostgreSQL riêng và browser
harness dùng component thật. UI test không gọi provider có phí; không thêm mock
endpoint vào ứng dụng. Kết quả nghiệm thu được ghi ở mục I sau kiểm cuối.

- Bấm "Giải thích kết quả" hoặc hỏi trợ lý không làm terminal bị khóa.
- Người dùng luôn phân biệt được nội dung từ AI với nội dung dự phòng của hệ thống.
- Không có nút nào tự chạy lệnh từ gợi ý của AI.
- Nội dung cũ được đánh dấu rõ khi cấu hình lab đã thay đổi.
- Hết lượt, AI tắt hoặc lỗi mạng đều có thông báo rõ và không làm hỏng phần lab còn lại.
- Đổi attempt hoặc đăng xuất không để lộ nội dung của phiên trước.
# Cập nhật UI và runtime — 29/10/2026

Panel mặc định440px, điều chỉnh320–680px theo phần màn hình còn lại, nội dung15px/line-height1.7; header gọn
với quota, disclosure dữ liệu đóng mặc định. Hội thoại tách câu hỏi, summary,
bước tiếp theo, CLI có sao chép và kiểm chứng; composer dùng ba nút chọn chế độ
gọn, textarea chính và tùy chọn thiết bị/mức gợi ý thu gọn. Mobile dùng Dialog chung,
control nhập16px, focus/Escape và vùng cuộn độc lập. Giữ màu lab hai theme.

Runtime chỉ chạy Gemini bằng key phía server. Node/Python/launcher/setup từ chối
mode fake cũ; “Giải thích kết quả” trả503 khi provider lỗi thay vì dựng nội dung
thay thế. Test doubles chỉ được import trong kiểm thử. Lịch sử trả lời cũ vẫn
được gắn nguồn hệ thống, không đổi thành câu trả lời AI.

## I. Kiểm chứng đợt hoàn thiện29/10/2026

- 235 test Node AI và35 test frontend (4suite) đạt; gồm loading không khóa CLI,
  cache theo lần nộp, auth/attempt/response muộn, lỗi429/503/network, resize và
  giữ chiều rộng ưa thích khi chuyển sang mobile, thiếu dữ liệu và admin toggle.
- PostgreSQL riêng:17constraint test fresh +17upgrade +47HTTP/lifecycle/Python
  integration đạt. Đặt lại qua DELETE HTTP có kiểm body/epoch/quyền; receipt
  đến muộn vẫn quyết toán5microUSD của provider tổng hợp và không tạo lại text.
  Hội thoại thành viên khác còn nguyên. Công tắc admin kiểm role từ DB, giữ
  cohort/limits/provider policy version và chặn ghi đè từ tab cũ.
- 78 test CLI đạt;1DB integration opt-in skip. Build production, ESLint và kiểm
  boundary đạt. Các bài kiểm đợt này không gọi provider có phí hoặc reset ledger.
- Browser dùng harness riêng với component thật; dữ liệu/endpoint tổng hợp chỉ
  nằm trong `.tmp/ai-complete-20261029`, không được đóng gói vào app. Evidence
  gồm log, ảnh và số đo responsive. Không thay cấu hình quyền/policy DB ứng dụng.

Giới hạn: quota riêng của explain và context LAB_REVIEW đầy đủ vẫn phụ thuộc
backend chuyển tiếp đã nêu ở A; UI không suy đoán số liệu. Chưa kiểm screen reader
hoặc bàn phím ảo trên thiết bị thật; không xem test harness là bằng chứng E2E với
tài khoản production. Gemini thật đã được xác minh ở lượt trước, đợt này giữ
provider/key/model/cap hiện có.

## Bảng Tùy chọn trong panel nhúng — 23/11/2026

Bảng mở phía trên hàng điều khiển và co theo chiều rộng hàng. Khi nằm trong
composer, bảng căn theo mép trái của hàng. Khi composer bị ẩn, bảng căn phải
theo hàng Tùy chọn. Mục thông tin dữ liệu và nút đặt lại đều nằm trong panel.

Chromium với markup mẫu và CSS của ứng dụng xác nhận bảng vừa panel từ 230 px
đến 590 px ở cả hai theme, trên viewport 375 px và 1200 px. Enter mở và đóng
bảng, Space mở mục thông tin, Tab đưa focus tới nút đặt lại. Bộ 25 test React
của Trợ lý AI đạt, gồm Escape và focus hộp xác nhận. Bundle trên localhost đã
phục vụ CSS mới.

## Chuyển giao diện HTML tham chiếu sang React — 24/11/2026

Mẫu đính kèm được chuyển sang React 18/JSX và CSS trong `@ccna/agent-ui`.
Tab Mục tiêu/Trợ lý dùng nền bo tròn, câu hỏi căn phải với nền tím, phần trả
lời đặt cạnh avatar hiện có. Composer gồm ô nhập, thiết bị, cách trợ giúp và
nút gửi/dừng; chân panel có ba vạch mức gợi ý, Tùy chọn và quota từ API.
Theme tối dùng cùng bố cục. Icon trong `AiIcon.jsx` và avatar `DroidAvatar.jsx`
giữ nguyên SHA-256 trước/sau đợt chuyển giao diện này.

Nút Hội thoại mới dùng hộp xác nhận đặt lại hiện có, trả focus về nút gọi khi
hủy/Escape. Frontend truyền adapter `createPortal` để đặt nút vào header của
workspace; gói agent không thêm dependency renderer. Nút sao chép câu trả lời
lấy nội dung và lệnh đang hiển thị, cùng các nút sao chép từng lệnh/đánh giá sẵn
có. CSS mới nằm riêng trong `AiLabSurface.css`, chỉ áp dụng cho panel.

Các lựa chọn vẫn nối với controller thật: gửi, hủy, lịch sử, ngữ cảnh lab,
đánh giá và hạn mức. Các bước xử lý lấy từ trạng thái yêu cầu. Kịch bản lỗi,
topology và câu trả lời giả trong HTML chỉ là tham chiếu, không vào ứng dụng.

Kiểm chứng: 28 test React đạt, gồm luồng portal/xác nhận/Escape và sao chép
toàn bộ câu trả lời. Kiểm boundary đạt 2.322 import/asset trong 544 file;
Prettier và kiểm whitespace đạt. Chromium chạy component thật với API tổng
hợp tại origin riêng: sáng/tối, trống/chờ/trả lời/lỗi/hết lượt/không giới hạn,
menu ở chiều rộng 320/375/428/1200 px, màn hình cao 480 px, chọn thiết bị đích,
mức gợi ý, đánh giá, focus và reduced motion. Menu vẫn nằm trong panel khi
composer ẩn do lỗi dịch vụ. Ảnh/log ở `.tmp/assistant-ui-20261124`.

Đây là kiểm chứng giao diện với dữ liệu tổng hợp; đợt cập nhật này không gọi
Gemini thật hoặc phát hành production. Web local `http://localhost:3000` trả 200.
Production build hoàn tất với exit 0; Node có cảnh báo deprecation `fs.F_OK`
từ toolchain hiện tại, không có lỗi biên dịch.

## Bỏ menu dưới ô nhập và giữ panel khi đổi tab — 24/11/2026

Theo yêu cầu tiếp theo, bỏ mục Tùy chọn khỏi composer và footer khi lỗi; bỏ
state và CSS riêng của menu. Hội thoại mới tiếp tục dùng nút ở header với
xác nhận và trả focus. Hàng dưới ô nhập giữ mức gợi ý và quota.

Panel chỉ hiện trạng thái tải ban đầu khi chưa có capabilities. Khi quay lại
tab trình duyệt, controller vẫn xác thực và đồng bộ capabilities/quota/lịch sử,
nhưng nội dung đã có vẫn hiển thị. Hiệu ứng hiện câu trả lời kết thúc sau khi
nhóm hành động xuất hiện, sau đó bỏ các phần tử reveal để không phát lại khi
panel từ `display:none` trở lại. Bỏ animation gắn thường trực vào mọi message.
Workspace vẫn giữ panel/loader đã mount khi chuyển tab trong lab.

37 test React panel/loader đạt; build exit 0; boundary/Prettier/whitespace đạt.
Chromium kiểm đổi tab nội bộ 5 lần: cùng DOM câu trả lời/ô nhập, draft và mức
gợi ý không đổi, module/capabilities/create chỉ gọi một lần, không có loader
hoặc reply animation chạy lại. Kiểm theme tối 320/375 px không tràn ngang.
Visibilitychange tổng hợp giữ snapshot khi đồng bộ nền và không gửi câu hỏi
mới. Headless Chromium vẫn báo visible khi đổi page, nên chưa kiểm được sự
kiện đổi tab thật của trình duyệt người dùng. Log/ảnh `tab-react.log`,
`visibility-react.log`, `tabs-retained-*.png` trong `.tmp/assistant-ui-20261124`.

## AI Message hai cột và accordion trong nội dung — 24/11/2026

AI Message dùng Flexbox với robot SVG indigo 28×28 và cột nội dung `flex:1`,
`min-width:0`, gap 10px. Accordion được ghép bằng children vào đầu cột nội
dung; trạng thái pending dùng cùng bố cục. Tách việc ghép JSX khỏi controller:
không còn một entry ACTIVITY đứng riêng toàn chiều rộng phía trên message.

Accordion giữ `working`, `steps`, `visible`, state `open` và danh sách recorded
hiện có. Khi xử lý, spinner CSS 14px đứng cạnh trạng thái thật và danh sách
bullet mở sẵn. Khi xong, nhãn Đã kiểm tra (X bước) đi với tick xanh, thu gọn
và cho phép mở lại. Grid track không có padding nên không để khoảng trống khi
đóng; chevron quay 180°, spinner dừng khi panel ẩn hoặc reduced motion.

Bỏ tên trợ lý in đậm và focus tag lặp; giữ badge 11px, bằng chứng trong mục
Dữ liệu đối chiếu và hành động chọn thiết bị. Chữ chính 14px/1.65; inline
code/bold/emphasis dựng bằng React nodes và giữ timing reveal theo offset ký
tự. Không dựng HTML của provider. Callout Kiểm tra lại dùng nền indigo, viền
trái 3px và icon check; ghi chú hạ xuống 11.5px. Toolbar gộp Sao chép, Tạo lại
và đánh giá; gợi ý mức tiếp theo vẫn hoạt động. CopyButton và `onRecheck` giữ
nguyên: Tạo lại kiểm tra với cấu hình hiện tại bằng callback cũ, không thêm
API hoặc tự gửi lại câu hỏi. Các props cũ tiếp tục được nhận, children chỉ dùng
để ghép giao diện nội bộ. Không thêm Tailwind hoặc dependency mới.

38 test React panel/loader đạt, gồm streaming qua mock events, collapse,
Markdown/XSS, payload recheck, copy, feedback và chuyển tab. Build exit 0;
boundary/Prettier/whitespace đạt. Chromium kiểm sáng/tối tại 320/375/428 px:
không tràn ngang, avatar đúng 28×28, accordion/prose cùng mép trái, fold đóng
cao 0, padding-bottom của history đúng 24px dù có CSS workspace. Kiểm Enter,
Space, reduced motion, click chữ Sao chép và ba lần chuyển tab giữ draft.
Ảnh `message-thinking.png`, `message-done.png`, `message-dark-mobile.png` và log
`message-react.log` ở `.tmp/assistant-ui-20261124`. Dùng API tổng hợp, không
gọi Gemini hoặc phát hành production trong đợt UI này.

## Khôi phục icon chat xanh lá có chuyển động — 24/11/2026

Theo yêu cầu tiếp theo, avatar trong chat dùng lại `DroidAvatar` appearance
flower xanh lá cho trạng thái trống, đang xử lý và câu trả lời. Khung hai cột
và accordion giữ nguyên; icon trên header và component DroidAvatar không đổi.
Avatar nhận busy/visible, bật animation có sẵn và nhấp nhô nhẹ 2px/3° trong
chu kỳ 3 giây. CSS chỉ chạy khi data-paused=false; viewport visibility,
IntersectionObserver và reduced motion tiếp tục dừng chuyển động/canvas.

41 test React panel/avatar đạt, build exit 0, boundary đạt. Chromium xác nhận
canvas đúng appearance/state, animation tiến giữa hai frame, pause khi ẩn tab
và khi reduced motion; không phát sinh yêu cầu AI mới. Kiểm sáng/tối ở
428/375 px, frame 28px không đổi và không tràn ngang. Log/ảnh `flower-*` ở
`.tmp/assistant-ui-20261124`, dùng API tổng hợp.

## Điểm nối giải thích kết quả ở footer Mục tiêu — 24/11/2026

FeedbackExplanation nhận thêm slot `buttonIcon` từ frontend để đặt Sparkles
trong nút; nội dung trả lời có thể nhận focus khi cuộn trong footer. Giữ
state, cache, cancellation, load callback và scope theo submission hiện có.
Clipboard hook thêm tham số timeout tùy chọn thứ tư; mặc định vẫn 1400ms,
chỉ Copy all của lệnh mẫu dùng 1500ms. Kiểm hồi quy feedback/clipboard và các
component Mục tiêu: 27 test/6 suite đạt, build và boundary đạt. Chi tiết và
giới hạn kiểm chứng ở [báo cáo workspace](../ui-ux/lab-workspace.md).
