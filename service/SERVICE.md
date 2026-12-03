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
| `executions/demo-milestones.ts` | Trạng thái và điều kiện của bảy mốc từ seed CodeCash |
| `executions/milestones.ts` | Kiểu bản ghi mốc và các trường mốc trả về web |
| `executions/tasks.ts` | Gom điều kiện của mốc thành việc cần làm theo bên, vai trò và nhóm ưu tiên |
| `executions/contract-package.dto.ts` | Kiểm hình dạng gói hợp đồng v1 |
| `executions/contract-imports.service.ts` | Nhận gói qua API quản trị hoặc sự kiện, lưu ảnh chụp và mốc trong một giao dịch |
| `executions/executions.controller.ts` | Đọc người gọi từ JWT, kiểm quyền và nhận yêu cầu danh sách hoặc chi tiết |
| `executions/executions.service.ts` | Kiểm phạm vi hợp đồng, tìm kiếm, phân trang và đọc các mốc của hợp đồng |
| `executions/milestone-action.dto.ts` | DTO chứng từ, hóa đơn và phê duyệt dùng chung với mock |
| `executions/milestone-actions.controller.ts` | Đọc chứng từ, lịch sử, tranh chấp và nhận các thao tác trên mốc theo quyền JWT |
| `executions/milestone-actions.service.ts` | Kiểm bên nộp, vai trò duyệt, hóa đơn, tranh chấp và ghi sự kiện mốc cùng audit và outbox |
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
  W->>S: Mở hoặc xử lý tranh chấp mốc
  S->>D: Ghi sự kiện, điều kiện chặn và audit trong cùng giao dịch
  S->>R: Relay phát dispute.opened hoặc dispute.resolved
