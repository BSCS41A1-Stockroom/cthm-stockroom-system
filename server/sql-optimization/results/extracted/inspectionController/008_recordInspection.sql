INSERT INTO public.asset_inspections (asset_id,inventory_id,result,notes,inspected_by,next_inspection_date) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *
