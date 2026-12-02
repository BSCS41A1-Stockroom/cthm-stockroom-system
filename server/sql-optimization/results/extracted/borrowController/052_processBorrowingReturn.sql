UPDATE inventory SET borrowed_quantity = borrowed_quantity - $1,
            breakage = COALESCE(breakage, 0) + $2, missing = COALESCE(missing, 0) + $3, updated_at = now()
          WHERE id = $4 AND borrowed_quantity >= $1 RETURNING id
