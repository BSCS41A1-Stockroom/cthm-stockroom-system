UPDATE borrow_requests
          SET status = $1,
              approved_by =
                CASE
                  WHEN $1='Approved'
                  THEN $3
                  ELSE approved_by
                END,
              approved_at =
                CASE
                  WHEN $1='Approved'
                  THEN now()
                  ELSE approved_at
                END,
              released_by =
                CASE
                  WHEN $1='Borrowed'
                  THEN $3
                  ELSE released_by
                END,
              released_at =
                CASE
                  WHEN $1='Borrowed'
                  THEN now()
                  ELSE released_at
                END,
              borrower_identity_verified =
                CASE
                  WHEN $1='Borrowed'
                  THEN true
                  ELSE borrower_identity_verified
                END,
              updated_at = now()
        WHERE id = $2
      RETURNING *
