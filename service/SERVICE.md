# Service `execution`

Thẻ của service: AI và người đọc tệp này trước khi sửa mã. Chủ service cập nhật nó **trong cùng
commit** với mã theo luật ở mục 4 của `CLAUDE.md` (CI `pnpm check:docs` nhắc khi quên). Mẫu này nằm
trong khuôn; `scripts/new-service.sh` điền tên.

## Thông tin

| | |
| --- | --- |
| Chủ | TV4 (điền tên, tài khoản GitHub) |
| Cổng mặc định | 3005 (`bootstrapService({ port: 3005 })`; trong compose là 3000) |
| Database | `execution` (tài khoản `execution`, `infra/postgres-init.sql`), `PG_SCHEMA=execution` |
| Gọi qua gateway | `/api/v1/executions`, `/api/v1/milestones`, `/api/v1/tasks`, `/api/v1/disputes`, `/api/v1/exceptions`, `/api/v1/contract-imports` (`gateway/routes.json` của repo cha) |
| Thẻ nhiệm vụ | `docs/nhiem-vu/TV4.md` |

## Sơ đồ mã

Mỗi tệp trong `service/src` một dòng: làm gì. AI đọc bảng này thay vì mở từng tệp.

| Tệp | Làm gì |
| --- | --- |
| `main.ts` | Khởi động bằng `bootstrapService` của chassis |
| `execution.module.ts` | Đăng ký controller, service, guard và cấu hình nạp demo trước khi lắng nghe |
| `executions/contracts.ts` | Kiểu dữ liệu hợp đồng và các trường trả về web |
| `executions/demo.ts` | Nạp hai hợp đồng demo đã ký và bảy mốc trong một giao dịch |
| `executions/demo-exceptions.ts` | Nạp hợp đồng mẫu ngoại lệ khi bật `EXECUTION_EXCEPTION_DEMO` |
| `executions/demo-milestones.ts` | Trạng thái và điều kiện của bảy mốc từ seed CodeCash |
| `executions/seed-datapack.ts` | Nạp hợp đồng, trạng thái mốc và sự kiện lịch sử của Data Pack theo một giao dịch |
| `executions/datapack-event.ts` | Kiểu bản ghi sự kiện lịch sử và collection `events` |
| `executions/milestones.ts` | Kiểu bản ghi mốc và các trường mốc trả về web |
| `executions/tasks.ts` | Gom điều kiện mốc và đề xuất ngoại lệ đang mở thành việc cần làm theo bên, vai trò và nhóm ưu tiên |
| `executions/contract-package.dto.ts` | Kiểm hình dạng gói hợp đồng v1 |
| `executions/contract-imports.service.ts` | Nhận gói qua API quản trị hoặc sự kiện, lưu ảnh chụp và mốc trong một giao dịch |
| `executions/executions.controller.ts` | Đọc người gọi từ JWT, kiểm quyền và nhận yêu cầu danh sách hoặc chi tiết |
| `executions/executions.service.ts` | Kiểm phạm vi hợp đồng, tìm kiếm, phân trang và đọc các mốc của hợp đồng |
| `executions/milestone-action.dto.ts` | DTO chứng từ, hóa đơn và phê duyệt dùng chung với mock |
| `executions/milestone-actions.controller.ts` | Đọc chứng từ, lịch sử, tranh chấp và nhận các thao tác trên mốc theo quyền JWT |
| `executions/milestone-actions.service.ts` | Kiểm bên nộp, vai trò duyệt, hóa đơn, tranh chấp và ghi sự kiện mốc cùng audit và outbox |
| `executions/business-date.ts` | Ngày nghiệp vụ theo múi giờ Việt Nam |
| `executions/milestone-evaluation.ts` | Gói dữ kiện, chấm thử, chấm lại và áp dụng kết quả đúng phiên bản |
| `executions/signed-evaluation-policy.ts` | Kiểm tra chính sách tường minh trước khi chấm hoặc giữ mốc để chi |
| `executions/acceptance.ts` | Đề nghị nghiệm thu, thời hạn trả lời và trả lại có lý do |
| `executions/contract-lifecycle.ts` | Hiệu lực phụ lục và biên bản thanh lý hai bên |
| `executions/lifecycle.controller.ts`, `lifecycle.dto.ts` | API đọc và ghi nghiệp vụ vòng đời |
| `executions/payment-reservations.ts`, `payment-reservations.controller.ts` | Giữ mốc, đối soát, xác nhận, hoàn tác và nhận kết quả chi |
| `mock/mock-app.ts` | Module demo riêng, nạp dữ liệu vào kho file tạm và lắng nghe trên loopback |
| `mock/mock-auth.controller.ts` | Tài khoản mẫu, đăng nhập, làm mới phiên và đăng xuất demo |
| `mock/mock-workflow.controller.ts` | Mô phỏng chứng từ, hóa đơn, phê duyệt, từ chối, tranh chấp và ngoại lệ |
| `mock/validate.ts` | Dùng DTO kiểm đầu vào của các API mock |

## Sơ đồ luồng

Luồng chính của service (Mermaid). Sửa khi đổi luồng, thêm lời gọi sang service khác hoặc sự kiện.

