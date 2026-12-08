UPDATE public.borrowing_asset_assignments  SET returned_by=$2, returned_at=now(), return_condition=$3, condition_note=$4, return_id=$5 WHERE id=$1
