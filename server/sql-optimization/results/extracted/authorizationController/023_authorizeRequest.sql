UPDATE public.borrow_request_authorizations SET status='authorized',professor_user_id=$2,professor_name=$3,
      signature_image=$4,signature_mime_type=$5,signature_hash=$6,authorized_at=$9::timestamptz,request_snapshot=$7::jsonb,document_hash=$8,updated_at=now() WHERE request_id=$1