```mermaid
sequenceDiagram
  participant W as Web (qua gateway)
  participant S as execution
  participant D as Kho dữ liệu execution
  participant R as RabbitMQ
  participant E as decision
  participant P as payment
  R->>S: contract.activated từ signing
  S->>S: Kiểm gói v1 và phát hiện gói đã nhập
  S->>D: Lưu ảnh chụp hợp đồng, mốc và audit cùng giao dịch
  W->>S: GET /api/v1/executions (Bearer JWT, page, limit, search)
  S->>S: Kiểm JWT và contracts:read
  S->>D: Đọc contracts
  S->>S: Lọc theo bên và thành viên hợp đồng, rồi tìm kiếm và phân trang
  S-->>W: Trang hợp đồng trong phạm vi người gọi
  W->>S: GET /api/v1/executions/{contractId} (Bearer JWT)
  S->>D: Tìm hợp đồng theo ID
  S->>S: Kiểm phạm vi của người gọi
  S->>D: Đọc các mốc của hợp đồng được phép xem
  S-->>W: Hợp đồng và các mốc theo sequence
  W->>S: GET /api/v1/milestones/{id} hoặc /api/v1/tasks
  S->>D: Đọc mốc và hợp đồng trong execution
  S->>S: Kiểm quyền hợp đồng và xác định việc theo điều kiện mốc
  S-->>W: Chi tiết mốc hoặc trang việc cần làm
  W->>S: POST /api/v1/milestones/{id}/evidence hoặc /approvals
  S->>S: Kiểm phạm vi, điều kiện mốc và trùng lặp
  S->>D: Ghi sự kiện, trạng thái mốc, audit và outbox trong cùng giao dịch
  S-->>W: 201 kèm mã sự kiện và trạng thái mốc
  S->>R: Relay phát evidence.submitted hoặc approval.recorded
  S->>E: POST /internal/execution/evaluations với facts và notification.members
  W->>S: Mở hoặc xử lý tranh chấp mốc
  S->>D: Ghi sự kiện, điều kiện chặn và audit trong cùng giao dịch
  S->>R: Relay phát dispute.opened hoặc dispute.resolved
  W->>S: Đề xuất hoặc xử lý ngoại lệ chứng từ
  S->>D: Ghi đề xuất hoặc quyết định và audit cùng giao dịch
  D-->>S: Cập nhật điều kiện còn thiếu khi vô hiệu được duyệt
  P->>S: GET /api/v1/milestones/{id}/payment-eligibility (JWT người gọi)
  S->>D: Đọc trạng thái, điều kiện mốc và phạm vi hợp đồng
  S-->>P: Kết quả eligible hoặc lỗi có mã
```

## Dữ liệu sở hữu

Chỉ service này ghi các bảng (collection) dưới đây; service khác hỏi qua API hoặc sự kiện.

| Collection | Ý nghĩa | Khai báo trong `packages/contracts/resources.json`? |
| --- | --- | --- |
| parties | Bản sao chỉ đọc của các bên (mã theo identity) | chưa |
| contracts | Dữ liệu danh sách, thành viên và ảnh chụp gói v1 được nhập | có, chỉ đọc |
| milestones | Mốc của hợp đồng, hạn, số tiền bằng đồng, trạng thái đã lưu và điều kiện `pending` dùng trong API chi tiết | có, chỉ đọc |
| events | Chứng từ, hóa đơn, phê duyệt, tranh chấp, ngoại lệ và sự kiện lịch sử Data Pack. Dữ liệu Data Pack giữ loại, trạng thái, mã tài liệu, vai trò và mã tham chiếu của nguồn | có, chỉ đọc và chưa cấp quyền CRUD |
| status-history | Lịch sử trạng thái mốc | chưa |
| contracts.amendments, contracts.liquidations | Phụ lục và biên bản thanh lý có băm SHA-256 | có, cập nhật qua API TV4 |
| acceptance-requests | Đề nghị nghiệm thu, hạn trả lời và liên kết chứng từ của bên mua | có |
| payment-reservations | Phiên giữ mốc, tham chiếu Decision và lệnh chi | có |
| exceptions | Hồ sơ suy ra từ bản ghi đề xuất và quyết định trong `events` | dùng `events` |
| notes | Ghi chú | chưa |

Bản dự kiến theo `docs/PHAN_TICH_THIET_KE.md` §3; chủ service sửa khi chốt.

`contracts` có hai bên nên dùng `buyerId` và `supplierId`. API nghiệp vụ áp dụng quyền theo hai
bên và thành viên trước khi trả hợp đồng hoặc mốc. `contracts` và `milestones` bỏ trường
`organizationId`. Chi tiết mốc chỉ đi qua API nghiệp vụ có kiểm quyền trên hợp đồng cha.

## Endpoint

Chi tiết ở `service/openapi.yaml`. Mỗi endpoint có ít nhất một lỗi nghiệp vụ 4xx kèm mã.

