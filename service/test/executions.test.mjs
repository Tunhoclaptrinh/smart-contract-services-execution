import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  bootstrapService,
  MemoryBus,
  newEvent,
  Repository,
  signActorToken,
} from "@sc/nest-common";
import { executionOptions } from "../dist/execution.module.js";
import { ContractImportsService } from "../dist/executions/contract-imports.service.js";
import { seedDemoContracts } from "../dist/executions/demo.js";
import { seedDemoExceptions } from "../dist/executions/demo-exceptions.js";
import { seedDataPack } from "../dist/executions/seed-datapack.js";

let app;
let dataDir;
let base;

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "execution-http-"));
  Object.assign(process.env, {
    NODE_ENV: "test",
    PORT: "0",
    API_HOST: "127.0.0.1",
    STORAGE_DRIVER: "file",
    DATA_DIR: dataDir,
    JWT_KEY_DIR: dataDir,
    JWT_PRIVATE_KEY: "",
    JWT_PUBLIC_KEY: "",
    JWKS_URL: "",
    BUS_URL: "",
    EXECUTION_DEMO_DATA: "true",
  });
  app = await bootstrapService(executionOptions);
  base = `${await app.getUrl()}/api/v1`;
});

after(async () => {
  await app?.close();
  if (dataDir) {
    for (const file of ["records.json", "signing.pem"]) {
      await rm(join(dataDir, file), { force: true });
    }
    await rmdir(dataDir);
  }
});

const buyer = { id: "u-owner", organizationId: "B010", role: "CONTRACT_OWNER" };
const supplier = { id: "u-supplier", organizationId: "S015", role: "SUPPLIER" };

function get(path, actor, options = {}) {
  const headers = actor
    ? {
        Authorization: `Bearer ${signActorToken({
          email: `${actor.id}@example.test`,
          displayName: actor.id,
          roleChipOrganization: actor.organizationId,
          partyId: null,
          title: "",
          permissions: [],
          ...actor,
        })}`,
      }
    : {};
  return fetch(`${base}${path}`, {
    ...options,
    headers: { ...headers, ...options.headers },
  });
}

test("lists signed demo contracts for their buyer and supplier", async () => {
  for (const actor of [buyer, supplier]) {
    const response = await get("/executions", actor);
    assert.equal(response.status, 200);
    const { success, data, requestId } = await response.json();
    assert.equal(success, true);
    assert.ok(requestId);
    assert.equal(data.total, 2);
    assert.deepEqual(
      data.items.map(({ id }) => id),
      ["CT0103", "CT0104"],
    );
    assert.equal(data.items[0].valueVnd, "1850000000");
    assert.equal(Object.hasOwn(data.items[0], "members"), false);
  }
});

test("filters by accent-insensitive text and paginates within the caller's scope", async () => {
  const response = await get(
    "/executions?search=phu+minh&limit=1&page=2",
    buyer,
  );
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.page, 2);
  assert.equal(data.totalPages, 2);
  assert.equal(data.total, 2);
  assert.deepEqual(
    data.items.map(({ id }) => id),
    ["CT0104"],
  );
});

test("requires the right organization and membership, with organization scope for controllers", async () => {
  for (const actor of [
    { ...buyer, organizationId: "B999" },
    { ...buyer, id: "u-absent" },
    { ...supplier, organizationId: buyer.organizationId },
  ]) {
    const response = await get("/executions", actor);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.deepEqual(data.items, []);
    assert.equal(data.total, 0);
  }
  const response = await get("/executions", {
    ...buyer,
    id: "u-novaan-controller",
    role: "ADMIN_AUDITOR",
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).data.total, 2);
});

test("returns problem details for missing credentials, denied roles and invalid query fields", async () => {
  for (const [path, actor, status, code] of [
    ["/executions", undefined, 401, "AUTHENTICATION_REQUIRED"],
    [
      "/executions",
      { ...buyer, role: "SYSTEM_ADMIN" },
      403,
      "PERMISSION_DENIED",
    ],
    ["/executions?limit=101", buyer, 400, "INVALID_NUMBER:limit"],
    [
      "/executions?organizationId=S015",
      buyer,
      400,
      "UNKNOWN_FIELD:organizationId",
    ],
  ]) {
    const response = await get(path, actor);
    assert.equal(response.status, status);
    assert.match(
      response.headers.get("content-type"),
      /application\/problem\+json/,
    );
    assert.equal((await response.json()).code, code);
  }
});

