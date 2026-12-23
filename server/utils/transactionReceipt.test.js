"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { RECEIPT_INSERT, RECEIPT_WITH_AUDIT, createReceiptWithAudit, createTransactionReceipt } = require("./transactionReceipt");
const { originalReceiptThenAudit } = require("../benchmarks/receiptTailBaseline");

test("creates a parameterized immutable claim receipt snapshot", async () => {
  const calls = [];
  const receipt = { id: 4, receipt_number: "RCT-2026-00000004", receipt_type: "claim" };
  const client = { async query(sql, params) { calls.push({ sql, params }); return { rowCount: 1, rows: [receipt] }; } };
  assert.equal(await createTransactionReceipt(client, { requestId: 9, receiptType: "claim", createdBy: "admin" }), receipt);
  assert.match(calls[0].sql, /INSERT INTO public\.transaction_receipts/);
  assert.deepEqual(calls[0].params, [9, "claim", null, "admin", null, null]);
});

test("records how the items were handed over and why QR was skipped", async () => {
  const calls = [];
  const client = { async query(sql, params) { calls.push({ sql, params }); return { rowCount: 1, rows: [{ id: 5 }] }; } };
  await createTransactionReceipt(client, { requestId: 9, receiptType: "claim", createdBy: "staff", transactionMethod: "manual", manualReason: "Student forgot the QR card" });
  assert.deepEqual(calls[0].params, [9, "claim", null, "staff", "manual", "Student forgot the QR card"]);
  assert.match(calls[0].sql, /'transactionMethod',\$5::text/);
});

test("rejects inconsistent receipt references before querying", async () => {
  const client = { async query() { assert.fail("database should not be queried"); } };
  await assert.rejects(() => createTransactionReceipt(client, { requestId: 1, receiptType: "return" }), TypeError);
  await assert.rejects(() => createTransactionReceipt(client, { requestId: 1, receiptType: "claim", returnId: 2 }), TypeError);
});

// Round 14: the receipt and its audit entry in one statement.
const actor = { id: "11111111-1111-4111-8111-111111111111", email: "staff@example.edu", full_name: "Nina Ocampo", role: "staff" };
const recorder = (responses) => {
  const calls = [];
  return { calls, client: { async query(sql, params) { calls.push({ sql, params }); return responses.shift() ?? { rowCount: 1, rows: [] }; } } };
};

test("one statement: the receipt's values, then the actor and the audit's other new values", async () => {
  const row = { id: 31, receipt_number: "RCT-2026-00000031", receipt_type: "return" };
  const { calls, client } = recorder([{ rowCount: 1, rows: [row] }]);
  const receipt = await createReceiptWithAudit(client, actor, { requestId: 9, receiptType: "return", returnId: 20, createdBy: actor.id, transactionMethod: "qr" },
    { receiptType: "return", requestId: 9, returnId: 20 });
  assert.equal(receipt, row);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sql, RECEIPT_WITH_AUDIT);
  assert.ok(RECEIPT_WITH_AUDIT.includes(RECEIPT_INSERT));
  assert.deepEqual(calls[0].params, [9, "return", 20, actor.id, "qr", null, actor.id, actor.email, actor.full_name, actor.role,
    JSON.stringify({ receiptType: "return", requestId: 9, returnId: 20 })]);
});

test("an existing receipt: read it and write the audit entry exactly as the original did", async () => {
  const existing = { id: 7, receipt_number: "RCT-2026-00000007", receipt_type: "claim" };
  const args = [{ requestId: "12", receiptType: "claim", createdBy: actor.id, transactionMethod: "manual", manualReason: "Card left at home" }, { receiptType: "claim", requestId: "12" }];
  const now = recorder([{ rowCount: 0, rows: [] }, { rowCount: 1, rows: [existing] }]);
  const before = recorder([{ rowCount: 0, rows: [] }, { rowCount: 1, rows: [existing] }]);
  assert.equal(await createReceiptWithAudit(now.client, actor, ...args), existing);
  assert.equal(await originalReceiptThenAudit(before.client, actor, ...args), existing);
  assert.equal(now.calls.length, 3);
  assert.deepEqual(now.calls.slice(1), before.calls.slice(1));
});

test("the merged form rejects inconsistent receipts and incomplete actors before querying", async () => {
  const client = { async query() { assert.fail("database should not be queried"); } };
  await assert.rejects(() => createReceiptWithAudit(client, actor, { requestId: 1, receiptType: "return" }, {}), TypeError);
  await assert.rejects(() => createReceiptWithAudit(client, actor, { requestId: 1, receiptType: "claim", returnId: 2 }, {}), TypeError);
  await assert.rejects(() => createReceiptWithAudit(null, actor, { requestId: 1, receiptType: "claim" }, {}), TypeError);
});
