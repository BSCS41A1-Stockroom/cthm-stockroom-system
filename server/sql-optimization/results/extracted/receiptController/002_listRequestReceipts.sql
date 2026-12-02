SELECT id,receipt_number,verification_code,receipt_type,request_id,return_id,snapshot,created_at FROM public.transaction_receipts WHERE request_id=$1 ORDER BY created_at,id
