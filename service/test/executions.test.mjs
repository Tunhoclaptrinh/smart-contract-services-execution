import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  bootstrapService,
  MemoryBus,
  newEvent,
  OUTBOX,
  Repository,
  signActorToken,
  withEvaluationTerms,
} from "@sc/nest-common";
import { executionOptions } from "../dist/execution.module.js";
import { ContractImportsService } from "../dist/executions/contract-imports.service.js";
import { seedDemoContracts } from "../dist/executions/demo.js";
import { seedDemoExceptions } from "../dist/executions/demo-exceptions.js";
import { seedDataPack } from "../dist/executions/seed-datapack.js";
import { PaymentReservationsService } from "../dist/executions/payment-reservations.js";
import { MilestoneActionsService } from "../dist/executions/milestone-actions.service.js";
import {
  MilestoneEvaluationService,
  evaluationFacts,
} from "../dist/executions/milestone-evaluation.js";
import { setTimeout as delay } from "node:timers/promises";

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

async function request(path, actor, method = "GET", body, headers = {}) {
  const response = await get(path, actor, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, ...(await response.json()) };
}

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

test("returns only the requested contract's milestones in sequence with the seeded amounts and states", async () => {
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

test("imports explicit evaluation terms without changing false, zero or an empty condition", async () => {
  const admin = { id: "u-admin", organizationId: "OPS", role: "SYSTEM_ADMIN" };
  const pkg = signedPackage("APP-HTTP-POLICY");
  const [milestone] = pkg.milestones;
  Object.assign(milestone, {
    approvalRoles: [],
    requiredCondition: "",
    holdOnOpenDispute: false,
  });
  const signed = withEvaluationTerms(pkg);
  const send = (body) => request("/contract-imports", admin, "POST", body);

  for (const invalidTerms of [
    { autoReleaseAllowed: "false" },
    { autoReleaseAllowed: null },
  ]) {
    const result = await send({
      ...signed,
      contract: { ...signed.contract, ...invalidTerms },
    });
    assert.equal(result.status, 422);
    assert.equal(result.code, "PACKAGE_INVALID");
  }
  for (const invalidTerms of [
    { ruleScope: " " },
    { requiredCondition: null },
    { conditionLogic: "ANY" },
    { invoiceRequired: "false" },
    { approvalRequired: 0 },
    { approvalQuorum: -1 },
    { approvalQuorum: Number.MAX_SAFE_INTEGER + 1 },
    { holdOnOpenDispute: null },
    { unexpectedPolicy: true },
  ]) {
    const result = await send({
      ...signed,
      milestones: [{ ...signed.milestones[0], ...invalidTerms }],
    });
    assert.equal(result.status, 422);
    assert.equal(result.code, "PACKAGE_INVALID");
  }

  const imported = await send(signed);
  assert.equal(imported.status, 201, JSON.stringify(imported));
  const repo = app.get(Repository);
  const contract = (await repo.list("contracts")).find(
    ({ id }) => id === pkg.contract.id,
  );
  assert.deepEqual(contract.snapshot, signed);
  const storedMilestone = (await repo.list("milestones")).find(
    ({ id }) => id === `${pkg.contract.id}:1`,
  );
  const facts = evaluationFacts(contract, storedMilestone, []);
  assert.equal(facts.contract.autoReleaseAllowed, false);
  assert.equal(facts.milestone.requiredCondition, "");
  assert.equal(facts.milestone.approvalQuorum, 0);
  assert.equal(facts.milestone.holdOnOpenDispute, false);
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

test("refuses an approval from the member who carries out the milestone (BR-A07)", async () => {
  const admin = { id: "u-admin", organizationId: "OPS", role: "SYSTEM_ADMIN" };
  const secondOwner = { ...buyer, id: "u-owner-2" };
  const pkg = signedPackage("APP-SOD-1");
  pkg.members = [
    { userId: buyer.id, side: "BUYER", duty: "EXECUTOR", milestones: [1] },
    {
      userId: secondOwner.id,
      side: "BUYER",
      duty: "APPROVER",
      milestones: [1],
    },
    { userId: supplier.id, side: "SUPPLIER", duty: "REPRESENTATIVE" },
  ];
  pkg.milestones[0].requiredEvents = ["CONTRACT_SIGNED"];
  const imported = await get("/contract-imports", admin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(pkg),
  });
  assert.equal(imported.status, 201, await imported.text());
  const { data: execution } = await (
    await get(`/executions/${pkg.contract.id}`, buyer)
  ).json();
  const path = `/milestones/${encodeURIComponent(execution.milestones[0].id)}/approvals`;
  const approve = (actor) =>
    get(path, actor, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  const self = await approve(buyer);
  assert.equal(self.status, 409, await self.clone().text());
  assert.equal((await self.json()).code, "SELF_APPROVAL_FORBIDDEN");
  const other = await approve(secondOwner);
  assert.equal(other.status, 201, await other.clone().text());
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
  const pkg = withEvaluationTerms(signedPackage("APP-EVENT-1"));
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
  const contracts = (await repo.list("contracts")).filter(
    ({ id }) => id === pkg.contract.id,
  );
  assert.equal(contracts.length, 1);
  assert.deepEqual(contracts[0].snapshot, pkg);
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
    await send("approval-info-requests", buyer, { note: " " }),
    400,
    "INVALID_MATCHES:note",
  );
  const info = await send("approval-info-requests", buyer, {
    note: "Bổ sung tài liệu giao hàng",
  });
  assert.equal(info.status, 201);
  assert.equal((await info.json()).data.status, "WAITING_EVIDENCE");
  const history = (await (await get(`${path}/history`, supplier)).json()).data;
  assert.ok(
    history.some(
      (event) =>
        event.kind === "APPROVAL_INFO_REQUESTED" &&
        event.note === "Bổ sung tài liệu giao hàng",
    ),
  );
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
    await send("evidence/batch", supplier, {
      items: [
        proof,
        {
          ...invoice,
          invoice: {
            ...invoice.invoice,
            netVnd: "100",
            vatVnd: "0",
            amountVnd: "100",
          },
        },
      ],
    }),
    422,
    "INVOICE_AMOUNT_MISMATCH",
  );
  assert.deepEqual(
    (await (await get(`${path}/evidence`, buyer)).json()).data,
    [],
  );
  const before = (await (await get(path, buyer)).json()).data;
  assert.equal(before.status, "WAITING_EVIDENCE");
  assert.ok(
    before.pending.some(
      ({ subject, state }) =>
        subject === proof.eventType && state === "BLOCKING",
    ),
  );
  const replies = await Promise.all([
    send("evidence/batch", supplier, { items: [proof, invoice] }),
    send("evidence/batch", supplier, { items: [proof, invoice] }),
  ]);
  const accepted = replies.find(({ status }) => status === 201);
  const replay = replies.find(({ status }) => status === 409);
  assert.ok(accepted && replay);
  assert.equal((await accepted.json()).data.ids.length, 2);
  await problem(replay, 409, "DUPLICATE_EVIDENCE");
  assert.equal(
    (await (await get(path, buyer)).json()).data.status,
    "WAITING_APPROVAL",
  );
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
    "APPROVAL_INFO_REQUESTED",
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
  const queue = "/exceptions?search=TV4-EXCEPTION-DEMO";
  const firstPage = await read(queue + "&state=OPEN&limit=1", buyer);
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.totalPages, 2);
  assert.equal(firstPage.items[0].milestone.id, milestoneId);
  assert.equal(firstPage.items[0].milestone.plannedVnd, "1000000");
  assert.equal(firstPage.items[0].contract.id, "TV4-EXCEPTION-DEMO");
  assert.equal(firstPage.items[0].reasonCode, "UNAUTHORIZED_EVENT");
  assert.equal(firstPage.items[0].evaluation, null);
  assert.deepEqual(firstPage.items[0].candidates, original.candidates);
  assert.equal(
    (await read(queue + "&page=2&limit=1", controller)).items[0].milestone.id,
    "TV4-EXCEPTION-DEMO:2",
  );
  await assertProblem(
    await get("/exceptions", undefined),
    401,
    "AUTHENTICATION_REQUIRED",
  );
  await assertProblem(
    await get("/exceptions", supplier),
    403,
    "PERMISSION_DENIED",
  );
  await assertProblem(
    await get("/exceptions?state=APPROVED", buyer),
    400,
    "INVALID_OPTION:state",
  );
  await assertProblem(
    await get("/exceptions?limit=101", buyer),
    400,
    "INVALID_NUMBER:limit",
  );
  for (const actor of [
    { ...controller, organizationId: "B999" },
    { ...buyer, id: "u-unassigned-owner" },
  ]) {
    const hidden = await read(queue, actor);
    assert.deepEqual(hidden.items, []);
    assert.deepEqual(hidden.facets.state, []);
    assert.equal(hidden.scopeTotal, 0);
  }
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
  const proposedRows = await read(queue + "&state=PROPOSED", controller);
  assert.equal(proposedRows.total, 1);
  assert.equal(proposedRows.items[0].requests[0].id, proposal.id);
  assert.equal(proposedRows.items[0].canDecide, true);
  assert.deepEqual(proposedRows.items[0].candidates, []);
  assert.equal(
    proposedRows.facets.state.find(({ value }) => value === "PROPOSED").count,
    1,
  );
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
  const decidedRows = await read(queue + "&state=DECIDED", controller);
  assert.equal(decidedRows.total, 1);
  assert.deepEqual(decidedRows.items[0].requests, workspace.requests);
  assert.equal(decidedRows.items[0].state, "DECIDED");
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

const officer = { ...buyer, id: "u-officer", role: "LEGAL_REVIEWER" };
const lifecycleFinance = {
  ...buyer,
  id: "u-lifecycle-finance",
  role: "FINANCE_APPROVER",
};
const lifecycleAdmin = {
  id: "u-admin",
  organizationId: "OPS",
  role: "SYSTEM_ADMIN",
};

async function lifecycleFixture(id, events = ["ACCEPTANCE"], auto = false) {
  const pkg = signedPackage(id);
  pkg.members.push(
    { userId: officer.id, side: "BUYER", duty: "EXECUTOR" },
    { userId: lifecycleFinance.id, side: "BUYER", duty: "APPROVER" },
    { userId: supplier.id, side: "SUPPLIER", duty: "EXECUTOR" },
  );
  pkg.milestones[0].requiredEvents = events;
  if (auto) {
    pkg.contract.approvalPolicy = "AUTO_IF_ALL_CONDITIONS";
    pkg.milestones[0].approvalRoles = [];
  }
  const result = await request(
    "/contract-imports",
    lifecycleAdmin,
    "POST",
    pkg,
  );
  assert.equal(result.status, 201, JSON.stringify(result));
  return pkg;
}

function withEvaluationPolicy(contract) {
  const snapshot = structuredClone(contract.snapshot);
  snapshot.contract.autoReleaseAllowed = false;
  Object.assign(snapshot.milestones[0], {
    ruleScope: "R_GOODS_STD:DELIVERY",
    requiredCondition: "EVENT:DELIVERY AND NO_OPEN_DISPUTE",
    conditionLogic: "ALL",
    invoiceRequired: false,
    approvalRequired: false,
    approvalQuorum: 0,
    holdOnOpenDispute: true,
  });
  return { ...contract, snapshot };
}

async function storeEvaluationPolicy(id) {
  await app.get(Repository).mutate("contracts", (rows) => {
    const index = rows.findIndex((row) => row.id === id);
    rows[index] = withEvaluationPolicy(rows[index]);
  });
}

test("uses the seal date and requires explicit policy even when invoice and approval lists exist", () => {
  const snapshot = signedPackage("APP-EXPLICIT-FACTS");
  const { id, valueVnd } = snapshot.contract;
  const contract = {
    id,
    valueVnd,
    buyerId: buyer.organizationId,
    supplierId: supplier.organizationId,
    snapshot,
  };
  const milestone = { id: id + ":1", sequence: 1 };
  snapshot.document.sealedAt = "2026-08-28T17:00:00Z";
  snapshot.milestones[0].requiredEvents.push("INVOICE");
  assert.throws(
    () => evaluationFacts(contract, milestone, []),
    /SIGNED_FACTS_UNAVAILABLE/,
  );

  const explicit = withEvaluationPolicy(contract);
  const facts = evaluationFacts(explicit, milestone, []);
  assert.equal(facts.contract.signedOn, "2026-08-29");
  assert.equal(facts.milestone.invoiceRequired, false);
  assert.equal(facts.milestone.approvalRequired, false);
  assert.equal(facts.milestone.approvalQuorum, 0);
  delete explicit.snapshot.milestones[0].invoiceRequired;
  assert.throws(
    () => evaluationFacts(explicit, milestone, []),
    /SIGNED_FACTS_UNAVAILABLE/,
  );
});

test("tracks acceptance requests and applies the request time only when the buyer's evidence verifies", async () => {
  const id = "APP-ACCEPTANCE";
  await lifecycleFixture(id);
  const path = `/milestones/${id}:1`;
  const acceptance = `${path}/acceptance-requests`;
  assert.equal((await request(acceptance, supplier)).data.canRequest, true);
  assert.equal(
    (await request(acceptance, officer, "POST", {})).code,
    "CANNOT_REQUEST_ACCEPTANCE",
  );
  assert.equal(
    (await request(acceptance, supplier, "POST", { note: "Check delivery" }))
      .status,
    201,
  );
  assert.equal(
    (await request(acceptance, supplier, "POST", {})).code,
    "ACCEPTANCE_REQUEST_PENDING",
  );
  assert.equal(
    (
      await request(`${acceptance}/decline`, supplier, "POST", {
        note: "Wrong party",
      })
    ).code,
    "CANNOT_DECLINE_ACCEPTANCE",
  );
  assert.equal(
    (await request(`${acceptance}/decline`, officer, "POST", {})).code,
    "NOTE_REQUIRED",
  );
  const decline = await request(`${acceptance}/decline`, officer, "POST", {
    note: "Check again",
  });
  assert.equal(decline.data.state, "DECLINED");
  const reopened = await request(acceptance, supplier, "POST", {});
  assert.notEqual(reopened.data.id, decline.data.id);
  const doc = {
    eventType: "ACCEPTANCE",
    documentId: randomUUID(),
    sha256: "a".repeat(64),
    fileName: "minutes.pdf",
  };
  const signing = createServer((_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        success: true,
        data: {
          id: doc.documentId,
          sha256: doc.sha256,
          name: doc.fileName,
          size: 100,
          mediaType: "application/pdf",
          contractId: id,
          evidence: {
            milestoneId: id + ":1",
            eventType: "ACCEPTANCE",
            signerId: officer.id,
            signerName: officer.id,
          },
        },
      }),
    );
  });
  await new Promise((resolve) => signing.listen(0, "127.0.0.1", resolve));
  const previousSigning = process.env.SIGNING_URL;
  process.env.SIGNING_URL = `http://127.0.0.1:${signing.address().port}`;
  const bus = new MemoryBus();
  await app.get(MilestoneActionsService).subscribeVerification(bus);
  try {
    const submit = await request(`${path}/evidence`, officer, "POST", doc);
    assert.equal(submit.status, 201, JSON.stringify(submit));
    const verification = (await app.get(Repository).list(OUTBOX))
      .map(({ event }) => event)
      .find(
        (event) =>
          event.type === "verification.requested" &&
          event.subject.id === submit.data.id,
      );
    assert.deepEqual(verification.actor, {
      id: officer.id,
      role: officer.role,
      organizationId: officer.organizationId,
    });
    assert.deepEqual(verification.data, {
      evidenceId: submit.data.id,
      documentId: doc.documentId,
      kind: "DOCUMENT",
    });
    assert.equal(
      (await request(acceptance, officer)).data.requests[0].state,
      "OPEN",
    );
    assert.equal(
      (
        await request(`${acceptance}/decline`, officer, "POST", {
          note: "During verification",
        })
      ).code,
      "EVIDENCE_VERIFYING",
    );
    await bus.publish(
      newEvent({
        source: "signing",
        type: "evidence.verified",
        organizationId: buyer.organizationId,
        subject: { resource: "documents", id: doc.documentId },
        data: { evidenceId: submit.data.id, verificationId: randomUUID() },
      }),
    );
    const confirmed = (await request(acceptance, officer)).data.requests[0];
    assert.equal(confirmed.state, "CONFIRMED");
    assert.equal(confirmed.decidedBy.id, officer.id);
    assert.deepEqual(confirmed.eventIds, [submit.data.id]);
    const repo = app.get(Repository);
    const contract = (await repo.list("contracts")).find(
      (row) => row.id === id,
    );
    const milestone = (await repo.list("milestones")).find(
      (row) => row.id === id + ":1",
    );
    const facts = evaluationFacts(
      withEvaluationPolicy(contract),
      milestone,
      await repo.list("events"),
    );
    assert.equal(
      facts.events.find(({ type }) => type === "ACCEPTANCE").occurredAt,
      reopened.data.requestedAt,
    );
    const stored = (await repo.list("events")).find(
      ({ id }) => id === submit.data.id,
    );
    assert.ok(stored.createdAt >= reopened.data.requestedAt);
  } finally {
    if (previousSigning === undefined) delete process.env.SIGNING_URL;
    else process.env.SIGNING_URL = previousSigning;
    await new Promise((resolve) => signing.close(resolve));
    await bus.close();
  }
});

