"use strict";

const { AUDIT_INSERT, auditValues, writeAuditLog } = require("./auditLog");

// The receipt's INSERT: a snapshot of the request and its items (claim) or of the return's lines
// (return), written once; a second attempt for the same claim or return inserts nothing.
const RECEIPT_INSERT = `INSERT INTO public.transaction_receipts (receipt_type,request_id,return_id,created_by,snapshot)
     SELECT $2,request.id,$3,$4,jsonb_build_object(
       'requestId',request.id,'studentName',request.student_name,'studentId',request.student_id,
       'borrowDate',request.borrow_date,'returnDate',request.return_date,'purpose',request.purpose,
       'processedBy',processor.full_name,
       'transactionMethod',$5::text,'manualReason',$6::text,
       'items',CASE WHEN $2='claim' THEN
         (SELECT COALESCE(jsonb_agg(jsonb_build_object('inventoryId',item.inventory_id,'name',inventory.item_name,
           'quantity',item.quantity,'assets',(SELECT COALESCE(jsonb_agg(jsonb_build_object('assetNumber',asset.asset_number,'serialNumber',asset.serial_number) ORDER BY asset.asset_number),'[]'::jsonb)
             FROM public.borrowing_asset_assignments assignment JOIN public.inventory_assets asset ON asset.id=assignment.asset_id
            WHERE assignment.request_id=request.id AND assignment.inventory_id=item.inventory_id)) ORDER BY item.inventory_id),'[]'::jsonb)
            FROM public.borrow_request_items item JOIN public.inventory inventory ON inventory.id=item.inventory_id WHERE item.request_id=request.id)
         ELSE (SELECT COALESCE(jsonb_agg(jsonb_build_object('inventoryId',returned.inventory_id,'name',inventory.item_name,
           'goodQuantity',returned.good_quantity,'damagedQuantity',returned.damaged_quantity,'missingQuantity',returned.missing_quantity,
           'conditionNote',returned.condition_note,'assets',(SELECT COALESCE(jsonb_agg(jsonb_build_object('assetNumber',asset.asset_number,'serialNumber',asset.serial_number,'condition',assignment.return_condition,'conditionNote',assignment.condition_note) ORDER BY asset.asset_number),'[]'::jsonb)
             FROM public.borrowing_asset_assignments assignment JOIN public.inventory_assets asset ON asset.id=assignment.asset_id WHERE assignment.return_id=$3 AND assignment.inventory_id=returned.inventory_id)) ORDER BY returned.inventory_id),'[]'::jsonb)
            FROM public.borrowing_return_items returned JOIN public.inventory inventory ON inventory.id=returned.inventory_id WHERE returned.return_id=$3) END,
       'remarks',CASE WHEN $2='return' THEN (SELECT remarks FROM public.borrowing_returns WHERE id=$3) ELSE NULL END)
       FROM public.borrow_requests request LEFT JOIN public.profiles processor ON processor.user_id=$4
      WHERE request.id=$1
     ON CONFLICT DO NOTHING RETURNING *`;
const EXISTING_RECEIPT = `SELECT * FROM public.transaction_receipts WHERE request_id=$1 AND (($2='claim' AND receipt_type='claim') OR ($2='return' AND return_id=$3))`;

// transactionMethod is "qr" (borrower's QR scanned) or "manual"; a manual claim carries its reason.
// Throws before anything is sent when the references are inconsistent.
function receiptValues(client, { requestId, receiptType, returnId = null, createdBy = null, transactionMethod = null, manualReason = null }) {
  const hasValidReturnId = /^[1-9]\d*$/.test(String(returnId ?? ""));
  if (!client || !/^[1-9]\d*$/.test(String(requestId)) || !["claim", "return"].includes(receiptType)
      || (receiptType === "return" ? !hasValidReturnId : returnId != null)) throw new TypeError("A valid receipt transaction is required.");
  return [requestId, receiptType, returnId, createdBy, transactionMethod, manualReason];
}

async function existingReceipt(client, [requestId, receiptType, returnId]) {
  const existing = await client.query(EXISTING_RECEIPT, [requestId, receiptType, returnId]);
  if (!existing.rowCount) throw new Error("Unable to create the transaction receipt.");
  return existing.rows[0];
}

async function createTransactionReceipt(client, receipt) {
  const values = receiptValues(client, receipt);
  const result = await client.query(RECEIPT_INSERT, values);
  if (result.rowCount) return result.rows[0];
  return existingReceipt(client, values);
}

// Round 14 (2026-12-23): a claim's or a return's receipt and its audit entry
// ("transaction_receipt_created") in one statement instead of two. The original (the receipt,
// then writeAuditLog) is kept in benchmarks/receiptTailBaseline.js. The audit row has the values
// writeAuditLog would send: the actor, the receipt's id as text, and the new values with the
// receipt number taken from the inserted row (jsonb orders keys itself, so the stored value is the
// same). When the receipt already exists nothing is inserted; that case reads it and writes the
// audit entry as before.
const RECEIPT_WITH_AUDIT = `WITH receipt AS (
  ${RECEIPT_INSERT}
), audited AS (
  ${AUDIT_INSERT}
  SELECT $7::uuid, $8::text, $9::text, $10::text, 'transaction_receipt_created', 'transaction_receipt', receipt.id::text,
         NULL::jsonb, jsonb_build_object('receiptNumber', receipt.receipt_number) || $11::jsonb, '{}'::jsonb
    FROM receipt
)
SELECT * FROM receipt`;

// auditNewValues: the audit entry's new values other than receiptNumber, in writeAuditLog's form.
async function createReceiptWithAudit(client, actor, receipt, auditNewValues) {
  const values = receiptValues(client, receipt);
  const entry = (row) => ({ action: "transaction_receipt_created", entityType: "transaction_receipt", entityId: row.id,
    newValues: { receiptNumber: row.receipt_number, ...auditNewValues } });
  const [actorId, actorEmail, actorName, actorRole] = auditValues(actor, entry({}));
  const result = await client.query(RECEIPT_WITH_AUDIT, [...values, actorId, actorEmail, actorName, actorRole, JSON.stringify(auditNewValues)]);
  if (result.rowCount) return result.rows[0];
  const existing = await existingReceipt(client, values);
  await writeAuditLog(client, actor, entry(existing));
  return existing;
}

module.exports = { RECEIPT_INSERT, RECEIPT_WITH_AUDIT, createReceiptWithAudit, createTransactionReceipt, receiptValues };
