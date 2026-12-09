# Changelog — execution

Thay đổi của service này; mới nhất ở trên. `CHANGELOG.md` ở gốc repo là của phần nền (kéo từ repo
cha), không ghi vào đó để khỏi xung đột khi đồng bộ.

## Chưa phát hành

- Chặn tự duyệt lúc chạy (BR-A07): người được giao thực hiện mốc trong gói ký, hoặc đã nộp chứng từ của mốc, phê duyệt mốc đó bị 409 `SELF_APPROVAL_FORBIDDEN`. Trước đây chỉ kiểm lúc soạn, nên một tài khoản thứ hai cùng vai chủ hợp đồng vẫn tự duyệt được.

- Job chấm mốc ưu tiên mốc chưa từng lỗi, rồi tới mốc chờ lâu nhất. Trước đây vài chục mốc lỗi cố định chiếm hết lượt 6 mốc và mốc mới không bao giờ được chấm. Mốc thiếu dữ kiện đã ký (không bao giờ chấm được) không vào hàng đợi nữa.

- Gửi dữ kiện mốc và thông tin thành viên từ gói ký trong phong bì S3 của Decision.

- Nhận và lưu tám điều khoản chấm tường minh trong gói đã ký v1 qua API nhập gói và sự kiện `contract.activated`.

- Thêm `GET /exceptions` cho bảng tổng hợp TV6, lọc theo phạm vi hợp đồng của người gọi và giữ lịch sử xử lý.

- Thêm đề nghị nghiệm thu, phụ lục thay đổi lịch và biên bản thanh lý.
- Thêm giữ, đối soát, xác nhận, mở khóa mốc và cập nhật mốc khi Payment báo chi thành công.

- Lấy ngày ký gửi Decision từ thời điểm niêm phong của Signing. Chặn chấm và giữ mốc từ gói ký thiếu chính sách chấm tường minh.

- Gắn tệp chứng từ từ Signing, ghi kết quả xác minh vào lịch sử chỉ thêm và mở lại điều kiện khi xác minh thất bại.
- Chạy Decision trên dữ liệu mốc từ hợp đồng đã ký, cung cấp kết quả xem trước khi duyệt và số tiền sau khi chấm.

- Nộp nhiều chứng từ của cùng một mốc trong một giao dịch, hoàn tác cả lần nộp khi một mục lỗi.
- Ghi yêu cầu bổ sung nội dung phê duyệt vào lịch sử và audit mà không thay đổi trạng thái mốc.

- Hiện đề xuất ngoại lệ đang chờ duyệt trong hộp việc của kiểm soát viên bên mua.

- Nối đề xuất, đọc và xử lý ngoại lệ chứng từ BR-19 với quyền tách nhiệm và giao dịch audit.

- Thêm API đọc thành viên, nhiệm vụ và phạm vi mốc từ gói hợp đồng đã ký.
- Thêm cấu hình chạy stack cục bộ với database execution riêng, RabbitMQ và đăng nhập thật.
  Tắt nạp dữ liệu và tài khoản demo trong project này.
- Nạp Data Pack cục bộ với 405 trạng thái mốc từ engine CodeCash và lịch sử gắn mốc. Hỗ trợ chạy
  lại và nâng dữ liệu demo đã nhập theo gói v1 còn nguyên.
- Thêm kiểm tra điều kiện chi theo trạng thái mốc đã lưu, API đọc chứng từ và lịch sử, thao tác
  từ chối và luồng mở, yêu cầu bổ sung, giải quyết tranh chấp trên stack thật.
- Khởi tạo điều kiện chứng từ và vai trò phê duyệt từ gói hợp đồng đã ký để làm việc ngay trên mốc mới.

- Ghi chứng từ, hóa đơn và phê duyệt theo vai trò vào PostgreSQL, kèm cập nhật điều kiện mốc,
  audit và outbox trong một giao dịch. Mốc đủ phê duyệt chuyển sang chờ decision chấm.

- Thêm bản nháp hợp đồng REST và `GET /api/v1/executions` với xác thực, phạm vi hợp đồng, tìm kiếm
  và phân trang.
- Thêm hai hợp đồng mẫu khi bật `EXECUTION_DEMO_DATA` và kiểm thử HTTP cho danh sách execution.
- Thêm `GET /api/v1/executions/{contractId}` và bảy mốc demo từ CodeCash với trạng thái, hạn,
  số tiền theo đồng và các điều kiện của mốc.
- Thêm `GET /api/v1/milestones/{id}` và `GET /api/v1/tasks` với kiểm phạm vi hợp đồng.
- Thêm nhập gói đã ký v1 qua `POST /api/v1/contract-imports` và `contract.activated` với kiểm tra
  dữ liệu, kiểm trùng và lưu giao dịch.
- Thêm server mock cục bộ với tài khoản demo, kho file tạm và dữ liệu chạy thử cả 12 thao tác TV4
  khi chưa có PostgreSQL, RabbitMQ, signing hay decision.
