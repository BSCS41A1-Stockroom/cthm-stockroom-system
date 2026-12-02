SELECT *
          FROM inventory_unavailability
          WHERE id = $1
            AND inventory_id = $2
          FOR UPDATE