| Phương thức, đường dẫn | Quyền | Lỗi nghiệp vụ |
| --- | --- | --- |
| `POST /contract-imports` (đã triển khai) | `contract-imports:create` của `SYSTEM_ADMIN`, signing gửi bằng sự kiện | 403 `PERMISSION_DENIED`, 409 `ALREADY_IMPORTED`, 422 `PACKAGE_INVALID` khi gói sai cấu trúc, có trường lạ hoặc điều khoản chấm không hợp lệ |
| `GET /executions` (đã triển khai) | `contracts:read` và đúng bên, thành viên hoặc kiểm soát viên của tổ chức | 400 `INVALID_NUMBER:limit`, 401 `AUTHENTICATION_REQUIRED`, 403 `PERMISSION_DENIED` |
| `GET /executions/{contractId}` (đã triển khai) | `contracts:read` và trong phạm vi | 401 `AUTHENTICATION_REQUIRED`, 404 `CONTRACT_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` hoặc `PERMISSION_DENIED` |
| `GET /executions/{contractId}/members` (đã triển khai) | `contracts:read` và trong phạm vi | 401 `AUTHENTICATION_REQUIRED`, 404 `CONTRACT_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` hoặc `PERMISSION_DENIED` |
| `GET /milestones/{id}` (đã triển khai) | `contracts:read` và trong phạm vi | 404 `MILESTONE_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` |
| `GET /milestones/{id}/payment-eligibility` (đã triển khai) | `payments:transfer`, bên mua và trong phạm vi | 403 `BUYER_ONLY`, `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `GET /milestones/{id}/acceptance-requests` | `contracts:read`, trong phạm vi | Danh sách và quyền thao tác của người gọi |
| `POST /milestones/{id}/acceptance-requests`, `…/decline` | `evidence:submit`, đúng bên | 400 `EVIDENCE_INCOMPLETE`, `NOTE_REQUIRED`; 409 `ACCEPTANCE_REQUEST_PENDING` hoặc `EVIDENCE_VERIFYING` |
| `GET /executions/{id}/lifecycle` | `contracts:read`, trong phạm vi | Phụ lục, thanh lý và quyền thao tác của người gọi |
| `POST /executions/{id}/amendments`, `…/{ref}/decision`, `…/{ref}/withdrawal` | `contracts:amend`, đúng bên | 400 `DUE_DATE_OUT_OF_RANGE`, `MILESTONE_CLOSED`; 409 `AMENDMENT_PENDING` |
| `POST /executions/{id}/liquidations`, `…/{ref}/decision`, `…/{ref}/withdrawal` | `contracts:liquidate`, đúng bên | 400 `MILESTONES_OPEN`; 409 `LIQUIDATION_PENDING`, `LIQUIDATION_STALE` |
| `PUT/GET /milestones/{id}/payment-reservations/{ref}`, `PUT …/confirmation`, `PUT …/cancellation` | `X-Payment-Key`; lần giữ dùng thêm JWT của người có `payments:transfer` | 403 `PAYMENT_SERVICE_REQUIRED`; 409 `DECISION_CHANGED`, `RESERVATION_STATE_CONFLICT`; 422 `IDEMPOTENCY_KEY_REUSED` |
| `GET /milestones/{id}/evidence`, `GET /milestones/{id}/history` (đã triển khai) | `contracts:read` và trong phạm vi | 403 `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `GET /milestones/{id}/evidence-upload/{eventType}` | `evidence:submit`, bên nộp và mốc có điều kiện đang chờ | 403 `NOT_AUTHORIZED_PARTY`, 409 `MILESTONE_LOCKED` |
| `GET /milestones/{id}/approval-preview` | `approvals:read` và trong phạm vi | Kết quả Decision chạy thử, 409 nếu thiếu gói ký hoặc cấu hình |
| `GET /milestones/{id}/evidence-preview?eventTypes=…` | `evidence:submit`, bên nộp được phép ghi từng loại đang chờ | Kết quả giả định nếu chứng từ đã chọn được xác minh |
| `GET /milestones/{id}/disputes` (đã triển khai) | `disputes:read` và trong phạm vi | 403 `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `POST /milestones/{id}/evidence` (đã triển khai) | bên có thẩm quyền, trong phạm vi hợp đồng | 403 `NOT_AUTHORIZED_PARTY`, 409 `DUPLICATE_EVIDENCE`, `MILESTONE_LOCKED`, 422 `INVOICE_INVALID`, `INVOICE_AMOUNT_MISMATCH` |
| `POST /milestones/{id}/evidence/batch` | cùng quyền với nộp từng chứng từ | 400 nếu danh sách rỗng hoặc sai cấu trúc, 403 `NOT_AUTHORIZED_PARTY`, 409 `DUPLICATE_EVIDENCE`, 422 `INVOICE_AMOUNT_MISMATCH` |
| `POST /milestones/{id}/approval-info-requests` | `approvals:vote` và đúng vai trò bên mua | 400 nếu thiếu nội dung, 403 `ROLE_NOT_REQUIRED`, 409 `MILESTONE_LOCKED` |
| `POST /milestones/{id}/approvals` (đã triển khai) | vai trò bắt buộc của bên mua, trong phạm vi hợp đồng | 409 `ALREADY_APPROVED_BY_ROLE`, `SELF_APPROVAL_FORBIDDEN` (người được giao thực hiện mốc hoặc đã nộp chứng từ của mốc, BR-A07), `MILESTONE_NOT_READY`, 403 `ROLE_NOT_REQUIRED` |
| `POST /milestones/{id}/rejections` (đã triển khai) | vai trò duyệt bên mua | 409 `ALREADY_VOTED`, 403 `ROLE_NOT_REQUIRED` |
| `POST /milestones/{id}/disputes`, `POST /disputes/{id}/resolution` (đã triển khai) | mở theo bên, xử lý do chủ hợp đồng hoặc pháp chế bên mua | 409 `DISPUTE_ALREADY_OPEN`, `DISPUTE_NOT_OPEN`, 403 `CANNOT_RESOLVE_DISPUTE` |
| `GET /milestones/{id}/exceptions` (đã triển khai) | `exceptions:read` và trong phạm vi hợp đồng | 403 `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `GET /exceptions` (đã triển khai) | `exceptions:read`, cùng phạm vi hợp đồng như chi tiết mốc | Một dòng mỗi mốc. Hỗ trợ `page`, `limit`, `state`, `search`; 400 sai tham số, 401 thiếu đăng nhập, 403 thiếu quyền |
| `POST /milestones/{id}/exceptions` (đã triển khai) | chủ hợp đồng bên mua | 400 `EVENT_NOT_VOIDABLE`, 409 `EXCEPTION_ALREADY_OPEN` |
| `POST /exceptions/{id}/decision` (đã triển khai) | kiểm soát viên bên mua, khác người đề xuất | 403 `BUYER_ONLY`, 409 `SELF_APPROVAL_FORBIDDEN`, `EXCEPTION_ALREADY_DECIDED` |
| `GET /tasks` (đã triển khai) | `tasks:read` và trong phạm vi hợp đồng | 400 `INVALID_NUMBER:limit` |

Các endpoint chưa đánh dấu triển khai là bản nháp theo `docs/PHAN_TICH_THIET_KE.md` §6. Nhập gói
dùng schema v1 và kiểm dấu băm SHA-256 theo định dạng. TV3 xác minh bản văn bản gốc và phát sự kiện.
Số tiền trong gói và hóa đơn demo dùng chuỗi đồng nguyên chuẩn theo `money-vnd.v1.json`.
TV5 và TV4 chốt gói dữ kiện đánh giá và hợp đồng khóa, mở khóa mốc cho S4. Mốc mới nhập
lấy điều kiện chứng từ và vai trò duyệt từ gói đã ký, sau khi đủ điều kiện thì ở
`PENDING_EVALUATION` để chờ phần chấm của decision. API hiển thị cùng điều kiện cho các gói v1
đã nhập trước đây còn trống điều kiện. Loại chứng từ chưa có trong bảng thẩm quyền trở thành
điều kiện cần rà soát dữ liệu.