test("keeps contract records out of the generic resource listing", async () => {
  const response = await get("/resources/contracts", buyer);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data.items, []);
});

test("returns only the requested contract's milestones in sequence with CodeCash amounts and states", async () => {
  for (const [actor, id, expected] of [
    [
      buyer,
      "CT0103",
      [
        ["MS0411", "370000000", "ELIGIBLE_FOR_PAYMENT"],
        ["MS0412", "740000000", "WAITING_APPROVAL"],
        ["MS0413", "555000000", "WAITING_EVIDENCE"],
        ["MS0414", "185000000", "WAITING_EVIDENCE"],
      ],
    ],
    [
      supplier,
      "CT0104",
      [
        ["MS0415", "288000000", "ELIGIBLE_FOR_PAYMENT"],
        ["MS0416", "480000000", "WAITING_EVIDENCE"],
        ["MS0417", "192000000", "WAITING_EVIDENCE"],
      ],
    ],
  ]) {
    const response = await get(`/executions/${id}`, actor);
    assert.equal(response.status, 200);
    const { data } = await response.json();
    assert.equal(data.contract.id, id);
    assert.ok(data.milestones.every((m) => m.contractId === id));
    assert.deepEqual(
      data.milestones.map((m) => [m.id, m.plannedVnd, m.status]),
      expected,
    );
    assert.deepEqual(
      data.milestones.map((m) => m.sequence),
      expected.map((_, index) => index + 1),
    );
    const total = data.milestones.reduce(
      (sum, m) => sum + BigInt(m.plannedVnd),
      0n,
    );
    assert.equal(total.toString(), data.contract.valueVnd);
    const blocking = data.milestones[1].pending.filter(
      (item) => item.state === "BLOCKING",
    );
    assert.deepEqual(
      blocking.map(({ side, subject }) => [side, subject]),
      id === "CT0103"
        ? [["BUYER", "FINANCE_APPROVER"]]
        : [
            ["SUPPLIER", "SERVICE_COMPLETED"],
            ["SUPPLIER", "INVOICE"],
          ],
    );
  }
});

test("rejects unauthorized detail access and returns a specific error for a missing contract", async () => {
  for (const [id, actor, status, code] of [
    ["CT0103", undefined, 401, "AUTHENTICATION_REQUIRED"],
    ["CT0103", { ...buyer, id: "u-absent" }, 403, "CONTRACT_ACCESS_DENIED"],
    [
      "CT0103",
      { ...buyer, organizationId: "B999" },
      403,
      "CONTRACT_ACCESS_DENIED",
    ],
    ["CT0999", buyer, 404, "CONTRACT_NOT_FOUND"],
  ]) {
    const response = await get(`/executions/${id}`, actor);
    assert.equal(response.status, status);
    assert.match(
      response.headers.get("content-type"),
      /application\/problem\+json/,
    );
    const problem = await response.json();
    assert.equal(problem.code, code);
    assert.equal(Object.hasOwn(problem, "data"), false);
  }
});

test("fills missing demo milestones without duplicating rows or replacing stored state", async () => {
  const repo = app.get(Repository);
  await repo.mutate("milestones", (rows) => {
    rows.splice(
      rows.findIndex(({ id }) => id === "MS0412"),
      1,
    );
    rows.find(({ id }) => id === "MS0411").status = "COMPLETED";
  });

  await seedDemoContracts(repo);
  await seedDemoContracts(repo);

  const response = await get("/executions/CT0103", buyer);
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.deepEqual(
    data.milestones.map((m) => m.id),
    ["MS0411", "MS0412", "MS0413", "MS0414"],
  );
  assert.equal(data.milestones[0].status, "COMPLETED");
  assert.equal(data.milestones[1].status, "WAITING_APPROVAL");
});

test("reads a milestone only within its parent contract's scope", async () => {
  const response = await get("/milestones/MS0412", supplier);
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.contractId, "CT0103");
  assert.equal(data.status, "WAITING_APPROVAL");
  const forbidden = await get("/milestones/MS0412", {
    ...buyer,
    id: "u-absent",
  });
  assert.equal(forbidden.status, 403);
  assert.equal((await forbidden.json()).code, "CONTRACT_ACCESS_DENIED");
  const missing = await get("/milestones/MS0999", buyer);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "MILESTONE_NOT_FOUND");
});

