SELECT id,request_id,version,document_state,filename,sha256,created_at FROM public.borrowing_document_archives WHERE sha256=$1