API members đọc `members[]` từ snapshot đã ký và giữ riêng từng nhiệm vụ của một người.
`milestones` chứa các `sequence` trong phạm vi nhiệm vụ, đối chiếu trực tiếp với `sequence`
của mốc trả từ Execution. `null` biểu thị nguồn chưa khai báo phạm vi. Với dữ liệu demo hoặc
Data Pack không có snapshot, API trả danh sách đã lưu với `duty` và `milestones` bằng `null`.
Quyền thao tác của người gọi vẫn được kiểm tại API nghiệp vụ tương ứng. OpenAPI có ví dụ lấy
từ kiểm thử HTTP với hợp đồng `APP-MEMBERS-1`.

Kiểm tra điều kiện chi đọc trạng thái đã lưu. Theo nghiệp vụ CodeCash §3 và §9, cả RELEASE
(`ELIGIBLE_FOR_PAYMENT`) lẫn PENALTY (`PAID_WITH_PENALTY`) đều có thể lập lệnh nếu hợp đồng
còn hiệu lực và không có điều kiện chặn nghiệp vụ. Payment cần tiếp tục khoá mốc và đối chiếu quyết
định trong S4. API chỉ trả mã mốc, mã hợp đồng, trạng thái và cờ `eligible`.
Mốc `APP` thiếu chính sách chấm trả `eligible: false`. Khi đọc mốc qua `GET /milestones/{id}`
hoặc danh sách mốc trong chi tiết hợp đồng, `evaluation` được trả nếu phiên bản quyết định trùng
phiên bản mốc. Với quyết định đã lưu từ Decision, tham chiếu nằm ở
`evaluation.evaluationId`, `evaluation.decisionSha256` và `evaluation.amounts.payableVnd`.
Các bản ghi cũ hoặc Data Pack có thể thiếu mã và mã băm.

Payment dùng `ServiceClient` với `EXECUTION_URL` hiện có trong Compose và chuyển JWT người gọi.
Khi execution trả `eligible: false`, payment trả `409 MILESTONE_NOT_ELIGIBLE`. Các lỗi quyền và
không tìm thấy đi qua cùng mã. Nếu `eligible: true`, payment tiếp tục cần bước khoá mốc và xác nhận
quyết định của TV5 để tạo lệnh. Khi hai bước này chưa được nối, payment trả `503 UPSTREAM_UNAVAILABLE`.

[OpenAPI S4](openapi.s4-draft.yaml) mô tả API giữ mốc, tra cứu, xác nhận lệnh đã ghi và hoàn tác.
Execution chỉ giữ mốc đang đủ điều kiện khi mã quyết định, mã băm và tiền chi khớp phiên bản
hiện hành. Cấu hình `EXECUTION_PAYMENT_KEY` dài tối thiểu 32 byte. Payment lưu và tái dùng mã
giữ mốc khi thử lại. Khi Payment đã xác nhận lệnh, Execution nhận `payment.settled` theo đúng
mốc, tổ chức, số tiền và mã lệnh để chuyển sang `COMPLETED`. Nếu chưa lập được lệnh, hủy đúng
lần giữ đang hiệu lực để khôi phục trạng thái trước khi giữ.

Nhà cung cấp gửi đề nghị nghiệm thu sau khi đủ chứng từ của bên mình. Cán bộ hợp đồng bên mua
có thể trả lại kèm lý do hoặc nộp chứng từ. Việc xác minh đủ các chứng từ mở sẽ xác nhận đề nghị.
Thời điểm đề nghị được dùng khi chấm ngày hoàn thành và thời điểm nộp thật vẫn có trong hồ sơ.
Kiểm soát viên thấy đề nghị chưa phản hồi quá 5 ngày trong hộp việc.

Phụ lục đã được nhà cung cấp chấp nhận đổi lịch hiệu lực và đưa mốc bị đổi hạn vào lượt chấm
lại. Gói đã ký tiếp tục giữ lịch gốc. Thanh lý dùng tổng số đã chi, phạt và từ chối của các mốc
đã kết thúc. Xác nhận lại số liệu trước khi đóng hợp đồng. Data Pack chỉ đọc đối với các thao tác
nghiệm thu, phụ lục và thanh lý này.

Kiểm thử F1 dùng Decision trả 503 với 5 lần nộp chứng từ độc lập. Execution nhận 5/5
yêu cầu HTTP 201, p95 49,3 ms. Cả 5 mốc đã xác minh và chờ chấm trong lúc lỗi. Lượt chạy
cục bộ chấm lại đủ 5 mốc sau khoảng 10,4 giây kể từ khi Decision trả lời được. Bộ test hiện
dùng fixture có chính sách tường minh để kiểm tra nhánh phục hồi.

Execution lấy `signedOn` từ `document.sealedAt` của Signing và đổi sang ngày
`Asia/Ho_Chi_Minh`. API nhập gói và consumer `contract.activated` lưu nguyên giá trị
`contract.autoReleaseAllowed` cùng bảy trường của từng mốc `ruleScope`, `requiredCondition`,
`conditionLogic`, `invoiceRequired`, `approvalRequired`, `approvalQuorum`, `holdOnOpenDispute`.
Contract chuẩn bị các giá trị trước khi ký theo `withEvaluationTerms`. Các trường có thể vắng mặt
để tương thích với gói v1 cũ. Khi một mốc thiếu chính sách tường minh, bộ chuyển đổi trả
`SIGNED_FACTS_UNAVAILABLE` trước khi gọi Decision. Lần giữ mới cho mốc `APP` thiếu chính sách trả
`DECISION_CHANGED`, kể cả khi có quyết định cũ. Job so phiên bản trước khi cập nhật mốc. Bản ghi
quyết định Data Pack vẫn lấy từ lần nhập.