test("groups authenticated tasks by the caller's work and hides other contracts", async () => {
  const finance = { ...buyer, id: "u-finance", role: "FINANCE_APPROVER" };
  const response = await get("/tasks", finance);
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.ok(
    data.items.some(
      ({ id, group }) => id === "APPROVE_PAYMENT:MS0412" && group === "MINE",
    ),
  );
  assert.ok(
    data.items.some(
      ({ id, group }) =>
        id === "APPROVE_PAYMENT:MS0413" && group === "UPCOMING",
    ),
  );
  assert.ok(data.items.every(({ milestoneId }) => milestoneId !== "MS0411"));
  const supplierTasks = await get("/tasks", supplier);
  const issues = (await supplierTasks.json()).data.items;
  assert.ok(
    issues.some(
      ({ id, group }) => id === "SUBMIT_EVIDENCE:MS0416" && group === "MINE",
    ),
  );
  assert.ok(
    issues.some(
      ({ id, group }) => id === "FOLLOW_UP:MS0412" && group === "WAITING",
    ),
  );
  assert.ok(!issues.some(({ kind }) => kind === "APPROVE_PAYMENT"));
  const outside = await get("/tasks", { ...finance, organizationId: "B999" });
  assert.equal((await outside.json()).data.total, 0);
  const invalid = await get("/tasks?limit=101", finance);
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, "INVALID_NUMBER:limit");
});

function signedPackage(id) {
  return {
    schema: "SCW_CONTRACT_PACKAGE_V1",
    contract: {
      id,
      code: id,
      title: "Signed fixture",
      type: "GOODS",
      valueVnd: "900000000000000001",
      start: "2026-09-01",
      end: "2027-02-01",
      approvalPolicy: "SINGLE_BUYER_APPROVAL",
    },
    parties: {
      buyer: { id: "B010", name: "Nova An" },
      supplier: { id: "S015", name: "Phú Minh" },
    },
    members: [{ userId: "u-owner", side: "BUYER", duty: "APPROVER" }],
    milestones: [
      {
        sequence: 1,
        type: "DELIVERY",
        due: "2026-10-01",
        percent: "100",
        plannedVnd: "900000000000000001",
        requiredEvents: ["DELIVERY"],
        approvalRoles: ["CONTRACT_OWNER"],
      },
    ],
    document: {
      id: "doc-1",
      sha256: "a".repeat(64),
      sealedAt: "2026-08-28T04:00:00Z",
    },
    signatures: [
      {
        step: 1,
        signerId: "u-owner",
        signedAt: "2026-08-28T03:00:00Z",
        level: "SIMULATED",
      },
    ],
    ruleSet: { id: "R_GOODS_STD", version: "1" },
  };
}

test("allows an administrator to import a valid package and refuses invalid or repeated imports", async () => {
  const admin = { id: "u-admin", organizationId: "OPS", role: "SYSTEM_ADMIN" };
  const pkg = signedPackage("APP-HTTP-1");
  const send = (actor, body) =>
    get("/contract-imports", actor, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const denied = await send(buyer, pkg);
  assert.equal(denied.status, 403);
  const invalidAmount = await send(admin, {
    ...pkg,
    contract: { ...pkg.contract, valueVnd: `0${pkg.contract.valueVnd}` },
  });
  assert.equal(invalidAmount.status, 422);
  assert.equal((await invalidAmount.json()).code, "PACKAGE_INVALID");
  const invalid = await send(admin, {
    ...pkg,
    document: { ...pkg.document, sha256: "fake" },
  });
  assert.equal(invalid.status, 422);
  assert.equal((await invalid.json()).code, "PACKAGE_INVALID");
  const imported = await send(admin, pkg);
  assert.equal(imported.status, 201, await imported.clone().text());
  assert.equal((await imported.json()).data.id, pkg.contract.id);
  const duplicate = await send(admin, pkg);
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, "ALREADY_IMPORTED");
  const { data } = await (
    await get(`/executions/${pkg.contract.id}`, buyer)
  ).json();
  assert.equal(data.milestones.length, 1);
  assert.equal(data.milestones[0].plannedVnd, "900000000000000001");
  assert.equal(data.milestones[0].status, "WAITING_EVIDENCE");
  assert.deepEqual(
    data.milestones[0].pending.map(({ kind, state, side }) => [
      kind,
      state,
      side,
    ]),
    [
      ["EVIDENCE", "BLOCKING", "SUPPLIER"],
      ["APPROVAL", "WAITING", "BUYER"],
    ],
  );
  assert.equal(Object.hasOwn(data.contract, "snapshot"), false);
});

