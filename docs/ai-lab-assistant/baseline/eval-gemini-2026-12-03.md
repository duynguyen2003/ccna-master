# Eval nhanh Gemini — 03/12/2026

Model `gemini-3.5-flash-lite`, prompt `gemini-r1-v4`, 3 lab synthetic DISC-03. Người dùng duyệt 16 lượt; đã dùng 15: 14 lượt trợ lý và 1 lượt Giải thích kết quả. Claude chấm một lần theo rubric ở [04-quality-and-operations](../04-quality-and-operations.md), chưa có người chấm lại. Không phải bằng chứng đạt gate pilot.

Chạy bằng `node src/agent/scripts/eval-gemini-live.cjs --live`; bỏ `--live` để kiểm dữ liệu miễn phí. Dữ liệu thô: `.tmp/ai-eval/live-results.json` (không commit). Mỗi câu chỉ chạy một lần, không qua hàng đợi và database. Không chạy LAB_REVIEW.

Điểm: bằng chứng / kỹ thuật / hữu ích / sư phạm / rõ ràng. Đạt khi tổng từ 8 và hai mục đầu đều 2.

| Câu | Điểm | Đạt | Lý do |
|---|---|---|---|
| IPV4 lỗi | 2/2/2/1/2 = 9 | Có | Tìm đúng cổng shutdown |
| IPV4 đúng | 1/2/1/2/2 = 8 | Không | Nói mọi cổng bình thường nhưng có cổng không dùng đang tắt |
| IPV4 bước tiếp | 2/1/1/2/2 = 8 | Không | Bước tiếp theo mơ hồ |
| IPV4 khái niệm | 2/2/2/2/2 = 10 | Có | |
| IPV4 hỏi nối | - | Không | Gemini HTTP 503 |
| ROUTE lỗi | 2/2/2/2/2 = 10 | Có | Tìm đúng route thiếu |
| ROUTE đúng | 1/2/1/2/2 = 8 | Không | Kết luận rộng hơn bằng chứng được dẫn |
| ROUTE bước tiếp | - | Không | Bộ kiểm chặn `AI_TASK_DEVICE_MISMATCH` vì nhắc PC2 |
| ROUTE khái niệm | 2/2/2/2/2 = 10 | Có | |
| ROUTE hỏi nối | 2/2/1/1/2 = 8 | Có | Hỏi lại gần giống câu vừa giải thích |
| VLAN lỗi | - | Không | `AI_CONTEXT_TOO_LARGE` |
| VLAN đúng | - | Không | `AI_CONTEXT_TOO_LARGE` |
| VLAN bước tiếp | 1/2/1/1/1 = 6 | Không | Bằng chứng dẫn không nói về VLAN; lộ VLAN 10 |
| VLAN khái niệm | - | Không | `AI_CONTEXT_TOO_LARGE` |
| VLAN hỏi nối | - | Không chạy | Câu trước không có trả lời |

Kết quả trợ lý: 5/14 lượt đạt (36%). 10 lượt có câu trả lời, 9 qua bộ kiểm, 5 đạt rubric. Gate pilot là 85% trên ít nhất 60 tình huống.

Giải thích kết quả: nội dung hợp lý, nhưng viết tiếng Việt không dấu: 2/2/2/2/0 = 8.

Thời gian có câu trả lời: 1,6–2,3 giây, gồm đếm token và sinh câu trả lời. Phần có số token của trợ lý tốn khoảng 0,016 USD; chưa tính lượt Giải thích kết quả và lượt 503. Sổ giữ chỗ 0,057 USD cho 15 lượt.

## Đo lại sau khi sửa, prompt `gemini-r1-v5`

Người dùng duyệt thêm 16 lượt; đã dùng 15 (14 trợ lý, 1 Giải thích kết quả). Cùng câu hỏi, cùng người chấm, mỗi câu một lần.

| Câu | Điểm | Đạt | Lý do |
|---|---|---|---|
| IPV4 lỗi | 2/1/1/1/2 = 7 | Không | Đúng cổng, nhưng xem shutdown là lỗi tầng vật lý |
| IPV4 đúng | 1/2/1/2/2 = 8 | Không | Nói mọi cổng trên đường đi, chưa dẫn đủ |
| IPV4 bước tiếp | 2/2/1/1/2 = 8 | Có | |
| IPV4 khái niệm | 2/2/2/2/2 = 10 | Có | |
| IPV4 hỏi nối | 1/2/0/1/2 = 6 | Không | Học viên trả lời "không" là đúng nhưng AI không nhận ra |
| ROUTE lỗi | 2/2/2/1/2 = 9 | Có | |
| ROUTE đúng | 1/1/1/2/2 = 7 | Không | Kết luận thành công mà bỏ chiều về |
| ROUTE bước tiếp | 2/2/1/1/1 = 7 | Không | Không còn bị chặn, nhưng mơ hồ và lộ mã nhiệm vụ |
| ROUTE khái niệm | 2/2/2/2/2 = 10 | Có | |
| ROUTE hỏi nối | 2/1/1/2/1 = 7 | Không | Nói sai router bỏ gói phản hồi |
| VLAN lỗi | 2/2/1/2/2 = 9 | Có | Không còn quá giới hạn |
| VLAN đúng | 1/2/1/1/2 = 7 | Không | Nói về VLAN nhưng chỉ dẫn bằng chứng IPv4 |
| VLAN bước tiếp | 1/2/2/1/2 = 8 | Không | Một kết luận thiếu bằng chứng |
| VLAN khái niệm | - | Không | `INVALID_OUTPUT`: đầu ra không qua kiểm cấu trúc |
| VLAN hỏi nối | - | Không chạy | Câu trước không có trả lời |

Kết quả: 5/14 đạt (36%), không đổi. Số câu trả lời qua bộ kiểm tăng từ 9/14 lên 13/14. Giải thích kết quả đã có dấu. Phần có số token tốn khoảng 0,02 USD. Mỗi câu chạy một lần nên chênh lệch nhỏ không có ý nghĩa thống kê. Giả thuyết: giới hạn của model nhỏ ở mức suy nghĩ `minimal`; chưa kiểm.

## Thử gemini-3.8-flash

Người dùng duyệt 15 lượt, tối đa 0,18 USD, sổ riêng. Lần chạy đầu 8 lượt: 6 HTTP 503, 2 hết thời gian chờ 45 giây. Không có câu trả lời để chấm. Xem sổ và kết quả trong .tmp/ai-eval. Runner nay dừng ngay khi nhà cung cấp không phản hồi.