Adapter S3 gửi `{facts, notification: {members}}` tới `POST /api/v1/internal/execution/evaluations`.
`notification.members` lấy `userId`, `side` và `milestones` từ gói đã ký. Phạm vi giữ các
`sequence` gốc và gửi `null` khi nguồn chưa khai báo. Decision dùng thông tin này để chọn người
nhận thông báo cho mốc đang chấm.

Ngoại lệ BR-19 ghi đề xuất và quyết định thành hai sự kiện bất biến. Một chứng từ chỉ có một đề xuất mở.
Chủ hợp đồng chọn chứng từ lịch sử bị đánh dấu sai thẩm quyền hoặc bất thường. Kiểm soát viên bên mua
duyệt hoặc trả lại. Khi duyệt, giữ sự kiện gốc để truy vết. Nếu hết chứng từ sai quyền của loại đó nhưng
mốc còn thiếu chứng từ hợp lệ, trạng thái trở về chờ nộp. Quyết định ngoại lệ của Data Pack cập nhật
điều kiện trong Execution. API đọc vẫn trả được danh sách chứng từ đã vô hiệu
qua hồ sơ có trạng thái `APPROVED`. Đề xuất đang chờ duyệt vào nhóm **Đến lượt tôi** của kiểm soát viên bên mua (`DECIDE_EXCEPTION`) và rời hộp việc sau khi có quyết định.

Bảng TV6 đọc `GET /exceptions` trực tiếp, không cần tra mã mốc trước. API trả thông tin hợp đồng,
mốc và tiền dự kiến theo đồng, chứng từ đủ điều kiện, lịch sử đề xuất và quyết định. Ba nhóm
`OPEN`, `PROPOSED`, `DECIDED` dùng cùng logic của hàng đợi CodeCash. Khi lần nhập lịch sử không
lưu bản chấm thì `evaluation` là `null`; cột Lý do dùng `reasonCode` nếu xác định được từ điều kiện
chặn đã lưu. Phân trang, tổng số và thống kê theo trạng thái đều tính trong phạm vi người gọi.

Đặt `EXECUTION_EXCEPTION_DEMO=true` trong cấu hình execution local để tạo hợp đồng riêng
`TV4-EXCEPTION-DEMO` với hai mốc. Tắt mặc định. Việc khởi động lại không đặt lại hồ sơ đã test.

Tranh chấp (BR-B09) dùng sự kiện mở và xử lý tham chiếu cùng mã. Yêu cầu bổ sung ghi vào lịch sử
và giữ mốc ở trạng thái tạm giữ. Giải quyết gỡ điều kiện tranh chấp và đưa mốc về điều kiện còn
thiếu hoặc chờ chấm. Từ chối (BR-B05) ghi lý do và giữ điều kiện chặn để decision xử lý.

Signing lưu tệp theo hợp đồng, mốc, loại và người nộp. Execution kiểm lại biên nhận và ghi
chứng từ ở `VERIFYING`. Kết quả xác minh được thêm thành một sự kiện riêng để giữ lịch sử
chỉ thêm. Xác minh thất bại mở lại điều kiện tương ứng. Chứng từ bổ sung `OTHER` không
thay thế điều kiện bắt buộc. Khi đủ chứng từ hợp lệ, mốc chuyển `WAITING_APPROVAL`.
Sau phiếu cuối, mốc chờ chấm. Decision chấm từ gói đã ký, chứng từ đã xác minh và các sự kiện
đã ghi. Execution chỉ áp dụng kết quả còn khớp phiên bản mốc. Xem trước dùng cùng bộ luật
với phiếu giả định của người có lượt duyệt. Bật luồng bằng `EXECUTION_REQUIRE_EVIDENCE_FILES=true`,
`SIGNING_URL`, `DECISION_URL` và đặt cùng `EXECUTION_DECISION_KEY` dài ít nhất 32 byte ở Execution
và Decision. Bản ghi metadata cũ vẫn đọc được dưới trạng thái `UNVERIFIED`. Khi bật yêu cầu
tệp gốc, điều kiện tương ứng của mốc đang thực hiện mở lại để người dùng nộp tệp.

Luồng nộp nhiều chứng từ giữ hành vi của CodeCash (`domain/actions/evidence.ts`, BR-B03,
BR-B08, BR-B11, BR-B13). Giao dịch ghi cả danh sách, điều kiện mốc, audit và outbox. Một
chứng từ hoặc hóa đơn lỗi sẽ hoàn tác cả lần nộp, để người dùng sửa biểu mẫu và gửi lại.
Yêu cầu bổ sung trong lúc phê duyệt theo `domain/actions/approvals.ts` (BR-B05) ghi vào lịch
sử và audit mà không thay đổi quyết định hoặc điều kiện mốc.

## Chạy với database mới trên máy local

Từ thư mục `btl-backend-execution`, dùng Compose của repo cha và cấu hình
`service/compose.live.yaml`. Project `scw-execution-live` dùng volume PostgreSQL riêng. Signing gửi
`contract.activated` qua RabbitMQ. Execution lưu hợp đồng và mốc vào database `execution` bằng tài
khoản `execution`, trong schema `execution`. Payment gọi execution qua mạng Compose và tiếp tục
xác thực JWT do identity phát.

```powershell
$env:GATEWAY_PUBLISH_PORT = '3300'
$env:RABBITMQ_UI_PORT = '25683'
$compose = @('compose', '-p', 'scw-execution-live', '-f', '../btl-backend/compose.yaml', '-f', 'service/compose.live.yaml')
docker @compose up -d --build --wait
Invoke-RestMethod 'http://127.0.0.1:3300/api/v1/health'
docker @compose exec -T postgres psql -U execution -d execution -c "SELECT current_database(), current_user; SELECT collection, count(*) FROM execution.records GROUP BY collection ORDER BY collection;"
```