test("reads signed member duties and their milestone scopes within the contract", async () => {
  const admin = { id: "u-admin", organizationId: "OPS", role: "SYSTEM_ADMIN" };
  const finance = { ...buyer, id: "u-finance", role: "FINANCE_APPROVER" };
  const pkg = signedPackage("APP-MEMBERS-1");
  const members = [
    { userId: buyer.id, side: "BUYER", duty: "EXECUTOR", milestones: [1] },
    { userId: buyer.id, side: "BUYER", duty: "APPROVER", milestones: [2] },
    { userId: finance.id, side: "BUYER", duty: "REPRESENTATIVE" },
    { userId: supplier.id, side: "SUPPLIER", duty: "REPRESENTATIVE" },
  ];
  pkg.members = members;
  pkg.contract.valueVnd = "100";
  const [milestone] = pkg.milestones;
  pkg.milestones = [
    { ...milestone, percent: "75", plannedVnd: "75" },
    { ...milestone, sequence: 2, percent: "25", plannedVnd: "25" },
  ];
  const imported = await get("/contract-imports", admin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(pkg),
  });
  assert.equal(imported.status, 201, await imported.text());

  const path = `/executions/${pkg.contract.id}/members`;
  const response = await get(path, finance, {
    headers: { "x-request-id": "tv5-members" },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    data: {
      contractId: pkg.contract.id,
      members: members.map((member) => ({ milestones: null, ...member })),
    },
    requestId: "tv5-members",
  });

  for (const [url, actor, status, code] of [
    [path, undefined, 401, "AUTHENTICATION_REQUIRED"],
    [path, admin, 403, "PERMISSION_DENIED"],
    [path, { ...finance, id: "u-unassigned" }, 403, "CONTRACT_ACCESS_DENIED"],
    [
      path,
      { ...finance, organizationId: "B999" },
      403,
      "CONTRACT_ACCESS_DENIED",
    ],
    ["/executions/missing/members", finance, 404, "CONTRACT_NOT_FOUND"],
  ]) {
    const denied = await get(url, actor);
    assert.equal(denied.status, status);
    assert.equal((await denied.json()).code, code);
  }
});

test("returns unknown duties and scopes for demo members without a signed package", async () => {
  const response = await get("/executions/CT0103/members", buyer);
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data.contractId, "CT0103");
  assert.deepEqual(
    data.members.map(({ userId }) => userId),
    ["u-owner", "u-legal", "u-finance", "u-secondary", "u-supplier"],
  );
  for (const member of data.members) {
    assert.equal(member.duty, null);
    assert.equal(member.milestones, null);
  }
});

test("deduplicates activated contracts by package identity and parks an invalid event", async () => {
  const bus = new MemoryBus();
  await app.get(ContractImportsService).subscribe(bus);
  const pkg = signedPackage("APP-EVENT-1");
  const activate = (value) =>
    newEvent({
      source: "signing",
      type: "contract.activated",
      subject: { resource: "contracts", id: pkg.contract.id },
      data: { package: value },
    });
  const event = activate(pkg);
  await bus.publish(event);
  await bus.publish(event);
  await bus.publish(activate(pkg));
  const invalid = activate({ ...pkg, signatures: [] });
  await bus.publish(invalid);
  assert.deepEqual(await bus.deadLetters("execution.contracts"), [invalid]);
  const repo = app.get(Repository);
  assert.equal(
    (await repo.list("contracts")).filter(({ id }) => id === pkg.contract.id)
      .length,
    1,
  );
  assert.equal(
    (await repo.list("milestones")).filter(
      ({ contractId }) => contractId === pkg.contract.id,
    ).length,
    1,
  );
});

