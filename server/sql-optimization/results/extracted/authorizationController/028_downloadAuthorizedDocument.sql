SELECT filename,mime_type,content,sha256 FROM public.borrowing_document_archives
      WHERE request_id=$1 ORDER BY version DESC LIMIT 1