Database nghiệp vụ và danh sách tài khoản bắt đầu trống. Cấu hình tắt seed hợp đồng, Data Pack
và đăng nhập demo. Đăng ký tổ chức bằng `POST /api/v1/auth/register` hoặc trang `/register` của web.
Trong thư mục frontend, đặt `$env:VITE_API_PROXY = 'http://127.0.0.1:3300'` trước khi chạy
`pnpm.cmd dev`. Sau khi hai bên ký hợp đồng qua hệ thống, execution tự nhận gói và hiển thị cho
thành viên được cấp quyền.

Identity hiện lưu lời mời vào `mail-outbox`. Nếu quản trị stack local cần lấy lời mời đã gửi cho
một người dùng của họ, truy vấn theo địa chỉ nhận bằng tài khoản quản trị Docker trên máy.

```powershell
$recipient = Read-Host 'Email đã được mời'
@'
SELECT doc->>'link'
FROM identity.records
WHERE collection = 'mail-outbox'
  AND doc->>'kind' = 'INVITATION'
  AND lower(doc->>'to') = lower(:'recipient')
ORDER BY ord DESC LIMIT 1;
'@ | docker @compose exec -T postgres psql -X -At -v ON_ERROR_STOP=1 -v "recipient=$recipient" -U identity -d identity
```

`docker @compose stop` dừng ứng dụng và giữ dữ liệu. Chạy lại lệnh `up` để dùng cùng volume.

Đã kiểm 11 bước trên project tách riêng. Sau khi signing kích hoạt hợp đồng, execution nhận gói
qua RabbitMQ và lưu bốn mốc. Nhà cung cấp mở tranh chấp, payment gọi execution và nhận kết quả
chặn chi. API lịch sử vẫn trả sự kiện tranh chấp sau khi khởi động lại container execution.

## Chạy mock toàn bộ API TV4

Từ repo `btl-backend-execution`, chạy:

```powershell
pnpm.cmd --filter @sc/execution-service mock
```

Lệnh dùng thư mục `btl-frontend` cùng cấp với các dependency đã cài. Mở **http://127.0.0.1:5173**,
chọn **Tài khoản demo** trên màn đăng nhập. Có thể nhập `owner@tv4.test` và mật khẩu demo `demo-tv4`.
API mặc định là `http://127.0.0.1:3000/api/v1`. Đặt `EXECUTION_MOCK_PORT` nếu cổng 3000 đang dùng.
Thêm `--api-only` sau `mock` để chỉ chạy API.

Mock nạp `CT0103`, `CT0104`, bảy mốc và bảy tài khoản mẫu. Chế độ này dùng file tạm cho mỗi lần
chạy. Khởi động lại sẽ về dữ liệu ban đầu. Identity, kết quả xử lý và dữ liệu phụ thuộc đều được
mô phỏng cục bộ. Trạng thái mock chỉ phục vụ demo. Việc kiểm chữ ký, tính tiền và chấm luật thật
thuộc luồng tích hợp với TV3 và TV5.

| Ca demo | Tài khoản | Dữ liệu hoặc route |
| --- | --- | --- |
| Danh sách hợp đồng và Việc cần làm | `owner@tv4.test` hoặc `supplier@tv4.test` | `CT0103`, `CT0104` |
| Chứng từ và hóa đơn | `supplier@tv4.test` | `MS0416` chờ `SERVICE_COMPLETED` và `INVOICE`, giá trị mốc `480000000` đồng |
| Phê duyệt và từ chối | `finance@tv4.test` | Phê duyệt `MS0412`, có thể thử từ chối trên `MS0417` |
| Tranh chấp | Nhà cung cấp mở, chủ hợp đồng giải quyết | `MS0414` |
| Ngoại lệ hai người | Chủ hợp đồng đề xuất, `novaan-controller@tv4.test` quyết định | `MS0413`, chứng từ giả lập `MOCK-INVALID-EVIDENCE` |
| Nhập gói đã ký | `sysadmin@tv4.test` | `POST /contract-imports`, gói v1 |

Server mock riêng tiếp tục hỗ trợ từ chối, tranh chấp và ngoại lệ cho các bài demo tách biệt.
Có thể thử thao tác ghi qua HTTP và tải lại web để xem trạng thái.
`service/test/mock.test.mjs` chạy cả 12 thao tác và đăng
nhập mock, với PostgreSQL và RabbitMQ bị vô hiệu hóa trong phiên test.

| Endpoint đăng nhập mock | Cách dùng | Lỗi |
| --- | --- | --- |
| `GET /auth/demo-accounts` | Danh sách tài khoản giả lập | |
| `POST /auth/demo-login`, `POST /auth/login` | Email demo, hoặc email và mật khẩu demo | 400 `INVALID_INPUT`, 401 `INVALID_CREDENTIALS` |
| `GET /auth/me` | Bearer token của phiên mock | 401 `AUTHENTICATION_REQUIRED` |
| `POST /auth/refresh`, `POST /auth/logout` | Cookie của phiên mock | 401 `INVALID_SESSION` khi không thể làm mới phiên |

## Chạy thử hợp đồng và mốc

Trong repo `execution`, bật nạp dữ liệu demo và dùng kho file cục bộ. Chạy bằng PowerShell:

```powershell
$env:STORAGE_DRIVER = 'file'
$env:EXECUTION_DEMO_DATA = 'true'
pnpm.cmd dev
```

Gọi các URL sau với Bearer JWT hợp lệ của tài khoản demo `u-owner` (`B010`) hoặc `u-supplier`
(`S015`):

