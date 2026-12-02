UPDATE public.borrowing_asset_assignments SET returned_by=$2, returned_at=now(), return_condition='missing', condition_note=$3, return_id=$4 WHERE id=$1