test("applies accepted amendments to the engine schedule and preserves the signed due date", async () => {
  const id = "APP-AMENDMENT";
  const pkg = await lifecycleFixture(id);
  const path = `/executions/${id}`;
  const input = {
    reason: "Update schedule",
    endDate: "2027-04-01",
    dueDates: [{ sequence: 1, dueDate: "2027-03-01" }],
  };
  assert.equal(
    (await request(`${path}/amendments`, supplier, "POST", input)).code,
    "CANNOT_AMEND",
  );
  assert.equal(
    (
      await request(`${path}/amendments`, buyer, "POST", {
        ...input,
        endDate: "2027-02-01",
      })
    ).code,
    "DUE_DATE_OUT_OF_RANGE",
  );
  const first = await request(`${path}/amendments`, buyer, "POST", input);
  assert.equal(first.status, 201, JSON.stringify(first));
  assert.match(first.data.digest, /^[0-9a-f]{64}$/);
  assert.equal(
    (await request(`${path}/amendments`, buyer, "POST", input)).code,
    "AMENDMENT_PENDING",
  );
  const decision = `${path}/amendments/${first.data.id}/decision`;
  assert.equal(
    (await request(decision, buyer, "POST", { choice: "ACCEPT" })).code,
    "CANNOT_DECIDE_AMENDMENT",
  );
  assert.equal(
    (await request(decision, supplier, "POST", { choice: "REJECT" })).code,
    "NOTE_REQUIRED",
  );
  assert.equal(
    (
      await request(
        `${path}/amendments/${first.data.id}/withdrawal`,
        buyer,
        "POST",
      )
    ).data.state,
    "WITHDRAWN",
  );
  const second = await request(`${path}/amendments`, officer, "POST", input);
  assert.equal(
    (
      await request(
        `${path}/amendments/${second.data.id}/decision`,
        supplier,
        "POST",
        { choice: "ACCEPT" },
      )
    ).data.state,
    "ACCEPTED",
  );
  assert.equal(
    (await request(`${path}/lifecycle`, buyer)).data.effectiveEndDate,
    input.endDate,
  );
  const repo = app.get(Repository);
  const contract = (await repo.list("contracts")).find((row) => row.id === id);
  const milestone = (await repo.list("milestones")).find(
    (row) => row.id === id + ":1",
  );
  assert.equal(contract.snapshot.milestones[0].due, pkg.milestones[0].due);
  assert.equal(
    evaluationFacts(withEvaluationPolicy(contract), milestone, []).milestone
      .due,
    "2027-03-01",
  );
});