test("records evidence and invoice atomically, then accepts one approval per role", async () => {
  const id = "MS0416";
  const path = `/milestones/${id}`;
  const send = (action, actor, value) =>
    get(`${path}/${action}`, actor, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  const problem = async (response, status, code) => {
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).code, code);
  };
  const proof = {
    eventType: "SERVICE_COMPLETED",
    fileName: "completion.pdf",
    sha256: "a".repeat(64),
  };
  const invoice = {
    eventType: "INVOICE",
    fileName: "invoice.pdf",
    sha256: "b".repeat(64),
    invoice: {
      symbol: "DEMO",
      number: "01",
      issueDate: "2026-10-12",
      sellerTaxCode: "TV4-DEMO",
      buyerTaxCode: "TV4-BUYER",
      netVnd: "436363636",
      vatRatePct: "10",
      vatVnd: "43636364",
      amountVnd: "480000000",
    },
  };

  await problem(
    await send(
      "evidence",
      { ...buyer, id: "u-legal", role: "LEGAL_REVIEWER" },
      proof,
    ),
    403,
    "NOT_AUTHORIZED_PARTY",
  );
  await problem(await send("approvals", buyer, {}), 409, "MILESTONE_NOT_READY");
  await problem(
    await send("approvals", supplier, {}),
    403,
    "PERMISSION_DENIED",
  );
  await problem(
    await send("evidence", supplier, {
      ...proof,
      organizationId: buyer.organizationId,
    }),
    400,
    "UNKNOWN_FIELD:organizationId",
  );

  const replies = await Promise.all([
    send("evidence", supplier, proof),
    send("evidence", supplier, proof),
  ]);
  const accepted = replies.find(({ status }) => status === 201);
  const replay = replies.find(({ status }) => status === 409);
  assert.ok(accepted && replay);
  assert.equal((await accepted.json()).data.status, "WAITING_EVIDENCE");
  await problem(replay, 409, "DUPLICATE_EVIDENCE");

  await problem(
    await send("evidence", supplier, { ...invoice, invoice: undefined }),
    422,
    "INVOICE_INVALID",
  );
  await problem(
    await send("evidence", supplier, {
      ...invoice,
      invoice: { ...invoice.invoice, vatVnd: "0" },
    }),
    422,
    "INVOICE_INVALID",
  );
  await problem(
    await send("evidence", supplier, {
      ...invoice,
      invoice: {
        ...invoice.invoice,
        netVnd: "100",
        vatVnd: "0",
        amountVnd: "100",
      },
    }),
    422,
    "INVOICE_AMOUNT_MISMATCH",
  );
  const submitted = await send("evidence", supplier, invoice);
  assert.equal(submitted.status, 201, await submitted.clone().text());
  assert.equal((await submitted.json()).data.status, "WAITING_APPROVAL");
  await problem(
    await send(
      "approvals",
      { ...buyer, id: "u-finance", role: "FINANCE_APPROVER" },
      {},
    ),
    403,
    "ROLE_NOT_REQUIRED",
  );
  const approved = await send("approvals", buyer, { note: "" });
  assert.equal(approved.status, 201, await approved.clone().text());
  assert.equal((await approved.json()).data.status, "PENDING_EVALUATION");
  await problem(
    await send("approvals", buyer, {}),
    409,
    "ALREADY_APPROVED_BY_ROLE",
  );

  const { data: milestone } = await (await get(path, buyer)).json();
  assert.equal(milestone.status, "PENDING_EVALUATION");
  assert.ok(milestone.pending.every(({ state }) => state === "DONE"));
  const repository = app.get(Repository);
  const events = (await repository.list("events")).filter(
    ({ milestoneId }) => milestoneId === id,
  );
  assert.deepEqual(events.map(({ kind }) => kind).sort(), [
    "APPROVAL",
    "EVIDENCE",
    "EVIDENCE",
  ]);
  assert.equal(
    events.find(({ eventType }) => eventType === "INVOICE").invoice.amountVnd,
    "480000000",
  );
  assert.ok(
    events
      .filter(({ kind }) => kind === "EVIDENCE")
      .every(({ verificationStatus }) => verificationStatus === "UNVERIFIED"),
  );
  const outbox = (await repository.list("outbox")).filter(
    ({ event }) => event.subject.id === id,
  );
  assert.deepEqual(outbox.map(({ event }) => event.type).sort(), [
    "approval.recorded",
    "evidence.submitted",
    "evidence.submitted",
  ]);
});

test("blocks writes to a milestone after payment was requested", async () => {
  const repository = app.get(Repository);
  await repository.mutate("milestones", (rows) => {
    const milestone = rows.find(({ id }) => id === "MS0412");
    milestone.status = "PAYMENT_REQUESTED";
    milestone.version++;
  });
  const response = await get(
    "/milestones/MS0412/approvals",
    { ...buyer, id: "u-finance", role: "FINANCE_APPROVER" },
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).code, "MILESTONE_LOCKED");
});

