# Quyền dùng Trợ lý AI trên app local

Ngày cập nhật: 23/11/2026.

## Cấu hình đang áp dụng

Theo yêu cầu ngày 23/11/2026, app local chạy `app-gemini` trong `admin-test`
không giới hạn số lượt theo phút/ngày, số lượt toàn đợt hoặc ngân sách tổng.
Panel hiển thị **Không giới hạn**. Runtime server tự chọn chế độ này khi chạy
ngoài production; browser không được chọn chế độ quota. Bộ ledger 26 lượt cũ
được giữ để tra cứu, không còn chặn app local. Bài kiểm thử live cô lập
`python-gemini` vẫn có ledger riêng theo kế hoạch thử nghiệm của bài đó.

Production giữ **20 lượt/ngày/học viên**, reset lúc 00:00 UTC (07:00 Việt Nam).
Quota tính riêng cho từng tài khoản, dùng chung giữa các lab của tài khoản.
Các giới hạn ngân sách chung đã duyệt cho production vẫn áp dụng, nên hệ thống
có thể tạm dừng khi hết ngân sách trước khi học viên dùng hết quota cá nhân.

Cả hai môi trường tiếp tục kiểm quyền truy cập, một yêu cầu đồng thời mỗi
tài khoản, số slot xử lý và giới hạn token/chi phí mỗi câu. Local vẫn ghi
reservation và chi phí thực trong DB. Trần lưu trữ của bucket tăng vừa đủ cho
reservation mới để giữ đúng ràng buộc SQL, không đặt số quota giả rất lớn.
Không đổi schema/migration hoặc policy production.

Những giới hạn local 20/26 lượt và ngân sách được ghi bên dưới là lịch sử kiểm
thử trước yêu cầu mới này. Lỗi HTTP 503 từ Gemini là vấn đề riêng với provider,
không được coi là đã sửa bằng thay đổi quota.

Đã kiểm 282 test Node, 20 PostgreSQL, 82 contract Python và 27 React. Local
hoàn thành 28 câu mô phỏng qua admission → claim → receipt → settlement dù
quota/ngân sách cũ đã chạm trần. Production chặn câu thứ 21, reset về 20 ở ngày
mới và giữ quota riêng giữa tài khoản. Chromium kiểm nhãn/câu trả lời mẫu ở
375/1200 px, theme sáng/tối. API quota của STUDENT trên localhost trả 200 với
`unlimited=true`; đọc policy production xác nhận v13, `userDay=20`. Đã khởi động
lại local; không gọi Gemini thật hoặc deploy production trong lượt thay đổi này.

## Quyền học viên trên localhost

### Độ trễ câu “bạn là ai” ngày 23/11/2026