```

## Dữ liệu sở hữu

Chỉ service này ghi các bảng (collection) dưới đây; service khác hỏi qua API hoặc sự kiện.

| Collection | Ý nghĩa | Khai báo trong `packages/contracts/resources.json`? |
| --- | --- | --- |
| parties | Bản sao chỉ đọc của các bên (mã theo identity) | chưa |
| contracts | Dữ liệu danh sách, thành viên và ảnh chụp gói v1 được nhập | có, chỉ đọc |
| milestones | Mốc của hợp đồng, hạn, số tiền bằng đồng, trạng thái đã lưu và điều kiện `pending` dùng trong API chi tiết | có, chỉ đọc |
| events | Chứng từ, hóa đơn hoặc phê duyệt đã ghi cho mốc, kèm người gửi | có, chỉ đọc và chưa cấp quyền CRUD |
| status-history | Lịch sử trạng thái mốc | chưa |
| amendments | Phụ lục | chưa |
| exceptions | Ngoại lệ | chưa |
| notes | Ghi chú | chưa |

Bản dự kiến theo `docs/PHAN_TICH_THIET_KE.md` §3; chủ service sửa khi chốt.

`contracts` có hai bên nên dùng `buyerId` và `supplierId`. API nghiệp vụ áp dụng quyền theo hai
bên và thành viên trước khi trả hợp đồng hoặc mốc. `contracts` và `milestones` bỏ trường
`organizationId`. Chi tiết mốc chỉ đi qua API nghiệp vụ có kiểm quyền trên hợp đồng cha.

## Endpoint

Chi tiết ở `service/openapi.yaml`. Mỗi endpoint có ít nhất một lỗi nghiệp vụ 4xx kèm mã.

| Phương thức, đường dẫn | Quyền | Lỗi nghiệp vụ |
| --- | --- | --- |
| `POST /contract-imports` (đã triển khai) | `contract-imports:create` của `SYSTEM_ADMIN`, signing gửi bằng sự kiện | 403 `PERMISSION_DENIED`, 409 `ALREADY_IMPORTED`, 422 `PACKAGE_INVALID` |
| `GET /executions` (đã triển khai) | `contracts:read` và đúng bên, thành viên hoặc kiểm soát viên của tổ chức | 400 `INVALID_NUMBER:limit`, 401 `AUTHENTICATION_REQUIRED`, 403 `PERMISSION_DENIED` |
| `GET /executions/{contractId}` (đã triển khai) | `contracts:read` và trong phạm vi | 401 `AUTHENTICATION_REQUIRED`, 404 `CONTRACT_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` hoặc `PERMISSION_DENIED` |
| `GET /executions/{contractId}/members` (đã triển khai) | `contracts:read` và trong phạm vi | 401 `AUTHENTICATION_REQUIRED`, 404 `CONTRACT_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` hoặc `PERMISSION_DENIED` |
| `GET /milestones/{id}` (đã triển khai) | `contracts:read` và trong phạm vi | 404 `MILESTONE_NOT_FOUND`, 403 `CONTRACT_ACCESS_DENIED` |
| `GET /milestones/{id}/payment-eligibility` (đã triển khai) | `payments:transfer`, bên mua và trong phạm vi | 403 `BUYER_ONLY`, `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `GET /milestones/{id}/evidence`, `GET /milestones/{id}/history` (đã triển khai) | `contracts:read` và trong phạm vi | 403 `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `GET /milestones/{id}/disputes` (đã triển khai) | `disputes:read` và trong phạm vi | 403 `CONTRACT_ACCESS_DENIED`, 404 `MILESTONE_NOT_FOUND` |
| `POST /milestones/{id}/evidence` (đã triển khai) | bên có thẩm quyền, trong phạm vi hợp đồng | 403 `NOT_AUTHORIZED_PARTY`, 409 `DUPLICATE_EVIDENCE`, `MILESTONE_LOCKED`, 422 `INVOICE_INVALID`, `INVOICE_AMOUNT_MISMATCH` |
| `POST /milestones/{id}/approvals` (đã triển khai) | vai trò bắt buộc của bên mua, trong phạm vi hợp đồng | 409 `ALREADY_APPROVED_BY_ROLE`, `MILESTONE_NOT_READY`, 403 `ROLE_NOT_REQUIRED` |
| `POST /milestones/{id}/rejections` (đã triển khai) | vai trò duyệt bên mua | 409 `ALREADY_VOTED`, 403 `ROLE_NOT_REQUIRED` |
| `POST /milestones/{id}/disputes`, `POST /disputes/{id}/resolution` (đã triển khai) | mở theo bên, xử lý do chủ hợp đồng hoặc pháp chế bên mua | 409 `DISPUTE_ALREADY_OPEN`, `DISPUTE_NOT_OPEN`, 403 `CANNOT_RESOLVE_DISPUTE` |
| `POST /milestones/{id}/exceptions, POST /exceptions/{id}/decision` | chủ hợp đồng, kiểm soát viên | 400 `EVENT_NOT_VOIDABLE`, 409 `SELF_APPROVAL_FORBIDDEN` |
| `GET /tasks` (đã triển khai) | `tasks:read` và trong phạm vi hợp đồng | 400 `INVALID_NUMBER:limit` |

Các endpoint chưa đánh dấu triển khai là bản nháp theo `docs/PHAN_TICH_THIET_KE.md` §6. Nhập gói
dùng schema v1 và kiểm dấu băm SHA-256 theo định dạng. TV3 xác minh bản văn bản gốc và phát sự kiện.
Số tiền trong gói và hóa đơn demo dùng chuỗi đồng nguyên chuẩn theo `money-vnd.v1.json`.
TV5 và TV4 chốt gói dữ kiện đánh giá và hợp đồng khóa, mở khóa mốc cho S4. Mốc mới nhập
lấy điều kiện chứng từ và vai trò duyệt từ gói đã ký, sau khi đủ điều kiện thì ở
`PENDING_EVALUATION` để chờ phần chấm của decision. API hiển thị cùng điều kiện cho các gói v1
đã nhập trước đây còn trống điều kiện. Loại chứng từ chưa có trong bảng thẩm quyền trở thành
điều kiện cần rà soát dữ liệu.

API members trả từng nhiệm vụ từ `members[]` trong snapshot đã ký. Các giá trị
`userId`, `side`, `duty` và danh sách `milestones` có trong snapshot được giữ
nguyên khi đọc lại. API không tra phân công hiện tại. Một người có thể có nhiều nhiệm vụ.
`milestones` chứa `sequence` của các mốc được khai báo. `milestones: null` nghĩa
là snapshot chưa khai báo phạm vi mốc. Payment chỉ có căn cứ đối chiếu mốc khi snapshot
có danh sách tường minh. Với dữ liệu demo hoặc Data Pack thiếu snapshot, API đọc thành viên
đã lưu với `duty: null` và `milestones: null`. Quyền thao tác vẫn do API nghiệp vụ
tương ứng kiểm tra.

Kiểm tra điều kiện chi đọc trạng thái đã lưu. Theo nghiệp vụ CodeCash §3 và §9, cả RELEASE
(`ELIGIBLE_FOR_PAYMENT`) lẫn PENALTY (`PAID_WITH_PENALTY`) đều có thể lập lệnh nếu hợp đồng
còn hiệu lực và không có điều kiện chặn nghiệp vụ. Payment cần tiếp tục khoá mốc và đối chiếu quyết
định trong S4. API chỉ trả mã mốc, mã hợp đồng, trạng thái và cờ `eligible`.

Tranh chấp (BR-B09) dùng sự kiện mở và xử lý tham chiếu cùng mã. Yêu cầu bổ sung ghi vào lịch sử
và giữ mốc ở trạng thái tạm giữ. Giải quyết gỡ điều kiện tranh chấp và đưa mốc về điều kiện còn
thiếu hoặc chờ chấm. Từ chối (BR-B05) ghi lý do và giữ điều kiện chặn để decision xử lý.

Hai API ghi dùng các điều kiện theo bên và vai trò đã lưu trên mốc. Khi đủ chứng từ, điều kiện
phê duyệt đang chờ được mở và mốc chuyển `WAITING_APPROVAL`. Khi đã ghi đủ phê duyệt theo yêu cầu,
mốc chuyển `PENDING_EVALUATION`. Chứng từ được ghi theo metadata khai báo với
`verificationStatus: UNVERIFIED`, chờ tích hợp tải và xác minh tệp của signing.
Điều kiện `DONE` ở giai đoạn này biểu thị khai báo hoặc phê duyệt đã được ghi.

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

Các thao tác từ chối, tranh chấp và ngoại lệ vẫn được mô phỏng trong server mock.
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

## Sự kiện

| Phát | Nhận |
| --- | --- |
| `evidence.submitted` và `approval.recorded` qua outbox, audit từ chassis | `contract.activated` v1, trường `data.package`, từ `signing`. Queue `execution.contracts` bỏ qua gói trùng và đưa gói lỗi vào DLQ sau thử lại. |

## Nguồn CodeCash

Tệp trong `../codecash` chuyển vào service này (xem `docs/DOI_CHIEU_CODECASH.md`), và đã chuyển chưa.

| Tệp cũ | Sang | Trạng thái |
| --- | --- | --- |
| `domain/views/contracts.ts` (`contractList`), `domain/lists.ts` (`listContracts`) | `executions.service.ts` | Đã chuyển phần danh sách, tìm kiếm và phân trang |
| `domain/views/contracts.ts` (`contractOverview`), `domain/context.ts` (`contract`, `milestoneRow`) | `executions.service.ts`, `milestones.ts` | Đã chuyển phần đọc hợp đồng, đọc mốc theo quyền và xếp mốc theo thứ tự |
| `domain/views/tasks.ts` (`taskInbox`) | `tasks.ts` | Đã chuyển nhóm việc của các mốc thực hiện dựa trên điều kiện đã lưu |
| `domain/context.ts` (`canSee`, `contractRow`), `domain/records.ts` | `executions.service.ts`, `contracts.ts` | Đã chuyển các trường danh sách và phạm vi xem |
| `domain/seed.ts`, `domain/factory.ts` (`milestonesFor`), `domain/views/responsibility.ts` (`pendingItems`) | `demo.ts`, `demo-milestones.ts` | Đã chuyển hai hợp đồng và bảy mốc cùng bản chụp điều kiện sau khi chấm bằng WORKFLOW |

## Rà soát nghiệp vụ

Chỗ mã cũ lệch, thiếu so với `../codecash/docs/NGHIEP_VU.md`, và đã xử lý thế nào.

- `NGHIEP_VU.md` §2.2, §9.5 và lớp quyền dữ liệu trong thiết kế BTL §2. CodeCash lọc chủ yếu theo
  tổ chức. Danh sách execution kiểm thêm thành viên theo bên của gói hợp đồng. Kiểm soát viên vẫn
  đọc hợp đồng của chính tổ chức mình theo §2.2.
- `NGHIEP_VU.md` §9.3, §14.4. CodeCash tính trạng thái tổng hợp từ kết quả các mốc. Danh sách đầu
  tiên trả trường `lifecycle` đã lưu. Trạng thái tổng hợp sẽ được bổ sung khi kết nối decision.
- `NGHIEP_VU.md` §14.3, §14.13. API Chi tiết mốc và Việc cần làm dùng trạng thái và điều kiện đã lưu.
  Việc theo nhóm `MINE`, `UPCOMING`, `WAITING` giữ thứ tự ưu tiên theo nhóm và hạn. Chi tiết người
  thực hiện, cảnh báo quá hạn và việc của phụ lục, thanh lý sẽ được bổ sung khi triển khai các luồng đó.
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

## Cải tiến so với CodeCash

Những gì làm khác hoặc tốt hơn bản cũ, và vì sao (dùng cho báo cáo).

- D1, D3. Demo chỉ nạp khi bật rõ ràng. Giá trị danh sách dùng chuỗi số nguyên theo đồng, quy đổi
  từ triệu đồng trong seed CodeCash. Mỗi bên lấy cùng danh sách với phạm vi của mình thông qua REST.
- Cập nhật điều kiện mốc, ghi chứng từ hoặc phê duyệt, audit và outbox cùng một giao dịch
  để chặn ghi trùng khi nhiều lượt gửi đến cùng lúc.
