SELECT incident.*, asset.asset_number, asset.status AS asset_status, request.user_id
         FROM public.serialized_asset_incidents incident
         JOIN public.inventory_assets asset ON asset.id=incident.asset_id
         JOIN public.borrow_requests request ON request.id=incident.request_id
        WHERE incident.id=$1 AND incident.asset_id=$2 AND asset.inventory_id=$3 FOR UPDATE OF incident, asset
