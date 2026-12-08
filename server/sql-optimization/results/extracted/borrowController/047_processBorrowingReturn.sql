SELECT asset.*, assignment.id AS assignment_id
           FROM public.inventory_assets asset JOIN public.borrowing_asset_assignments assignment ON assignment.asset_id=asset.id
          WHERE asset.qr_public_id=ANY($1::uuid[]) AND assignment.request_id=$2 AND assignment.returned_at IS NULL
          ORDER BY asset.id FOR UPDATE OF asset, assignment
