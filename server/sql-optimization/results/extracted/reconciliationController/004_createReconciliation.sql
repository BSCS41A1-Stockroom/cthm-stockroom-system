INSERT INTO public.inventory_reconciliation_items (reconciliation_id, inventory_id, tracking_type, expected_on_hand)
       SELECT $1, inventory.id, inventory.tracking_type,
         CASE WHEN inventory.tracking_type='bulk' THEN GREATEST(inventory.quantity+inventory.additional_qty-inventory.replaces-inventory.missing-inventory.breakage-inventory.defective-inventory.total_loss-inventory.borrowed_quantity,0)
         ELSE (SELECT count(*)::integer FROM public.inventory_assets asset WHERE asset.inventory_id=inventory.id AND asset.status IN ('available','maintenance')) END
       FROM public.inventory inventory
