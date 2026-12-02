INSERT INTO public.borrow_request_student_signatures
        (request_id,student_user_id,student_name,signature_image,signature_mime_type,signature_hash,consented_at)
        VALUES ($1,$2,$3,$4,$5,$6,now())
