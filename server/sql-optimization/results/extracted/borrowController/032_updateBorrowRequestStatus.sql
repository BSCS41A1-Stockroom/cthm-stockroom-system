INSERT INTO public.borrowing_asset_assignments
                (
                  request_id,
                  inventory_id,
                  asset_id,
                  released_by
                )
               VALUES ($1,$2,$3,$4)
