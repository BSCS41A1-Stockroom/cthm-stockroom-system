INSERT INTO borrowing_return_items
          (return_id, request_id, inventory_id, good_quantity, damaged_quantity, missing_quantity, condition_note)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
