SELECT archive.id,archive.request_id,archive.version,archive.document_state,archive.filename,archive.sha256,archive.created_at,
      profile.full_name AS created_by_name FROM public.borrowing_document_archives archive LEFT JOIN public.profiles profile ON profile.user_id=archive.created_by
      WHERE archive.request_id=$1 ORDER BY archive.version DESC
