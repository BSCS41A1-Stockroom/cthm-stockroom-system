UPDATE public.borrow_request_custodian_authorizations SET approved_by=$2,approved_name=$3,
      approved_signature_image=$4,approved_signature_mime_type=$5,approved_signature_hash=$6,approved_at=$9::timestamptz,
      authorization_snapshot=$7::jsonb,document_hash=$8,updated_at=now() WHERE request_id=$1 AND approved_at IS NULL
