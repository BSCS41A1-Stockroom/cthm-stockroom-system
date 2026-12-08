UPDATE public.inventory_assets
                    SET status='borrowed',
                        current_borrow_request_id=$1,
                        current_borrower_user_id=$2,
                        updated_at=now()
                  WHERE id=$3
                    AND status='available'
                    AND (
                      next_inspection_date IS NULL
                      OR next_inspection_date > $4::date
                    )
               RETURNING id
