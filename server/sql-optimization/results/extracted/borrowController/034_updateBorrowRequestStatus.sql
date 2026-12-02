UPDATE inventory
              SET reserved_quantity =
                    reserved_quantity + $1,
                  borrowed_quantity =
                    borrowed_quantity + $2,
                  updated_at = now()
            WHERE id = $3
              AND reserved_quantity + $1 >= 0
              AND borrowed_quantity + $2 >= 0
          RETURNING id