Request `92d3d61d-bba0-4cfa-b7b0-e72861073679` có receipt
`GEMINI_HTTP_503`. Outbox đo 33,8 giây từ dispatch đến receipt và 22,3 giây
từ receipt đến trạng thái cuối. Đó là lượt bị lỗi provider và chờ thừa trong
app. Theo [hướng dẫn của Google](https://discuss.ai.google.dev/t/handling-429-503-errors-from-the-gemini-api/124640),
503 có thể xảy ra do dịch vụ quá tải, độc lập quota tài khoản.

Đã sửa finalize cho receipt OUTCOME_UNKNOWN nhận được để kết thúc lượt hỏi
ngay khi xử lý receipt. Chi phí chưa biết vẫn giữ dự phòng, slot giữ đến hạn,
không tự gửi lại generation. Lượt chưa nhận receipt vẫn theo deadline/grace.
Sửa thêm nhận diện timeout pg pool để worker không dừng launcher vì lỗi DB
tạm thời. 283 test Node và 22 PostgreSQL đạt, gồm hai ca worker/sweeper nhận
503 sớm. Local đã chạy lại; quota/capabilities trả 200. Chưa gọi Gemini mới
để xác nhận lỗi 503 đã hết, chưa phát hành các thay đổi này lên production.

Policy `admin-test` phiên bản 3 cho phép mọi tài khoản STUDENT đang hoạt động
dùng Trợ lý AI trên ba lab CLI đã xuất bản `EIGRP01`, `ITN 01` và `ITN 02`.
Ứng dụng vẫn kiểm tra tài khoản, phiên đăng nhập, quyền vào lab và quyền truy
cập lượt thực hành. Policy được đọc từ DB theo từng yêu cầu. Nạp lại trang lab
để giao diện lấy quyền mới. Lệnh `pnpm ai:admin:enable --apply` ghi policy
ADMIN của quy trình kiểm thử bên dưới và sẽ bỏ quyền STUDENT vừa cấp.

Trên localhost, học viên kiểm thử nhận HTTP 403 trước khi cập nhật và HTTP 200
sau cập nhật cho capabilities và quota. ADMIN nhận 200, khách nhận 401 và yêu
cầu vào lượt thực hành người khác nhận 404. Bảy test quyền truy cập đạt. Policy
production ở phiên bản 13 tại thời điểm kiểm.

Ở lần cấu hình trước, giới hạn Gemini local tăng từ 20 lên 26 lượt cho cả
đợt thử. Chi phí dự phòng tối đa là 0,0988 USD cho 26 lượt, trong trần 0,10 USD.
Hạn mức từng tài khoản là 20 lượt/ngày. Ledger tiếp tục tính 20 lượt đã dùng.
API, Python và worker đã khởi động lại. Kiểm ngân sách, 25 test Node và tái
kiểm bước chuẩn bị của hai yêu cầu trước đều đạt. Còn 6 lượt Gemini local sau
kiểm tra.

### Kiểm luồng trả câu trả lời sau khi tăng thời gian chờ callback

Launcher `app-gemini` chờ callback từ Node tối đa 10 giây, trong thời hạn của
yêu cầu. Launcher `python-gemini` cho DB kiểm thử riêng đặt 3 giây. Ca mô phỏng
thành công khi claim và receipt mỗi bước mất hơn 3 giây. Kiểm thử đạt 326 test
Python, 15 test Node và 25 test React, gồm hiển thị câu trả lời mẫu.

Một lượt thật trên lab ITN 02 đi qua `countTokens` (0,75 giây) và nhận quyền gọi
(2,68 giây). `generateContent` trả HTTP 503 sau 41,02 giây. Python gửi receipt
thành công trong 1,92 giây và backend ghi `GEMINI_HTTP_503`. Lượt kết thúc với
`OUTCOME_UNKNOWN`, thiếu câu trả lời để hiển thị. Ledger giữ một lượt dự phòng
cho yêu cầu đó và còn một lượt khả dụng tại thời điểm kiểm.

### Lịch sử kiểm giới hạn dùng chung trước chế độ không giới hạn

Khi ledger local đã hết lượt, API quota và API gửi câu mới trả
`AI_BUDGET_PAUSED`. Giao diện báo giới hạn dùng chung, dừng nhận câu hỏi mới
và tải lịch sử đã lưu. Khi còn lượt, nhãn ở cuối ô nhập hiển thị quota theo
ngày của tài khoản.

Đã kiểm trên localhost với 26 lượt đã dùng. Capabilities, lịch sử và kết quả đã
lưu trả 200. Quota và câu hỏi mới trả 503. Lượt kiểm bị từ chối không tạo
request hoặc ghi thêm vào ledger. 26 test React và 139 test Node đạt.

## Thiết lập kiểm thử ADMIN ngày 28/10/2026

ADMIN hiện tại trong database được dùng bốn ý định trợ lý trên CLI lab đã xuất bản
của mình hoặc lab mình là thành viên. Không cần thêm từng admin/lab vào cohort.
Trong môi trường dev `admin-test`, admin có thể mở và nộp lab còn bị khóa bởi
lộ trình để kiểm thử. Quyền khóa học/bài học và dữ liệu của người khác giữ theo
quy tắc ứng dụng.

## Test ngay

Backend cổng5500, Python cổng8001 và worker Gemini đã được chạy; frontend hiện tại ở
<http://localhost:3001>. Đăng nhập tài khoản ADMIN đang có, mở **Labs → Làm lab
CLI → Trợ lý lab**. Có thể thử hỏi, gợi ý bước tiếp theo, chẩn đoán, lịch sử,
feedback và tải lại để phục hồi câu hỏi. Nếu dùng giao diện quản trị, chuyển
sang trang Labs của ứng dụng để có attempt thật; bản xem trước nháp không có
hội thoại AI.

Theo yêu cầu gọi thật ngày 28/10/2026, worker hiện là **app-gemini**, qua Node
queue → Python → Gemini → receipt/settlement. Model `gemini-3.5-flash-lite`,
prompt `gemini-r1-v2`; API trả `responseMode=LLM` khi nhận câu trả lời hợp lệ.
Hạn mức ADMIN: 2 câu/phút, 20 câu/ngày, 1 yêu cầu đang xử lý/admin và 1 slot
toàn môi trường. Ledger dùng chung với các lượt live trước: tối đa20 reservation
toàn đợt, $0,05/ngày, $0,10/tháng và toàn đợt. Không reset ledger khi đổi mode;
request lỗi/không rõ usage vẫn giữ mức dự phòng, không tự gửi lại generation.

Sau khi dừng app, chạy lại ở hai terminal riêng tại gốc repo:

```sh
pnpm dev:ai
pnpm start
```

`dev:ai` quản lý backend → Python → worker, chờ readiness trước mỗi giai đoạn.
Nếu backend đang chạy, dùng `pnpm dev:ai --existing-backend`; không chạy thêm worker/Python
thủ công cùng lúc. Ctrl+C chỉ dừng những tiến trình do launcher tạo. Các lệnh riêng
`pnpm server`, `pnpm ai:python`, `pnpm ai:worker` vẫn dùng được để gỡ lỗi.
Chỉ chạy `node src/backend/src/Server.js` chưa đủ để AI trả lời: HTTP nhận câu hỏi,
worker lấy từ hàng đợi và Python mới gọi Gemini. Nếu status `QUEUED` kéo dài, kiểm tra
worker và `http://127.0.0.1:8001/health/ready`. Readiness Python xác nhận cấu hình,
không tự gọi model hay chứng minh provider đang đáp ứng.

## Cấu hình có thể chạy lại

```sh
pnpm ai:admin:enable --gemini
pnpm ai:admin:enable --gemini --apply
```

Lệnh đầu chỉ kiểm tra. Lệnh `--apply` cấu hình `.env` đang có hiệu lực và duy
nhất policy `admin-test`; không đổi role, mật khẩu hoặc database URL. Schema AI
phải được migrate trước. Công cụ từ chối production, thiếu ADMIN hoặc file env
không được gitignore. Secrets mới sinh ngẫu nhiên, không in ra output; giữ nguyên
secrets/recovery epoch khi chạy lại. Bản cấu hình cũ nằm riêng trong `.tmp/admin-ai-setup/`.
Cấu hình hệ thống đặt trực tiếp bằng biến môi trường vẫn ưu tiên hơn file env.

Policy bật `eligibilityRules.adminAccess=true`, danh sách user/lab thông thường
rỗng và provider `local-gemini-v1`. Server dùng `AI_ENVIRONMENT=admin-test`,
`AI_WORKER_MODE=app-gemini`. Mode này chỉ bật ngoài production và cần key server
cùng model đã pin. `pnpm ai:python` nạp cấu hình server rồi chỉ chuyển service
secret/key cần thiết cho Python, không chuyển DATABASE_URL/JWT/owner secret.
Backend, Python và worker chạy riêng; restart khi thay cấu hình. Student vẫn cần
cohort thông thường. Đường `/explain` cũ vẫn dùng `LAB_AI_MODE=deterministic`;
mode Gemini này áp dụng panel **Trợ lý lab**, không bật thêm đường legacy có phí.

Setup cập nhật provider/version/budget và các trần quota bucket của riêng
`admin-test`, giữ counters/spend/reservations, role, session và recovery epoch.
Trần DB dự phòng5800 micro-USD/lượt; ledger bảo thủ3800 micro-USD/lượt với
800 output cộng thinking. Worker cấp cửa sổ55giây cho Gemini, vẫn bị chặn bởi
deadline60giây của request và JWT; fake giữ20giây. Python launcher dùng55giây
cho Gemini/25giây cho fake. Không tăng token cap hoặc retry model khi timeout.

Nếu chủ động quay về fake, lệnh không có `--gemini` vẫn kiểm tra/chọn
`app-fake` như trước. Không tự fallback từ mode Gemini sang fake; UI sẽ nhận
trạng thái thất bại/không rõ kết quả khi provider không hoàn tất.

Auth/session, account active, attempt owner/member, hội thoại riêng và kill
switch vẫn được kiểm tra. Role lấy từ DB ở admission và delivery, bỏ qua role
trong JWT. Admin bị demote hoặc mất quyền không nhận nội dung tiếp theo.

Tắt môi trường test bằng policy riêng:

```sql
UPDATE ai_runtime_policies
SET admission_enabled = false, dispatch_enabled = false,
    version = version + 1, updated_at = now()
WHERE environment = 'admin-test';
```

## Kiểm chứng fake trước khi chuyển Gemini

- 229 test AI offline đạt; 16 test learning path đạt, 1 integration opt-in không chạy
  trong lệnh unit. Lint, format và source boundaries đạt.
- PostgreSQL riêng: 17 fresh + 17 upgrade + 39 HTTP/lifecycle test/subtest đạt. Có
  kiểm ADMIN hiện tại, JWT role giả, demotion, khóa tài khoản, policy tắt,
  student bị khóa lộ trình, môi trường khác và lab nháp.
- Ba migration AI đã áp dụng trên DB ứng dụng: storage, worker và comment 1000 ký
  tự. Không reset/backfill dữ liệu học tập. Policy `admin-test` version 1 là policy
  mới duy nhất; chạy lại setup giữ nguyên env/secrets/policy version.
- Smoke HTTP trên app thật: ADMIN id1 mở lab EIGRP id1, tạo attempt riêng và gửi
  một câu hỏi test. Request COMPLETED/DETERMINISTIC, 1 fake call, receipt RECEIVED,
  chi phí 0, quota không còn reservation. Gửi lại cùng clientRequestId trả request
  cũ, không gọi thêm. History chứa kết quả; anonymous nhận401 và admin khác nhận404.
- So sánh toàn bộ attempt và số lệnh trước/sau câu hỏi: không đổi. Không gọi
  Gemini/Python hoặc thay mật khẩu/role tài khoản. Chưa kiểm browser ↔ Gemini
  trong lần cấp quyền này.

Evidence local: `.tmp/admin-ai-20261028/` gồm smoke.json, setup-idempotence.json,
log migration và regression. Cluster kiểm thử cổng55432 đã dừng; backend ứng dụng
và worker được giữ chạy để người dùng test.

## Kiểm chứng Gemini thật ngày 28/10/2026

- Node:233 test AI; Python:306 test; lint/format/boundaries đạt. DB riêng:
  17fresh +17upgrade +46HTTP/lifecycle/Python integration đạt, bao gồm mock
  Gemini success, output sai, usage thiếu và429. Không gọi Google trong các test này.
- Setup app chuyển policy `admin-test` từ version1 sang2, provider Gemini;
  chạy lại giữ nguyên env và policy version. Role/session, các counter quota và
  ledger4 lượt trước đều không đổi sau setup. Không đổi DB URL, migrate hoặc
  sửa tiến độ học tập. Model/giá standard đã đối chiếu với
  [Google](https://ai.google.dev/gemini-api/docs/pricing#gemini-3.5-flash-lite):
  $0,30/input và $2,50/output gồm thinking trên mỗi triệu token.
- Lượt đầu `b98c8606-6f59-4180-a70c-6ad16622085d` dừng
  `OUTCOME_UNKNOWN/UNRESOLVED` ở cửa sổ20giây cũ; không xóa hoặc gửi lại request,
  không giả định chi phí0. Đã đồng bộ worker/Python thành55giây trước lần kiểm mới.
- Lượt mới `f76ae445-2901-4159-b316-74db737d7575`, ADMIN1 trên attempt
  `279551be-7f90-4f8f-9a7e-066fcf849111` (ITN02), đạt `COMPLETED/LLM`.
  Gemini receipt `RECEIVED/FINAL`, input2076/output166/thinking0,
  1038micro-USD ($0,001038). Hỏi về default gateway, câu trả lời tiếng Việt có
  dẫn evidence của PC1/R1 và commandId được server xác minh.
- Replay cùng clientRequestId trả request cũ, một provider call cho request đó;
  state và command log không đổi, history đọc được. Ledger tổng6 reservation
  (gồm4 lượt cũ và lượt không rõ kết quả), còn14 theo trần20 tại thời điểm kiểm.
  Không reset ledger, không tự retry generation. Chưa kiểm browser ↔ Gemini
  hoặc đánh giá chất lượng model trên toàn bộ lab; không mở pilot học viên.

Evidence local mới: `.tmp/admin-gemini-20261028/setup-checks.json`,
`first-timeout.json`, `smoke.json`. Backend/Python/worker và frontend dev được
giữ chạy; cluster55432 chỉ phục vụ test riêng được dừng sau khi kiểm xong.

Phân tích tiếp về độ trễ, mốc thời gian từng chặng và thử tối ưu schema tại
[latency-analysis.md](latency-analysis.md). Kết quả thử chưa chứng minh giảm trễ
ổn định; schema đã trả về bản cũ và bổ sung phase tracing có opt-in.
# Cập nhật 29/10/2026: chỉ dùng Gemini thật

`pnpm ai:admin:enable` hiện luôn chọn `app-gemini` và yêu cầu `GEMINI_API_KEY`
phía server; thêm `--apply` để ghi cấu hình. `--gemini` vẫn được chấp nhận để
tương thích lệnh cũ. Chạy backend, `pnpm ai:python`, rồi `pnpm ai:worker`.
Các hướng dẫn `app-fake` bên dưới chỉ là lịch sử kiểm thử, không còn chạy được.
Không còn fallback ghép câu trả lời khi Gemini lỗi; quota và ledger cũ được giữ.