test("reports payment eligibility for the buyer's finance approver only", async () => {
  const finance = { ...buyer, id: "u-finance", role: "FINANCE_APPROVER" };
  const eligible = await get("/milestones/MS0415/payment-eligibility", finance);
  assert.equal(eligible.status, 200);
  assert.deepEqual((await eligible.json()).data, {
    milestoneId: "MS0415",
    contractId: "CT0104",
    status: "ELIGIBLE_FOR_PAYMENT",
    eligible: true,
  });
  const blocked = await get("/milestones/MS0412/payment-eligibility", finance);
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json()).data.eligible, false);
  assert.equal(
    (await get("/milestones/MS0415/payment-eligibility", supplier)).status,
    403,
  );
  assert.equal(
    (
      await get("/milestones/MS0415/payment-eligibility", {
        ...finance,
        organizationId: "B999",
      })
    ).status,
    403,
  );
  assert.equal(
    (await get("/milestones/missing/payment-eligibility", finance)).status,
    404,
  );
});

test("records dispute, blocks payment, and only lets the buyer resolve it", async () => {
  const milestone = "/milestones/MS0414";
  const post = (path, actor, body) =>
    get(path, actor, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const created = await post(`${milestone}/disputes`, supplier, {
    note: "Missing warranty terms",
  });
  assert.equal(created.status, 201);
  const { id, status } = (await created.json()).data;
  assert.equal(status, "ON_HOLD");
  const duplicate = await post(`${milestone}/disputes`, buyer, {
    note: "Same issue",
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).code, "DISPUTE_ALREADY_OPEN");
  const resolve = `/disputes/${id}/resolution`;
  assert.equal(
    (await post(resolve, supplier, { option: "RESOLVE", note: "Closed" }))
      .status,
    403,
  );
  assert.equal(
    (
      await post(resolve, buyer, {
        option: "REQUEST_INFO",
        note: "Send the signed terms",
      })
    ).status,
    200,
  );
  const openList = (await (await get(`${milestone}/disputes`, buyer)).json())
    .data;
  assert.equal(openList[0].status, "OPEN");
  assert.equal(openList[0].history[0].kind, "REQUEST_INFO");
  const resolved = await post(resolve, buyer, {
    option: "RESOLVE",
    note: "Terms confirmed",
  });
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).data.status, "WAITING_EVIDENCE");
  const finalList = (
    await (await get(`${milestone}/disputes`, supplier)).json()
  ).data;
  assert.equal(finalList[0].status, "RESOLVED");
  assert.equal(finalList[0].history.length, 2);
  const history = (await (await get(`${milestone}/history`, supplier)).json())
    .data;
  assert.equal(history[0].kind, "DISPUTE_RESOLVED");
  assert.equal(
    (await post(resolve, buyer, { option: "RESOLVE", note: "Again" })).status,
    409,
  );
});

test("records evidence metadata for the same contract members who can read the milestone", async () => {
  const milestone = "/milestones/MS0414";
  const receipt = await get(`${milestone}/evidence`, supplier, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      eventType: "WARRANTY_COMPLETED",
      fileName: "completion.pdf",
      sha256: "e".repeat(64),
    }),
  });
  assert.equal(receipt.status, 201);
  const response = await get(`${milestone}/evidence`, buyer);
  assert.equal(response.status, 200);
  const { data } = await response.json();
  assert.equal(data[0].fileName, "completion.pdf");
  assert.equal(data[0].verificationStatus, "UNVERIFIED");
  assert.equal(
    (await get(`${milestone}/evidence`, { ...buyer, organizationId: "B999" }))
      .status,
    403,
  );
});

