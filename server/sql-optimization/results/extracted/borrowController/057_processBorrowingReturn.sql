UPDATE public.inventory_assets SET status='missing', condition='missing', maintenance_note=$2,
           current_borrow_request_id=NULL, current_borrower_user_id=NULL, updated_at=now() WHERE id=$1