- `GET http://127.0.0.1:3005/api/v1/executions?search=phu+minh&limit=1`
- `GET http://127.0.0.1:3005/api/v1/executions/CT0103` trả bốn mốc. Mốc 2 đang chờ phê duyệt tài chính.
- `GET http://127.0.0.1:3005/api/v1/executions/CT0104` trả ba mốc. Mốc 2 đang chờ chứng từ.
- `GET http://127.0.0.1:3005/api/v1/milestones/MS0412` xem mốc giao hàng của `CT0103`.
- `GET http://127.0.0.1:3005/api/v1/tasks?page=1&limit=20` xem việc của người gọi.

Seed chỉ chạy khi bật biến môi trường. Chạy lại bổ sung mốc còn thiếu cho hợp đồng demo đã tồn tại
và giữ dữ liệu đã lưu. `pnpm.cmd test` tự khởi động service với kho tạm và token test để kiểm tra
cả quyền lẫn định dạng lỗi.

Khi chạy với PostgreSQL, đặt `STORAGE_DRIVER=postgres`, `DATABASE_URL` trỏ vào database của
execution và `PG_SCHEMA=execution`. Bốn API đọc đã được kiểm chứng qua gateway với PostgreSQL 18,
bao gồm đọc lại sau khi tắt seed và khởi động lại service. Đặt `DATABASE_URL` vào database thử
nghiệm khi chạy test để bộ test chassis kiểm luôn PostgreSQL.

Import `service/postman/execution.postman_collection.json` để chạy sáu request demo. Cài `baseUrl`
trỏ vào gateway và điền `accessToken` của thành viên hợp đồng, `outsideToken` của tài khoản ở tổ
chức khác có `contracts:read`. Collection không lưu token.

Với Compose đã nạp seed, mở `http://127.0.0.1:5173/submissions/MS0416`. Đăng nhập
`supplier@phuminh.vn` để gửi `SERVICE_COMPLETED` và hóa đơn tổng `480000000` đồng. Sau đó
`owner@novaan.vn` duyệt mốc. Kiểm `GET /milestones/MS0416` có `PENDING_EVALUATION` và ba bản
ghi trong collection `events` của PostgreSQL.

## Seed Data Pack cục bộ

Từ thư mục `btl-backend-execution`, cần Python và checkout `../codecash`. Chọn database
execution của stack local đang dùng. Ví dụ sau áp dụng khi PostgreSQL demo mở cổng 5432 trên host.

```powershell
pnpm.cmd build
$env:STORAGE_DRIVER = 'postgres'
$env:DATABASE_URL = 'postgres://execution:execution-dev@127.0.0.1:5432/execution'
$env:PG_SCHEMA = 'execution'
$pack = (Resolve-Path ../codecash/BangD-Case4/DataPack-CASE4_SmartContractWorkflow/01_data).Path
pnpm.cmd --filter @sc/execution-service seed:datapack $pack
```

Tham số đầu cũng nhận thư mục gốc Data Pack. Tham số thứ hai là đường dẫn checkout CodeCash
khi bố trí thư mục khác mặc định. Biến `PYTHON` chọn chương trình Python. Với kho file, dừng tiến
trình execution trước khi seed và dùng cùng `DATA_DIR` cho seed và service.

Lệnh đọc dữ liệu giả lập và dùng engine CodeCash với cấu hình `WORKFLOW` để lấy kết quả sau toàn
bộ lịch sử trong pack. Có 100 hợp đồng, 405 mốc và 1.134 sự kiện. Trạng thái `PLANNED` trong CSV là
trạng thái khởi đầu. Kết quả chạy được lưu cùng điều kiện chứng từ, phê duyệt và tham chiếu tranh
chấp. Tiền được chuyển chính xác sang chuỗi đồng nguyên. Lịch sử và danh sách tranh chấp đọc qua
API hiện có. Mã tài liệu trong CSV hiện trong lịch sử. File gốc và SHA-256 của chứng từ thuộc
luồng nộp mới.

Chạy lại trả số bản ghi thêm bằng 0 và giữ nguyên mốc đã thao tác sau seed. Nếu trước đây đã dùng
script nhập gói v1 của repo cha, lệnh nhận diện gói mẫu bằng mã tài liệu và dấu băm, giữ nguyên ID
mốc và bổ sung lịch sử, trạng thái cho mốc chưa sửa. Nếu gặp hợp đồng hoặc mốc xung đột, toàn bộ
lần nhập được hoàn tác. Lệnh chạy thủ công, từ chối môi trường production và ghi một mục audit cho
mỗi lần nhập có thay đổi. Các CSV nằm trong checkout CodeCash.

## Sự kiện

| Phát | Nhận |
| --- | --- |
| `evidence.submitted` và `approval.recorded` qua outbox, audit từ chassis | `contract.activated` v1, trường `data.package`, từ `signing`. Queue `execution.contracts` bỏ qua gói trùng và đưa gói lỗi vào DLQ sau thử lại. |
| `verification.requested` cho từng tệp đã nộp | `evidence.verified`, `evidence.rejected` từ Signing trong hàng đợi `execution.evidence-verifications`. |
|  | `payment.settled` từ Payment trong hàng đợi `execution.payments`. |

Trong `verification.requested` v1, `actor.id` là ID người nộp chứng từ từ JWT của lượt nộp.
`subject.id` và `data.evidenceId` cùng trỏ đến bản ghi chứng từ của Execution. `data.documentId`
trỏ đến tệp do Signing quản lý, và `data.kind` là `DOCUMENT`.

## Nguồn CodeCash

Tệp trong `../codecash` chuyển vào service này (xem `docs/DOI_CHIEU_CODECASH.md`), và đã chuyển chưa.