test("reserves once, cancels exactly that reservation, settles a confirmed order and permits liquidation", async (t) => {
  const id = "APP-RESERVATION";
  const pkg = await lifecycleFixture(id);
  const milestoneId = id + ":1";
  const path = `/milestones/${milestoneId}`;
  const contractPath = `/executions/${id}`;
  const key = "fixture-payment-key-" + "x".repeat(32);
  const previous = process.env.EXECUTION_PAYMENT_KEY;
  process.env.EXECUTION_PAYMENT_KEY = key;
  t.after(() => {
    if (previous === undefined) delete process.env.EXECUTION_PAYMENT_KEY;
    else process.env.EXECUTION_PAYMENT_KEY = previous;
  });
  const auth = { "x-payment-key": key };
  const payableVnd = (BigInt(pkg.contract.valueVnd) - 200n).toString();
  const decision = {
    evaluationId: randomUUID(),
    decisionSha256: "c".repeat(64),
    payableVnd,
  };
  await app.get(Repository).mutate("milestones", (items) => {
    const milestone = items.find((m) => m.id === milestoneId);
    milestone.status = "ELIGIBLE_FOR_PAYMENT";
    milestone.pending = [
      {
        key: "PAYMENT",
        kind: "PAYMENT",
        state: "BLOCKING",
        side: "BUYER",
        subject: "PAYMENT",
      },
    ];
    milestone.version++;
    milestone.decisionVersion = milestone.version;
    milestone.decision = {
      ...decision,
      decision: "PENALTY",
      persisted: true,
      reasonCode: "LATE_PENALTY",
      evaluatedAt: new Date().toISOString(),
      amounts: {
        plannedVnd: pkg.contract.valueVnd,
        payableVnd,
        penaltyVnd: "200",
      },
    };
  });
  const reserve = (id) => `${path}/payment-reservations/${id}`;
  const firstId = randomUUID();
  assert.equal(
    (await request(reserve(firstId), lifecycleFinance, "PUT", decision)).code,
    "PAYMENT_SERVICE_REQUIRED",
  );
  assert.equal(
    (await request(`${path}/payment-eligibility`, lifecycleFinance)).data
      .eligible,
    false,
  );
  assert.equal(
    (await request(reserve(firstId), lifecycleFinance, "PUT", decision, auth))
      .code,
    "DECISION_CHANGED",
  );
  await storeEvaluationPolicy(id);
  const detail = (await request(path, lifecycleFinance)).data;
  assert.equal(detail.evaluation.evaluationId, decision.evaluationId);
  assert.equal(detail.evaluation.decisionSha256, decision.decisionSha256);
  assert.equal(
    (
      await request(
        reserve(firstId),
        lifecycleFinance,
        "PUT",
        { ...decision, decisionSha256: "e".repeat(64) },
        auth,
      )
    ).code,
    "DECISION_CHANGED",
  );
  const candidates = await Promise.all(
    [firstId, randomUUID()].map(async (id) => [
      id,
      await request(reserve(id), lifecycleFinance, "PUT", decision, auth),
    ]),
  );
  const winner = candidates.find(([, result]) => result.status === 201)?.[0];
  assert.ok(winner, JSON.stringify(candidates));
  assert.equal(
    candidates.find(([id]) => id !== winner)[1].code,
    "MILESTONE_LOCKED",
  );
  assert.equal(
    (await request(reserve(winner), lifecycleFinance, "PUT", decision, auth))
      .status,
    200,
  );
  assert.equal(
    (await request(reserve(winner), undefined, "GET", undefined, auth)).data
      .milestoneStatus,
    "PAYMENT_REQUESTED",
  );
  assert.equal(
    (await request(`${path}/disputes`, buyer, "POST", { note: "locked" })).code,
    "MILESTONE_LOCKED",
  );
  const cancel = `${reserve(winner)}/cancellation`;
  assert.equal(
    (
      await request(
        cancel,
        undefined,
        "PUT",
        { reason: "PAYMENT_ORDER_CREATE_FAILED" },
        auth,
      )
    ).data.state,
    "CANCELLED",
  );
  assert.equal(
    (
      await request(
        cancel,
        undefined,
        "PUT",
        { reason: "PAYMENT_ORDER_CREATE_FAILED" },
        auth,
      )
    ).data.milestoneStatus,
    "ELIGIBLE_FOR_PAYMENT",
  );
  const current = randomUUID();
  const orderId = randomUUID();
  assert.equal(
    (await request(reserve(current), lifecycleFinance, "PUT", decision, auth))
      .status,
    201,
  );
  const confirm = `${reserve(current)}/confirmation`;
  assert.equal(
    (await request(confirm, undefined, "PUT", { orderId }, auth)).data.state,
    "CONFIRMED",
  );
  assert.equal(
    (await request(confirm, undefined, "PUT", { orderId: randomUUID() }, auth))
      .code,
    "RESERVATION_STATE_CONFLICT",
  );
  assert.equal(
    (
      await request(
        `${reserve(current)}/cancellation`,
        undefined,
        "PUT",
        { reason: "PAYMENT_ORDER_CREATE_FAILED" },
        auth,
      )
    ).code,
    "RESERVATION_STATE_CONFLICT",
  );
  assert.equal(
    (await request(`${contractPath}/liquidations`, buyer, "POST", {})).code,
    "MILESTONES_OPEN",
  );
  const payment = app.get(PaymentReservationsService);
  const event = newEvent({
    source: "payment",
    type: "payment.settled",
    organizationId: buyer.organizationId,
    subject: { resource: "payment-orders", id: orderId },
    data: { orderId, milestoneId, amountVnd: payableVnd },
  });
  await assert.rejects(
    payment.settle({ ...event, organizationId: "B999" }),
    /PAYMENT_SETTLEMENT_MISMATCH/,
  );
  const bus = new MemoryBus();
  await payment.subscribe(bus);
  await bus.publish(event);
  await bus.publish(event);
  await bus.close();
  assert.equal((await request(path, buyer)).data.status, "COMPLETED");
  const close = await request(`${contractPath}/liquidations`, buyer, "POST", {
    note: "Paid and accepted",
  });
  assert.equal(close.status, 201, JSON.stringify(close));
  assert.equal(close.data.totals.paidVnd, payableVnd);
  assert.equal(close.data.totals.penaltyVnd, "200");
  const liquidation = `${contractPath}/liquidations/${close.data.id}`;
  assert.equal(
    (
      await request(`${liquidation}/decision`, supplier, "POST", {
        choice: "REJECT",
      })
    ).code,
    "NOTE_REQUIRED",
  );
  assert.equal(
    (await request(`${liquidation}/withdrawal`, supplier, "POST")).code,
    "CANNOT_LIQUIDATE",
  );
  assert.equal(
    (
      await request(`${liquidation}/decision`, supplier, "POST", {
        choice: "ACCEPT",
      })
    ).data.state,
    "ACCEPTED",
  );
  assert.equal(
    (await request(contractPath, buyer)).data.contract.lifecycle,
    "CLOSED",
  );
});

