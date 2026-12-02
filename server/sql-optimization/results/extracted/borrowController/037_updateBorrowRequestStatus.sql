INSERT INTO public.borrowing_transaction_signatures
          (
            request_id,
            transaction_type,
            staff_user_id,
            staff_name,
            signature_image,
            signature_mime_type,
            signature_hash
          )
         VALUES (
           $1,
           'release',
           $2,
           $3,
           $4,
           $5,
           $6
         )
