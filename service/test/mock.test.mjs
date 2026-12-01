import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { Repository } from "@sc/nest-common";
import { startMockApp } from "../dist/mock/mock-app.js";

const testRoot = resolve(tmpdir());
let directory;
let app;
let base;

before(async () => {
  directory = await mkdtemp(join(testRoot, "tv4-mock-test-"));
  Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: "unconfigured",
    BUS_URL: "unconfigured",
  });
  app = await startMockApp(directory, 0);
  base = `${await app.getUrl()}/api/v1`;
});

after(async () => {
  await app?.close();
  if (directory && dirname(directory) === testRoot)
    await rm(directory, { recursive: true, force: true });
});

function get(path, token) {
  return fetch(`${base}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function post(path, body, token, extra = {}) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
      ...extra,
    },
    body: JSON.stringify(body),
  });
}

async function data(response, code = 200) {
  assert.equal(response.status, code, await response.clone().text());
  return (await response.json()).data;
}

async function problem(response, status, code) {
  assert.equal(response.status, status, await response.clone().text());
  assert.equal((await response.json()).code, code);
}

async function as(name) {
  return (
    await data(await post("/auth/demo-login", { email: `${name}@tv4.test` }))
  ).token;
}

test("uses file fixtures and restores or clears mock browser sessions", async () => {
  assert.equal(app.get(Repository).driver, "file");
  assert.equal(
    (await data(await get("/auth/demo-accounts"))).accounts.length,
    7,
  );
  await problem(
    await post("/auth/login", { email: "owner@tv4.test", password: "wrong" }),
    401,
    "INVALID_CREDENTIALS",
  );
  const response = await post("/auth/login", {
    email: "owner@tv4.test",
    password: "demo-tv4",
  });
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const session = await data(response);
  assert.equal(
    (await data(await get("/auth/me", session.token))).id,
    "u-owner",
  );
  const refresh = await post("/auth/refresh", {}, undefined, { cookie });
  const nextCookie = refresh.headers.get("set-cookie").split(";")[0];
  assert.ok((await data(refresh)).token);
  await data(await post("/auth/logout", {}, undefined, { cookie: nextCookie }));
  await problem(
    await post("/auth/refresh", {}, undefined, { cookie: nextCookie }),
    401,
    "INVALID_SESSION",
  );
});

test("lists the two signed contracts, their milestones and the caller's tasks", async () => {
  const buyer = await as("owner");
  const seller = await as("supplier");
  const outsider = await as("outside");
  assert.equal((await data(await get("/executions", buyer))).total, 2);
  assert.equal(
    (await data(await get("/executions/CT0103", buyer))).milestones.length,
    4,
  );
  assert.equal(
    (await data(await get("/milestones/MS0416", seller))).plannedVnd,
    "480000000",
  );
  assert.ok(
    (await data(await get("/tasks", seller))).items.some(
      ({ id }) => id === "SUBMIT_EVIDENCE:MS0416",
    ),
  );
  await problem(
    await get("/executions/CT0103", outsider),
    403,
    "CONTRACT_ACCESS_DENIED",
  );
});

test("simulates evidence, invoice validation, financial approval and rejection", async () => {
  const seller = await as("supplier");
  const finance = await as("finance");
  const legal = await as("legal");
  const evidence = {
    eventType: "SERVICE_COMPLETED",
    fileName: "demo.pdf",
    sha256: "a".repeat(64),
  };
  await problem(
    await post("/milestones/MS0416/evidence", evidence, legal),
    403,
    "NOT_AUTHORIZED_PARTY",
  );
  assert.equal(
    (
      await data(
        await post("/milestones/MS0416/evidence", evidence, seller),
        201,
      )
    ).status,
    "WAITING_EVIDENCE",
  );
  await problem(
    await post("/milestones/MS0416/evidence", evidence, seller),
    409,
    "DUPLICATE_EVIDENCE",
  );
  const invoice = {
    ...evidence,
    eventType: "INVOICE",
    sha256: "b".repeat(64),
    invoice: {
      symbol: "DEMO",
      number: "01",
      issueDate: "2026-10-01",
      sellerTaxCode: "0109876543",
      buyerTaxCode: "0101234567",
      netVnd: "480000000",
      vatRatePct: "0",
      vatVnd: "0",
      amountVnd: "480000000",
    },
  };
  await problem(
    await post(
      "/milestones/MS0416/evidence",
      {
        ...invoice,
        invoice: { ...invoice.invoice, netVnd: "100", amountVnd: "100" },
      },
      seller,
    ),
    422,
    "INVOICE_AMOUNT_MISMATCH",
  );
  assert.equal(
    (
      await data(
        await post("/milestones/MS0416/evidence", invoice, seller),
        201,
      )
    ).status,
    "WAITING_APPROVAL",
  );
  assert.equal(
    (await data(await post("/milestones/MS0412/approvals", {}, finance), 201))
      .status,
    "ELIGIBLE_FOR_PAYMENT",
  );
  await problem(
    await post("/milestones/MS0412/approvals", {}, finance),
    409,
    "ALREADY_APPROVED_BY_ROLE",
  );
  assert.equal(
    (
      await data(
        await post("/milestones/MS0417/rejections", { note: "Demo" }, finance),
        201,
      )
    ).status,
    "REJECTED",
  );
});

test("simulates opening and resolving a dispute and a two-person exception", async () => {
  const seller = await as("supplier");
  const owner = await as("owner");
  const controller = await as("novaan-controller");
  const opened = await data(
    await post("/milestones/MS0414/disputes", { note: "Demo" }, seller),
    201,
  );
  assert.equal(opened.status, "ON_HOLD");
  await problem(
    await post("/milestones/MS0414/disputes", { note: "Demo" }, seller),
    409,
    "DISPUTE_ALREADY_OPEN",
  );
  await problem(
    await post(
      `/disputes/${opened.id}/resolution`,
      { option: "RESOLVE", note: "Demo" },
      seller,
    ),
    403,
    "PERMISSION_DENIED",
  );
  assert.equal(
    (
      await data(
        await post(
          `/disputes/${opened.id}/resolution`,
          { option: "RESOLVE", note: "Demo" },
          owner,
        ),
      )
    ).status,
    "WAITING_EVIDENCE",
  );
  await problem(
    await post(
      "/milestones/MS0413/exceptions",
      { eventId: "WRONG", reason: "Demo" },
      owner,
    ),
    400,
    "EVENT_NOT_VOIDABLE",
  );
  const proposed = await data(
    await post(
      "/milestones/MS0413/exceptions",
      { eventId: "MOCK-INVALID-EVIDENCE", reason: "Demo" },
      owner,
    ),
    201,
  );
  await problem(
    await post(`/exceptions/${proposed.id}/decision`, { approve: true }, owner),
    403,
    "PERMISSION_DENIED",
  );
  await data(
    await post(
      `/exceptions/${proposed.id}/decision`,
      { approve: true },
      controller,
    ),
  );
  await problem(
    await post(
      `/exceptions/${proposed.id}/decision`,
      { approve: true },
      controller,
    ),
    409,
    "EXCEPTION_ALREADY_DECIDED",
  );
});

test("imports a mock signed package and lets its member submit an expected document", async () => {
  const owner = await as("owner");
  const admin = await as("sysadmin");
  const payload = {
    schema: "SCW_CONTRACT_PACKAGE_V1",
    contract: {
      id: "DEMO-1",
      code: "DEMO-1",
      title: "Demo import",
      type: "GOODS",
      valueVnd: "100",
      start: "2026-09-01",
      end: "2027-02-01",
      approvalPolicy: "SINGLE_BUYER_APPROVAL",
    },
    parties: {
      buyer: { id: "B010", name: "Nova An" },
      supplier: { id: "S015", name: "Phú Minh" },
    },
    members: [
      { userId: "u-owner", side: "BUYER", duty: "APPROVER" },
      { userId: "u-supplier", side: "SUPPLIER", duty: "REPRESENTATIVE" },
    ],
    milestones: [
      {
        sequence: 1,
        type: "DELIVERY",
        due: "2026-10-01",
        percent: "100",
        plannedVnd: "100",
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
  assert.equal(
    (await data(await post("/contract-imports", payload, admin), 201)).id,
    "DEMO-1",
  );
  const detail = await data(await get("/executions/DEMO-1", owner));
  const seller = await as("supplier");
  assert.equal(
    (
      await data(
        await post(
          `/milestones/${detail.milestones[0].id}/evidence`,
          {
            eventType: "DELIVERY",
            fileName: "delivery.pdf",
            sha256: "c".repeat(64),
          },
          seller,
        ),
        201,
      )
    ).status,
    "WAITING_APPROVAL",
  );
});
