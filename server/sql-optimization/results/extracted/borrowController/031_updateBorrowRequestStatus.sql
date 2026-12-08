SELECT *
           FROM inventory
          WHERE id = $1
          FOR UPDATE