test(
  "F1 keeps verified submissions across a Decision outage",
  { timeout: 35_000 },
  async (t) => {
    const uploads = new Map();
    const writes = [];
    const failed = new Map();
    let offline = true;
    const json = (res, data, status = 200) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(data));
    const signing = createServer((req, res) =>
      json(res, {
        success: true,
        data: uploads.get(req.url.split("/").at(-2)),
      }),
    );
    const decision = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const { facts } = payload;
      const target = facts.contract.id.startsWith("APP-F1-");
      if (target && offline) {
        failed.set(facts.milestone.id, payload);
        return json(res, { code: "STORAGE_UNAVAILABLE" }, 503);
      }
      const complete =
        target &&
        facts.events.some(
          ({ type, documentId }) =>
            type === "DELIVERY" && uploads.has(documentId),
        );
      const { plannedVnd } = facts.milestone;
      json(res, {
        success: true,
        data: {
          contractId: facts.contract.id,
          milestoneId: facts.milestone.id,
          persisted: true,
          evaluationId: randomUUID(),
          decision: complete ? "RELEASE" : "HOLD",
          reasonCode: complete
            ? "ALL_CONDITIONS_MET"
            : "MISSING_REQUIRED_EVENT",
          milestoneStatus: complete
            ? "ELIGIBLE_FOR_PAYMENT"
            : "WAITING_EVIDENCE",
          amounts: {
            plannedVnd,
            payableVnd: complete ? plannedVnd : "0",
            penaltyVnd: "0",
          },
          evaluatedAt: new Date().toISOString(),
          reproducibility: { decisionSha256: "e".repeat(64) },
        },
      });
    });
    await Promise.all(
      [signing, decision].map(
        (server) =>
          new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)),
      ),
    );
    const config = {
      SIGNING_URL: `http://127.0.0.1:${signing.address().port}`,
      DECISION_URL: `http://127.0.0.1:${decision.address().port}`,
      EXECUTION_DECISION_KEY: "test-decision-key-" + "x".repeat(32),
    };
    const previous = Object.fromEntries(
      Object.keys(config).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, config);
    const bus = new MemoryBus();
    const worker = app.get(MilestoneEvaluationService);
    t.after(async () => {
      worker.onModuleDestroy();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await bus.close();
      for (const server of [signing, decision])
        await new Promise((resolve) => server.close(resolve));
    });
    await app.get(MilestoneActionsService).subscribeVerification(bus);
    for (let count = 1; count <= 5; count++) {
      const contractId = `APP-F1-${count}`;
      const pkg = signedPackage(contractId);
      pkg.contract.approvalPolicy = "AUTO_IF_ALL_CONDITIONS";
      pkg.milestones[0].approvalRoles = [];
      pkg.members = [
        { userId: buyer.id, side: "BUYER", duty: "EXECUTOR", milestones: [1] },
        { userId: officer.id, side: "BUYER", duty: "REPRESENTATIVE" },
        { userId: supplier.id, side: "SUPPLIER", duty: "EXECUTOR" },
      ];
      const imported = await request(
        "/contract-imports",
        lifecycleAdmin,
        "POST",
        withEvaluationTerms(pkg),
      );
      assert.equal(imported.status, 201, JSON.stringify(imported));
      const milestoneId = contractId + ":1";
      const documentId = randomUUID();
      const sha256 = createHash("sha256").update(milestoneId).digest("hex");
      uploads.set(documentId, {
        id: documentId,
        sha256,
        name: "delivery.pdf",
        size: 100,
        mediaType: "application/pdf",
        contractId,
        evidence: {
          milestoneId,
          eventType: "DELIVERY",
          signerId: supplier.id,
          signerName: supplier.id,
        },
      });
      const started = performance.now();
      const receipt = await request(
        `/milestones/${milestoneId}/evidence`,
        supplier,
        "POST",
        { eventType: "DELIVERY", documentId, sha256, fileName: "delivery.pdf" },
      );
      writes.push({ milestoneId, latency: performance.now() - started });
      assert.equal(receipt.status, 201, JSON.stringify(receipt));
      await bus.publish(
        newEvent({
          source: "signing",
          type: "evidence.verified",
          organizationId: supplier.organizationId,
          subject: { resource: "documents", id: documentId },
          data: { evidenceId: receipt.data.id, verificationId: randomUUID() },
        }),
      );
    }
    worker.start();
    const poll = async (predicate, limit) => {
      const deadline = performance.now() + limit;
      while (!(await predicate())) {
        assert.ok(performance.now() < deadline, "Timed out waiting for F1");
        await delay(100);
      }
    };
    await poll(() => failed.size === writes.length, 12_000);
    for (const { milestoneId } of writes) {
      const payload = failed.get(milestoneId);
      assert.deepEqual(Object.keys(payload).sort(), ["facts", "notification"]);
      assert.equal(payload.facts.schema, "SCW_MILESTONE_FACTS_V1");
      assert.equal(payload.facts.dryRun, false);
      assert.equal(payload.facts.milestone.sequence, 1);
      assert.deepEqual(payload.notification, {
        members: [
          { userId: buyer.id, side: "BUYER", milestones: [1] },
          { userId: officer.id, side: "BUYER", milestones: null },
          { userId: supplier.id, side: "SUPPLIER", milestones: null },
        ],
      });
      assert.equal(
        (await request(`/milestones/${milestoneId}`, buyer)).data.status,
        "PENDING_EVALUATION",
      );
      assert.equal(
        (await request(`/milestones/${milestoneId}/evidence`, buyer)).data[0]
          .verificationStatus,
        "VERIFIED",
      );
    }
    const recovered = performance.now();
    offline = false;
    await poll(
      async () =>
        (
          await Promise.all(
            writes.map(({ milestoneId }) =>
              request(`/milestones/${milestoneId}`, buyer),
            ),
          )
        ).every(({ data }) => data.status === "ELIGIBLE_FOR_PAYMENT"),
      17_000,
    );
    const p95 = Math.max(...writes.map(({ latency }) => latency));
    t.diagnostic(
      `F1: writes=${writes.length}/${writes.length}; p95=${p95.toFixed(1)} ms; recovered=${(performance.now() - recovered).toFixed(1)} ms`,
    );
  },
);