test("seeds and replays Data Pack history on legacy API ids without overwriting live state", async () => {
  const id = "CT-DATAPACK-TEST";
  const sourceMilestone = "MS-DATAPACK-TEST";
  const legacy = signedPackage(id);
  legacy.contract.valueVnd = legacy.milestones[0].plannedVnd = "2500000";
  legacy.document.id = `CTR-${id}`;
  legacy.document.sha256 = createHash("sha256").update(id).digest("hex");
  await app.get(ContractImportsService).importContract(legacy);

  const row = { data_is_synthetic: "TRUE", contract_id: id };
  const event = {
    ...row,
    milestone_id: sourceMilestone,
    actor_party_id: "S015",
    actor_party_type: "SUPPLIER",
    actor_role: "SUPPLIER",
    event_source: "PORTAL",
    event_note: "Historical test event",
  };
  const pack = {
    parties: {
      B010: { party_id: "B010", party_name: "Test buyer" },
      S015: { party_id: "S015", party_name: "Test supplier" },
    },
    contracts: {
      [id]: {
        ...row,
        buyer_id: "B010",
        supplier_id: "S015",
        signing_date: "2026-08-28",
        contract_type: "GOODS",
        contract_title: "Synthetic signed contract",
        contract_value_vnd_mn: "2.50",
        start_date: "2026-09-01",
        end_date: "2027-02-01",
      },
    },
    milestones: {
      [sourceMilestone]: {
        ...row,
        milestone_id: sourceMilestone,
        milestone_sequence: "1",
        milestone_type: "DELIVERY",
        milestone_name: "Historical delivery",
        planned_payment_vnd_mn: "2.50",
        due_date: "2026-10-01",
        required_event_types: "DELIVERY",
        required_approval_roles: "CONTRACT_OWNER",
      },
    },
    events: [
      {
        ...event,
        event_id: "EV-DATAPACK-EVIDENCE",
        event_type: "DELIVERY",
        event_status: "CONFIRMED",
        document_id: "DN-DATAPACK-TEST",
        event_timestamp: "2026-09-10T09:50:00",
        contract_event_sequence: "1",
      },
      {
        ...event,
        event_id: "EV-DATAPACK-DISPUTE",
        event_type: "DISPUTE_OPENED",
        event_status: "OPEN",
        event_timestamp: "2026-09-11T10:00:00",
        contract_event_sequence: "2",
      },
    ],
    evaluations: {
      [sourceMilestone]: {
        status: "ON_HOLD",
        decision: "HOLD",
        reason_code: "OPEN_DISPUTE",
        evidence: ["EV-DATAPACK-EVIDENCE", "EV-DATAPACK-DISPUTE"],
        missing: [],
        unauthorized: [],
        open_dispute_ids: ["EV-DATAPACK-DISPUTE"],
        valid_rejection_count: 0,
        valid_approval_count: 0,
        quorum: 1,
      },
    },
  };
  const repo = app.get(Repository);
  assert.deepEqual(await seedDataPack(repo, pack), {
    contracts: 1,
    milestones: 1,
    events: 2,
  });
  const path = `/milestones/${id}:1`;
  assert.equal((await (await get(path, buyer)).json()).data.status, "ON_HOLD");
  const history = (await (await get(`${path}/history`, supplier)).json()).data;
  assert.deepEqual(
    history.map(({ kind }) => kind),
    ["DISPUTE_OPENED", "EVIDENCE"],
  );
  assert.equal(history[1].documentId, "DN-DATAPACK-TEST");
  assert.equal(history[1].at, "2026-09-10T02:50:00.000Z");
  assert.deepEqual(
    (await (await get(`${path}/evidence`, supplier)).json()).data,
    [],
  );
  const resolved = await get(
    "/disputes/EV-DATAPACK-DISPUTE/resolution",
    buyer,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        option: "RESOLVE",
        note: "Reviewed historical dispute",
      }),
    },
  );
  assert.equal(resolved.status, 200);
  assert.deepEqual(await seedDataPack(repo, pack), {
    contracts: 0,
    milestones: 0,
    events: 0,
  });
  const disputes = (await (await get(`${path}/disputes`, buyer)).json()).data;
  assert.equal(disputes[0].status, "RESOLVED");
  assert.equal(
    (await (await get(path, buyer)).json()).data.status,
    "WAITING_APPROVAL",
  );
});

