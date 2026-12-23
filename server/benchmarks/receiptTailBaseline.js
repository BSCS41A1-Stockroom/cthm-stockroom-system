"use strict";

// Round 14 (2026-12-23): the originals at commit c977f13, kept for the benchmark, the equivalence
// test and the demo. Statement text and values are byte for byte those of the handlers.
//
// - originalReceiptThenAudit: utils/transactionReceipt.js createTransactionReceipt, then
//   writeAuditLog("transaction_receipt_created"). updateBorrowRequestStatus (a release) and
//   processBorrowingReturn both did this; the release wrote the audit entry after the form archive.
// - originalReleaseCalendar: updateBorrowRequestStatus, nextStatus === "Borrowed": two upserts.
// - originalReturnCalendar: processBorrowingReturn: the event INSERT, then, when the return
//   completes the request, the DELETE of the return deadline.
const { writeAuditLog } = require("../utils/auditLog");

// transactionMethod is "qr" (borrower's QR scanned) or "manual"; a manual claim carries its reason.
async function originalCreateTransactionReceipt(client, { requestId, receiptType, returnId = null, createdBy = null, transactionMethod = null, manualReason = null }) {
  const hasValidReturnId = /^[1-9]\d*$/.test(String(returnId ?? ""));
  if (!client || !/^[1-9]\d*$/.test(String(requestId)) || !["claim", "return"].includes(receiptType)
      || (receiptType === "return" ? !hasValidReturnId : returnId != null)) throw new TypeError("A valid receipt transaction is required.");
  const result = await client.query(
    `INSERT INTO public.transaction_receipts (receipt_type,request_id,return_id,created_by,snapshot)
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
     ON CONFLICT DO NOTHING RETURNING *`,
    [requestId, receiptType, returnId, createdBy, transactionMethod, manualReason]
  );
  if (result.rowCount) return result.rows[0];
  const existing = await client.query(`SELECT * FROM public.transaction_receipts WHERE request_id=$1 AND (($2='claim' AND receipt_type='claim') OR ($2='return' AND return_id=$3))`, [requestId, receiptType, returnId]);
  if (!existing.rowCount) throw new Error("Unable to create the transaction receipt.");
  return existing.rows[0];
}

async function originalReceiptThenAudit(client, actor, receiptArgs, auditNewValues) {
  const receipt = await originalCreateTransactionReceipt(client, receiptArgs);
  await writeAuditLog(client, actor, {
    action: "transaction_receipt_created",
    entityType: "transaction_receipt",
    entityId: receipt.id,
    newValues: { receiptNumber: receipt.receipt_number, ...auditNewValues },
  });
  return receipt;
}

// request: the locked borrow_requests row; itemsResult: the request's items, as in the handler.
async function originalReleaseCalendar(client, { requestId, request, itemsResult }) {
  // Statement text at its original indentation in the handler.
      await client.query(
        `INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES (
           $1,
           (now() AT TIME ZONE 'Asia/Manila')::date,
           'borrowing',
           $2,
           $3
         )
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           title = excluded.title,
           event_date = excluded.event_date,
           description = excluded.description,
           updated_at = now()`,
        [
          `Borrowed: BR-${String(
            requestId
          ).padStart(3, "0")}`,

          `${request.student_name} borrowed ${
            itemsResult.rows
              .map(
                (item) =>
                  `item #${item.inventory_id} × ${item.quantity}`
              )
              .join("; ")
          }. Return due ${
            request.return_date
              .toISOString?.()
              .slice(0, 10) ||
            request.return_date
          }.`,
          requestId,
        ]
      );

      await client.query(
        `INSERT INTO calendar_events
          (
            title,
            event_date,
            event_type,
            description,
            borrow_request_id
          )
         VALUES (
           $1,
           $2::date,
           'return_due',
           $3,
           $4
         )
         ON CONFLICT (
           borrow_request_id,
           event_type
         )
         WHERE
           borrow_request_id IS NOT NULL
           AND event_type IN (
             'borrowing',
             'return_due'
           )
         DO UPDATE SET
           event_date = excluded.event_date,
           updated_at = now()`,
        [
          `Return due: BR-${String(
            requestId
          ).padStart(3, "0")}`,
          request.return_date,
          "Return all outstanding items by this date.",
          requestId,
        ]
      );
}

// The values the handler computed before these statements.
async function originalReturnCalendar(client, { requestId, complete, returnedUnits, returnedItems, returnResult }) {
    await client.query(
      `INSERT INTO calendar_events
        (title, event_date, event_type, description, borrow_request_id, borrowing_return_id)
       VALUES ($1, (now() AT TIME ZONE 'Asia/Manila')::date, $2, $3, $4, $5)`,
      [
        `${complete ? "Returned" : "Partial return"}: BR-${String(requestId).padStart(3, "0")}`,
        complete ? "return_completed" : "return_partial",
        `${returnedUnits} unit(s) accounted for (${returnedItems}). ${complete ? "All items returned." : "Outstanding items remain."}`,
        requestId,
        returnResult.rows[0].id,
      ]
    );
    if (complete) {
      await client.query(`DELETE FROM calendar_events WHERE borrow_request_id = $1 AND event_type = 'return_due'`, [requestId]);
    }
}

module.exports = { originalCreateTransactionReceipt, originalReceiptThenAudit, originalReleaseCalendar, originalReturnCalendar };