| Tệp cũ | Sang | Trạng thái |
| --- | --- | --- |
| `domain/views/contracts.ts` (`contractList`), `domain/lists.ts` (`listContracts`) | `executions.service.ts` | Đã chuyển phần danh sách, tìm kiếm và phân trang |
| `domain/views/contracts.ts` (`contractOverview`), `domain/context.ts` (`contract`, `milestoneRow`) | `executions.service.ts`, `milestones.ts` | Đã chuyển phần đọc hợp đồng, đọc mốc theo quyền và xếp mốc theo thứ tự |
| `domain/views/tasks.ts` (`taskInbox`) | `tasks.ts` | Đã chuyển nhóm việc của các mốc thực hiện dựa trên điều kiện đã lưu |
| `domain/context.ts` (`canSee`, `contractRow`), `domain/records.ts` | `executions.service.ts`, `contracts.ts` | Đã chuyển các trường danh sách và phạm vi xem |
| `domain/actions/acceptance.ts`, `amendments.ts`, `liquidation.ts` | `acceptance.ts`, `contract-lifecycle.ts` | Ngày nghiệm thu theo đề nghị, phụ lục lịch có hiệu lực và thanh lý theo số liệu chốt |
| `domain/seed.ts`, `domain/factory.ts` (`milestonesFor`), `domain/views/responsibility.ts` (`pendingItems`) | `demo.ts`, `demo-milestones.ts` | Đã chuyển hai hợp đồng và bảy mốc cùng bản chụp điều kiện sau khi chấm bằng WORKFLOW |
| `domain/datapack.ts` (`loadDataPack`), `domain/views/responsibility.ts`, `apps/engine/codecash_engine/pipeline.py` (`evaluate_all`) | `service/scripts/read-datapack.py`, `seed-datapack.ts` | Đọc Data Pack ngoài repo, dùng lại bộ chấm CodeCash và chiếu kết quả sang dữ liệu execution |

## Rà soát nghiệp vụ

Chỗ mã cũ lệch, thiếu so với `../codecash/docs/NGHIEP_VU.md`, và đã xử lý thế nào.

- `NGHIEP_VU.md` §2.2, §9.5 và lớp quyền dữ liệu trong thiết kế BTL §2. CodeCash lọc chủ yếu theo
  tổ chức. Danh sách execution kiểm thêm thành viên theo bên của gói hợp đồng. Kiểm soát viên vẫn
  đọc hợp đồng của chính tổ chức mình theo §2.2.
- BR-A01, BR-A06 và BR-A07. Đọc phân công từ gói đã ký dùng cùng phạm vi với chi tiết hợp đồng.
  API giữ nhiệm vụ và phạm vi đã lưu, còn quyền thao tác tiếp tục theo vai trò và phạm vi người gọi.
- `NGHIEP_VU.md` §9.3, §14.4. CodeCash tính trạng thái tổng hợp từ kết quả các mốc. Danh sách đầu
  tiên trả trường `lifecycle` đã lưu. Trạng thái tổng hợp sẽ được bổ sung khi kết nối decision.
- `NGHIEP_VU.md` §14.3, §14.13. API Chi tiết mốc và Việc cần làm dùng trạng thái và điều kiện đã lưu.
  Việc theo nhóm `MINE`, `UPCOMING`, `WAITING` giữ thứ tự ưu tiên theo nhóm và hạn. Hộp việc
  có mục nghiệm thu quá hạn, xem xét phụ lục, lập và xác nhận thanh lý.
- `NGHIEP_VU.md` §9.2, §14.3. Chú thích seed cũ gọi mốc đầu `CT0104` là đã chi. Seed thực tế chưa
  có lệnh chi cho mốc, nên dữ liệu demo giữ `ELIGIBLE_FOR_PAYMENT` theo kết quả chấm.
- BR-A05 và S2 trong thiết kế BTL. Nhập gói yêu cầu các bên khác nhau, mốc có sequence riêng và
  tổng tiền mốc bằng giá trị hợp đồng. Gói được lưu bất biến cùng các mốc. Kết quả xác minh nội dung
  văn bản do signing chịu trách nhiệm, vì gói v1 chỉ chứa mã băm và thông tin chữ ký.
- BR-B03, B05, B08, B11 và B13 trong thiết kế BTL. Chuyển kiểm quyền, hóa đơn và phê duyệt từ
  `domain/actions/evidence.ts`, `approvals.ts` và `shared.ts`. Chứng từ nộp theo từng loại
  trên mốc. Hóa đơn đối chiếu số đồng nguyên và danh tính bên bán từ gói đã ký nếu có.
  CodeCash kiểm tệp và chạy engine sau thao tác (§6.1, §9.4). Phần nhận bản ghi thực hiện trước,
  chờ TV3 xác minh tệp và TV5 chấm luật. Điều kiện ban đầu lấy từ mốc trong gói đã ký và bảng
  thẩm quyền theo §2.1. Execution không tự sinh kết quả RELEASE hay PENALTY.
- Theo `NGHIEP_VU.md` §3, §9.2 và §14.3, seed chiếu kết quả HOLD, REJECT, RELEASE, PENALTY của
  CodeCash sang trạng thái và điều kiện đã chấm. §14.8 bổ sung vai trò từ party để giải
  thích điều kiện phê duyệt. Đối với tranh chấp, mã giải quyết tiếp tục trỏ vào mã mở gốc (§3).

## Cải tiến so với CodeCash

Những gì làm khác hoặc tốt hơn bản cũ, và vì sao (dùng cho báo cáo).

- D1, D3. Demo chỉ nạp khi bật rõ ràng. Giá trị danh sách dùng chuỗi số nguyên theo đồng, quy đổi
  từ triệu đồng trong seed CodeCash. Mỗi bên lấy cùng danh sách với phạm vi của mình thông qua REST.
- Cập nhật điều kiện mốc, ghi chứng từ hoặc phê duyệt, audit và outbox cùng một giao dịch
  để chặn ghi trùng khi nhiều lượt gửi đến cùng lúc.
- Seed dùng giao dịch của execution, giữ các mã tham chiếu và chạy lại được. Dữ liệu demo tách
  khỏi luồng nhận gói đã ký và luồng sự kiện nghiệp vụ thật.
