UPDATE public.serialized_asset_incidents SET status=$2, resolved_by=$3, resolved_at=now(), resolution_note=$4
        WHERE id=$1 RETURNING *
