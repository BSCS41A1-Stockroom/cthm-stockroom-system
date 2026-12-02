SELECT returned.*, request.status AS request_status
           FROM borrowing_returns returned
           JOIN borrow_requests request ON request.id=returned.request_id
          WHERE returned.idempotency_key=$1
