UPDATE public.inventory
            SET
              item_name = $1,
              purchase_date = $2::date,
              quantity = $3,
              additional_qty = $4,
              replaces = $5,
              missing = $6,
              breakage = $7,
              defective = $8,
              total_loss = $9,
              low_stock_threshold = $10,
              remarks = $11,
              tracking_type = $12,
              image_url = $13,
              room_id = $14,
              updated_at = now()
            WHERE id = $15
            RETURNING *
