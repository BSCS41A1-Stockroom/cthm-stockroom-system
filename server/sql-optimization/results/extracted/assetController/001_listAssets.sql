SELECT asset.*, inventory.item_name, incident.id AS incident_id, incident.status AS incident_status,
              incident.reason AS incident_reason, incident.reported_at AS incident_reported_at
         FROM public.inventory_assets asset
       JOIN public.inventory inventory ON inventory.id=asset.inventory_id
       LEFT JOIN public.serialized_asset_incidents incident ON incident.asset_id=asset.id AND incident.status='open'
       WHERE asset.inventory_id=$1 ORDER BY asset.asset_number
