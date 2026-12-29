# OPS-04 · Thử tải nhiều người cùng lúc

[Kế hoạch](../ai-lab-tasks.md#ops-04--thử-tải-nhiều-người-cùng-lúc) · [Backlog](../03-delivery-backlog.md) · [Kế hoạch tải và lớp chung IP](../04-quality-and-operations.md#5-xử-lý-lớp-học-dùng-chung-ip)

**Ngày:** 29/12/2026. **Kết quả:** hoàn thành bản gọn trên máy thử. Phần lab (gõ lệnh, xem trạng thái) chịu được 100 học viên, kể cả khi cả lớp đi chung một địa chỉ mạng. Ba lỗi làm cả lớp bị chặn hoặc hạn mức bị nhân đôi đã được sửa. Điểm nghẽn còn lại là AI: với 1 lượt gọi AI cùng lúc như policy production mẫu, AI chỉ đạt mục tiêu đến khoảng 20–30 học viên đang hỏi.

Không đụng Render, Supabase hay production. Có thêm một migration (bảng `rate_limit_counters`).

## 1. Cách thử

`src/agent/tests/load/`:

| File                                     | Làm gì                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stack.cjs`                              | Dựng PostgreSQL sạch (`ai_lab_be01_fresh_10ad`, chỉ trên 127.0.0.1), **2 backend** thật (5101, 5102), **2 worker AI** thật (mỗi worker có sweeper), dịch vụ Python thật với Google giả (trả lời sau 1,5 giây), và **Nginx** dùng đúng file `docker/nginx.scale.conf` (chỉ thay tên upstream Docker bằng 2 cổng local). `TRUST_PROXY=1` như `compose.yaml`. Giới hạn AI lấy từ `production-policy.example.json`: mỗi người 2 câu/phút, 20 câu/ngày, **1 lượt gọi AI cùng lúc**.        |
| `run.cjs`                                | Mỗi học viên ảo: đăng ký, đăng nhập qua Nginx, mở lab, xem trạng thái mỗi ~3 giây như trang lab, gõ lệnh CLI mỗi 6–15 giây, hỏi AI khoảng 2 phút một lần và theo câu trả lời. `--profile shared`: mọi học viên đi từ 127.0.0.1 (cả lớp chung wifi). `--profile distinct`: mỗi người một địa chỉ 127.0.1.N. Mỗi phản hồi được đếm theo loại, mã và **lớp trả lời** (`edge` = Nginx chặn, `app` = ứng dụng). Mỗi 5 giây lấy mẫu khoá DB, kết nối, hàng đợi AI, CPU/RAM từng tiến trình. |
| `run.cjs --check replicas`               | Một người gửi lệnh luân phiên thẳng vào 2 backend, nhanh hơn hạn mức 120 lệnh/phút, rồi hỏi AI 6 lần luân phiên. Thất bại nếu tổng được nhận vượt hạn mức.                                                                                                                                                                                                                                                                                                                            |
| `bench.cjs`                              | Chạy cả bộ, mỗi kịch bản trên stack và DB mới: `replicas`, 20/50/100 × khác/chung địa chỉ, 50 người không hỏi AI (mốc CLI), 50 người cùng vào trong 3 giây và hỏi AI liên tục.                                                                                                                                                                                                                                                                                                        |
| `policies/nginx.scale.before-ops04.conf` | Bản Nginx cũ, giữ để so.                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Chạy: `node src/agent/tests/load/bench.cjs --out <thư mục> [--duration 180]`. Cần PostgreSQL local (postgres/postgres), `uv sync --project src/agent/python --frozen` và `nginx` trong PATH.

**Máy thử:** máy cloud 4 vCPU Xeon 2,3 GHz, 15 GB RAM; PostgreSQL 16.16; Nginx 1.24; Node 22.24. Mỗi kịch bản 20 giây vào dần + 180 giây chạy. Code: nhánh `feat/ops-04` từ `developer` b17158a. Bản "trước" chạy cùng script trên `developer` b17158a với Nginx cũ. Kết quả thô: [ops-04/after](ops-04/after), [ops-04/before](ops-04/before).

## 2. Ba lỗi tìm thấy và đã sửa

| Lỗi                                                                                                              | Bằng chứng (trước sửa)                                                                              | Sửa                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Cả lớp bị coi là một người khi đăng nhập.** Đăng ký/đăng nhập giới hạn 10 lần mỗi 15 phút cho **một địa chỉ**. | Lớp 20 người chung wifi: chỉ 9 người vào được. Lớp 50: chỉ 10 người.                                | Theo địa chỉ: 200 lần/15 phút cho đăng ký, đăng nhập, Google (đủ cho ~50 người đăng ký và đăng nhập vài lần). Chống dò mật khẩu chuyển sang **từng tài khoản trên từng địa chỉ**: 10 lần/15 phút. Quên mật khẩu: 3 lần/giờ cho một email trên một địa chỉ, 30 lần/giờ cho cả địa chỉ.                                         |
| **Nginx coi cả lớp là một người.** `/api/lab-attempts/` giới hạn 4 yêu cầu/giây, dồn 24, cho một địa chỉ.        | 10 người lọt qua đăng nhập ở lớp 50 vẫn bị Nginx chặn 39 lần xem trạng thái, 25 lệnh, 5 câu hỏi AI. | Giới hạn chặt (4/giây, dồn 24) chuyển sang **từng học viên** (khoá theo token đăng nhập). Theo địa chỉ: 100/giây, dồn 400 (đủ cho lớp 100 người, đo được 45/giây). Toàn hệ thống: 300/giây, dồn 600. Lời từ chối của Nginx giờ là JSON `EDGE_RATE_LIMITED` có `X-Rate-Limit-Layer: edge`, cùng dạng lời từ chối của ứng dụng. |
| **Hạn mức bị nhân đôi qua 2 máy chủ.** Bộ đếm của express-rate-limit nằm trong RAM từng tiến trình.              | Một người gửi 240 lệnh trong một phút qua 2 backend: được nhận cả 240 (hạn mức 120).                | Mọi bộ đếm giờ nằm trong PostgreSQL (`rate_limit_counters`, một hàng cho mỗi khoá và cửa sổ, cập nhật bằng một câu upsert). Khoá có email được băm trước khi lưu. Lỗi DB thì cho yêu cầu đi qua (route vẫn cần DB, không biến sự cố DB thành khoá cả lớp). Sau sửa: 120 nhận, 120 bị chặn.                                    |

Hạn mức AI (2 câu/phút) đã nằm trong PostgreSQL từ BE-03: qua 2 máy chủ vẫn chỉ 2 câu được nhận, cả trước và sau.

**Lỗi thứ tư, tìm thấy khi chạy 2 worker:** worker nhận câu hỏi khi lượt gọi AI duy nhất đang bận thì đánh lỗi câu hỏi (`AI_RESULT_UNAVAILABLE`) thay vì cho chờ. Trước sửa, lớp 50 người: **25/71 câu hỏi AI báo lỗi**, dù một worker một mình sẽ trả lời được. Sửa: khi bước giữ lượt gọi báo hết chỗ và chưa gửi gì tới AI, worker trả câu hỏi về hàng đợi (`requeueBeforeDispatch`); câu hỏi giữ `startedAt` nên vẫn được nhận lại đến hạn chót của nó. Test tích hợp mới trong `worker.integration.test.js`. Sau sửa: 0 câu lỗi vì lý do này.

## 3. Kết quả sau sửa

| Kịch bản                     | Yêu cầu/giây | Vào được | Học viên bị Nginx chặn | Xem trạng thái p95 | Lệnh CLI p95 / p99 | AI xong / hết hạn / lỗi |  AI p50 / p95 | Hàng đợi AI lớn nhất | CPU mỗi backend |
| ---------------------------- | -----------: | -------: | ---------------------: | -----------------: | -----------------: | ----------------------: | ------------: | -------------------: | --------------: |
| 20, khác địa chỉ             |          8,6 |    20/20 |                      0 |               8 ms |         16 / 22 ms |              29 / 0 / 0 |   3,4 / 6,7 s |                    2 |             5 % |
| 20, chung địa chỉ            |          8,7 |    20/20 |                      0 |               8 ms |         15 / 20 ms |              33 / 0 / 0 |   3,3 / 6,4 s |                    2 |             5 % |
| 50, không hỏi AI (mốc CLI)   |         20,1 |    50/50 |                      0 |               7 ms |         14 / 22 ms |                       – |             – |                    0 |             8 % |
| 50, khác địa chỉ             |         21,7 |    50/50 |                      0 |               8 ms |         15 / 21 ms |              70 / 4 / 0 |  5,8 / 13,9 s |                    6 |            10 % |
| 50, chung địa chỉ            |         21,9 |    50/50 |                      0 |               9 ms |         17 / 25 ms |              71 / 1 / 0 |  6,2 / 13,3 s |                    5 |            11 % |
| 100, khác địa chỉ            |         44,8 |  100/100 |                      0 |               8 ms |         15 / 21 ms |             78 / 64 / 0 | 13,4 / 15,9 s |                   16 |            18 % |
| 100, chung địa chỉ           |         45,0 |  100/100 |                      0 |               7 ms |         13 / 19 ms |            104 / 48 / 1 | 11,9 / 14,8 s |                   14 |            17 % |
| 50 vào trong 3 giây, hỏi dồn |         38,3 |    50/50 |                      0 |               7 ms |         14 / 17 ms |            31 / 125 / 0 | 13,6 / 15,6 s |                   47 |            22 % |

"AI xong" đếm câu hỏi đã kết thúc trong lúc chạy; vài câu còn đang chờ khi hết giờ. Ở mọi kịch bản: 0 lần chờ khoá DB, tối đa 17 kết nối DB (2 backend + 2 worker, mỗi tiến trình tối đa 5), 0 lỗi mạng, RAM mỗi backend 240–400 MB.

Đọc bảng:

- **Lab không bị ảnh hưởng.** Ở 100 học viên, lệnh CLI p95 vẫn ~15 ms, CPU mỗi backend 17–18 %. So với mốc không AI (14 ms), hỏi AI làm lệnh chậm thêm 1–3 ms, trong mức cho phép (10 % hoặc 50 ms).
- **Chung một địa chỉ không còn khác gì khác địa chỉ.** 0 học viên bị chặn ở Nginx hay ứng dụng, ở cả 20, 50, 100.
- **AI là điểm nghẽn.** Với 1 lượt gọi cùng lúc và AI trả lời trong ~1,5 giây: 20 người hỏi 2 phút một lần thì 100 % xong. 50 người: 95 % xong, p95 13–14 giây (vừa dưới mục tiêu 15 giây). 100 người: 55–68 % xong, phần còn lại hết hạn sau ~10–12 giây chờ.
- **Hỏi dồn được đẩy lùi đúng cách.** 50 người vào trong 3 giây và bấm hỏi mỗi 5 giây: 90 lượt bị chặn đúng theo hạn mức cá nhân (`AI_USER_RATE_LIMITED`), câu hỏi vượt sức thì hết hạn trong hàng đợi. Không vượt lượt gọi, không vượt ngân sách, không tiến trình nào sập.
- 1 câu lỗi ở "100, chung địa chỉ" là `AI_PYTHON_UNAVAILABLE`: lượt gọi trong DB vừa được trả nhưng dịch vụ Python (chỉ nhận 1 việc) chưa kịp nhả. Xảy ra 1 lần trong khoảng 700 câu hỏi; ghi lại, chưa sửa (§5).

Nginx còn được kiểm riêng: 200 yêu cầu cùng lúc bằng **một** token → 25 đi qua, 175 nhận JSON `EDGE_RATE_LIMITED`. 1000 yêu cầu không token từ một địa chỉ → ~400 đi qua. 100 token khác nhau × 4 yêu cầu cùng lúc từ một địa chỉ (cả lớp cùng tải lại) → 0 bị chặn. 1000 token khác nhau từ 1000 địa chỉ cùng lúc → ~600 đi qua, phần còn lại bị giới hạn toàn hệ thống chặn (khoá của vùng này là một hằng số; bản đầu dùng `$server_name` rỗng nên không có tác dụng, Codex review phát hiện). Bảng trên chạy với mức theo địa chỉ 60/giây, dồn 300; không có lần chặn nào, nên mức cuối 100/giây, dồn 400 chỉ thêm khoảng dư cho lớp 100 người.

## 4. Sức chứa công bố

Trên cấu hình đã thử (2 backend, 2 worker, 1 PostgreSQL, 1 lượt gọi AI):

- **Lab (CLI, xem trạng thái, nộp bài):** 100 học viên cùng lúc, cùng hoặc khác địa chỉ mạng. Chưa thử cao hơn.
- **AI:** đạt mục tiêu đến **khoảng 20–30 học viên đang hỏi** (mỗi người khoảng 2 phút một câu). Lớp 50 người dùng được nhưng có khoảng 5 % câu hết hạn, học viên bấm "Gửi lại". Lớp 100 người cần nhiều lượt gọi hơn.

Muốn AI phục vụ lớp 50–100 người cần tăng `globalConcurrency` trong policy **và** số việc dịch vụ Python nhận cùng lúc (`AI_PYTHON_MAX_CONCURRENT`, hiện cố định 1 trong `start-python.cjs`), rồi thử lại. Việc này đổi chi phí và giới hạn của Gemini thật, nên là quyết định của chủ dự án, chưa làm trong OPS-04.

## 5. Chưa làm, cần biết

- **Chưa chạy trên Render/Supabase thật.** Không thử tải production và không đổi cấu hình ở đó. Production đi Vercel → Render, không qua `docker/nginx.scale.conf`; bộ đếm mới trong PostgreSQL vẫn áp dụng ở đó sau khi migration chạy.
- **Cần kiểm `TRUST_PROXY` trên Render.** Nếu Render để `TRUST_PROXY=0` hoặc không đặt, ứng dụng thấy địa chỉ của lớp proxy Render thay vì địa chỉ học viên, nên giới hạn theo địa chỉ (giờ 200 lần/15 phút) có thể áp cho nhiều người một lúc. Cần đặt đúng số lớp proxy của Render (xem `docs/operations.md`). Chưa xác minh được từ đây.
- **Migration `20261229000000_rate_limit_counters`** phải chạy trên DB production trước khi deploy code này; nếu chưa chạy, các giới hạn sẽ cho mọi yêu cầu đi qua (không chặn ai) cho đến khi có bảng.
- **Thời gian chạy ngắn hơn kế hoạch.** Mỗi mức chạy 3 phút thay vì 30 phút, và chưa chạy soak 2 giờ để tìm rò rỉ bộ nhớ hay pool. Chưa chạy mẫu Gemini thật có trần ngân sách. Script hỗ trợ `--duration` dài hơn.
- **AI thật trả lời chậm hơn hoặc dao động hơn 1,5 giây** sẽ làm sức chứa AI thấp hơn bảng trên.
- **Hỏi dồn:** ứng dụng vẫn nhận câu hỏi vào hàng đợi khi lượt gọi rảnh đúng lúc đó, rồi để hết hạn nếu hàng dài. Có thể cân nhắc từ chối sớm (503 `AI_CAPACITY_EXHAUSTED`) khi hàng đợi đã dài hơn sức xử lý trong hạn chót.
- **Nhả lượt gọi giữa Node và Python** (1 lỗi `AI_PYTHON_UNAVAILABLE` ở §3): chỉ thấy khi có từ 2 worker; nên sửa trước khi tăng số worker trên production.
- Lời từ chối JSON của Nginx dùng khi frontend và API cùng nguồn (Compose). Nếu sau này đặt Nginx trước API khác nguồn thì cần thêm header CORS cho trang lỗi 429.