test("enforces two-person exception decisions and keeps the original evidence in history", async () => {
  await seedDemoExceptions(app.get(Repository));
  const controller = {
    id: "u-controller",
    organizationId: buyer.organizationId,
    role: "ADMIN_AUDITOR",
  };
  const otherController = {
    ...controller,
    id: "u-other-controller",
    organizationId: supplier.organizationId,
  };
  const milestoneId = "TV4-EXCEPTION-DEMO:1";
  const milestone = "/milestones/" + encodeURIComponent(milestoneId);
  const path = milestone + "/exceptions";
  const eventId = milestoneId + ":DELIVERY";
  const post = (url, actor, body) =>
    get(url, actor, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const read = async (url, actor) => {
    const response = await get(url, actor);
    assert.equal(response.status, 200);
    return (await response.json()).data;
  };
  const assertProblem = async (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal((await response.json()).code, code);
  };

  const original = await read(path, buyer);
  assert.equal(original.canPropose, true);
  assert.equal(original.candidates[0].id, eventId);
  await assertProblem(await get(path, supplier), 403, "PERMISSION_DENIED");
  await assertProblem(
    await post(path, buyer, {
      eventId: "TV4-EXCEPTION-DEMO:2:DELIVERY",
      reason: "Other milestone",
    }),
    400,
    "EVENT_NOT_VOIDABLE",
  );
  const proposed = await post(path, buyer, { eventId, reason: "Wrong party" });
  assert.equal(proposed.status, 201);
  const proposal = (await proposed.json()).data;
  const inbox = await read("/tasks", controller);
  assert.ok(
    inbox.items.some(
      (row) =>
        row.kind === "DECIDE_EXCEPTION" &&
        row.id === `decide:${proposal.id}` &&
        row.group === "MINE" &&
        row.milestoneId === milestoneId,
    ),
  );
  for (const actor of [
    buyer,
    supplier,
    otherController,
    { ...controller, id: buyer.id },
  ]) {
    assert.ok(
      (await read("/tasks", actor)).items.every(
        (row) => row.kind !== "DECIDE_EXCEPTION",
      ),
    );
  }
  await assertProblem(
    await post(path, buyer, { eventId, reason: "Duplicate" }),
    409,
    "EXCEPTION_ALREADY_OPEN",
  );

  const decisionPath = `/exceptions/${proposal.id}/decision`;
  await assertProblem(
    await post(decisionPath, buyer, { approve: true }),
    403,
    "PERMISSION_DENIED",
  );
  await assertProblem(
    await post(decisionPath, otherController, { approve: true }),
    403,
    "BUYER_ONLY",
  );
  await assertProblem(
    await post(
      decisionPath,
      { ...controller, id: buyer.id },
      { approve: true },
    ),
    409,
    "SELF_APPROVAL_FORBIDDEN",
  );
  const denied = await post(decisionPath, controller, {
    approve: false,
    note: "Needs review",
  });
  assert.equal(denied.status, 200);
  assert.equal((await denied.json()).data.status, "REJECTED");
  assert.ok(
    (await read("/tasks", controller)).items.every(
      (row) => row.kind !== "DECIDE_EXCEPTION",
    ),
  );
  assert.equal((await read(milestone, buyer)).status, "ON_HOLD");
  assert.equal((await read(path, buyer)).candidates[0].id, eventId);

  const retry = await post(path, buyer, { eventId, reason: "Reviewed" });
  const retryId = (await retry.json()).data.id;
  const results = await Promise.all([
    post(`/exceptions/${retryId}/decision`, controller, { approve: true }),
    post(`/exceptions/${retryId}/decision`, controller, { approve: true }),
  ]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  assert.ok(
    (await read("/tasks", controller)).items.every(
      (row) => row.kind !== "DECIDE_EXCEPTION",
    ),
  );
  const workspace = await read(path, controller);
  assert.equal(
    workspace.requests.find(({ id }) => id === retryId).status,
    "APPROVED",
  );
  assert.deepEqual(workspace.candidates, []);
  const finalMilestone = await read(milestone, buyer);
  assert.equal(finalMilestone.status, "WAITING_EVIDENCE");
  assert.ok(
    finalMilestone.pending.some(
      ({ kind, state }) => kind === "EVIDENCE" && state === "BLOCKING",
    ),
  );
  assert.ok(
    (await read(milestone + "/history", buyer)).some(
      ({ id }) => id === eventId,
    ),
  );
  await assertProblem(
    await post(path, buyer, { eventId, reason: "Already void" }),
    400,
    "EVENT_NOT_VOIDABLE",
  );

  const second = "/milestones/" + encodeURIComponent("TV4-EXCEPTION-DEMO:2");
  const replacement = await post(second + "/evidence", supplier, {
    eventType: "DELIVERY",
    fileName: "delivery.pdf",
    sha256: "4".repeat(64),
  });
  assert.equal(replacement.status, 201);
  assert.equal((await read(second, buyer)).status, "ON_HOLD");
  const secondWorkspace = await read(second + "/exceptions", buyer);
  const secondProposal = await post(second + "/exceptions", buyer, {
    eventId: secondWorkspace.candidates[0].id,
    reason: "Valid replacement already submitted",
  });
  assert.equal(secondProposal.status, 201);
  const secondId = (await secondProposal.json()).data.id;
  assert.equal(
    (
      await post(`/exceptions/${secondId}/decision`, controller, {
        approve: true,
      })
    ).status,
    200,
  );
  const afterReplacement = await read(second, buyer);
  assert.equal(afterReplacement.status, "PENDING_EVALUATION");
  assert.ok(
    afterReplacement.pending.some(
      ({ kind, state }) => kind === "EVIDENCE" && state === "DONE",
    ),
  );
});
