SELECT receipt_number,receipt_type,request_id,created_at FROM public.transaction_receipts WHERE verification_code=$1
