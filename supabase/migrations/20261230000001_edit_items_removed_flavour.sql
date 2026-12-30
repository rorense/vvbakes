-- ---------------------------------------------------------------------------
-- Editing an order that has a flavour since removed from the menu.
--
-- Deleting a flavour leaves the order line behind with its name and no
-- `product_variant_id`. `edit_order_items` only checked that the product still
-- existed, so it handed price_for_qty a null variant and the line was priced at
-- the product's own price, which is not what that flavour cost.
--
-- Two places did it, and both now go by a line that names a flavour and points
-- at none:
--
-- A new quantity on that line is refused with VARIANT_NOT_FOUND, the way one on
-- a deleted product already is. Taking the line off still works.
--
-- A line nobody touched, on a product priced "the first few, then cheaper", was
-- repriced along with its neighbours. It now keeps its price, and still counts
-- towards the allowance.
--
-- Otherwise the function is 20261002000001's, unchanged. Replacing it keeps its
-- grants.
-- ---------------------------------------------------------------------------

create or replace function edit_order_items(p_order_id uuid, p_items jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $fn$
declare
	v_order orders%rowtype;
	v_item record;
	v_line order_items%rowtype;
	v_product products%rowtype;
	v_variant product_variants%rowtype;
	v_qty int;
	v_new_id uuid;
	-- Lines to price again, and the products they belong to. The second is what
	-- reaches the untouched lines of an "after the minimum" product.
	v_touched uuid[] := '{}';
	v_products uuid[] := '{}';
	v_changes jsonb := '[]'::jsonb;
	v_subtotal int;
	v_total int;
begin
	if not is_admin() then
		raise exception 'NOT_ADMIN';
	end if;

	-- Locked, so two saves from two tabs cannot both read the old lines and
	-- each write a total that misses the other's change.
	select * into v_order from orders o where o.id = p_order_id for update;
	if not found then
		raise exception 'ORDER_NOT_FOUND';
	end if;

	if p_items is null or jsonb_typeof(p_items) <> 'array' then
		raise exception 'ITEMS_INVALID';
	end if;

	for v_item in select value from jsonb_array_elements(p_items) loop
		-- Read as text and checked before the cast, and capped at four digits so
		-- a typo cannot overflow the cast and surface as a Postgres error.
		if jsonb_typeof(v_item.value) <> 'object'
			or coalesce(v_item.value ->> 'qty', '') !~ '^[0-9]{1,4}$'
		then
			raise exception 'QTY_INVALID';
		end if;

		v_qty := (v_item.value ->> 'qty')::int;

		if v_item.value ? 'id' then
			select * into v_line
			from order_items oi
			where oi.id = (v_item.value ->> 'id')::uuid and oi.order_id = p_order_id;

			if not found then
				raise exception 'LINE_NOT_FOUND';
			end if;

			continue when v_qty = v_line.qty;

			v_changes := v_changes || jsonb_build_object(
				'name', v_line.product_name || coalesce(' (' || v_line.variant_name || ')', ''),
				'from', v_line.qty,
				'to', v_qty
			);

			if v_line.product_id is not null then
				v_products := v_products || v_line.product_id;
			end if;

			if v_qty = 0 then
				-- Its extras go with it, by the foreign key's cascade.
				delete from order_items oi where oi.id = v_line.id;
				continue;
			end if;

			select * into v_product from products p where p.id = v_line.product_id;
			if not found then
				-- Deleted from the menu since. Removing the line still works; a new
				-- quantity has nothing to be priced against.
				raise exception 'PRODUCT_NOT_FOUND';
			end if;

			if v_line.product_variant_id is null and v_line.variant_name is not null then
				-- The same for its flavour. The product's own price is not what this
				-- line was sold at, so there is nothing to price it against either.
				raise exception 'VARIANT_NOT_FOUND';
			end if;

			if v_qty % v_product.qty_step <> 0 then
				raise exception 'QTY_INVALID';
			end if;

			update order_items oi set qty = v_qty where oi.id = v_line.id;

			-- The extras ride on each unit, so they follow the quantity, at the
			-- price they were snapshotted at.
			update order_item_extras e
			set qty = v_qty, line_total_cents = e.unit_price_cents * e.unit_qty * v_qty
			where e.order_item_id = v_line.id;

			v_touched := v_touched || v_line.id;
		else
			if v_qty < 1 then
				raise exception 'QTY_INVALID';
			end if;

			select * into v_product
			from products p
			where p.id = nullif(v_item.value ->> 'product_id', '')::uuid;

			if not found then
				raise exception 'PRODUCT_NOT_FOUND';
			end if;

			if v_product.price_on_request then
				raise exception 'PRICE_ON_REQUEST';
			end if;

			if v_qty % v_product.qty_step <> 0 then
				raise exception 'QTY_INVALID';
			end if;

			-- Cleared each time round, as in place_order, so a flavour from an
			-- earlier line cannot be written onto a product that has none.
			v_variant := null;

			if exists (select 1 from product_variants pv where pv.product_id = v_product.id) then
				select * into v_variant
				from product_variants pv
				where pv.id = nullif(v_item.value ->> 'variant_id', '')::uuid
					and pv.product_id = v_product.id;

				if not found then
					raise exception 'VARIANT_REQUIRED';
				end if;
			elsif nullif(v_item.value ->> 'variant_id', '') is not null then
				raise exception 'VARIANT_NOT_FOUND';
			end if;

			-- Priced below with everything else that moved.
			insert into order_items (
				order_id, product_id, product_variant_id, product_name, variant_name,
				unit_label, qty, line_total_cents
			)
			values (
				p_order_id, v_product.id, v_variant.id, v_product.name, v_variant.name,
				v_product.unit_label, v_qty, 0
			)
			returning order_items.id into v_new_id;

			v_touched := v_touched || v_new_id;
			v_products := v_products || v_product.id;

			v_changes := v_changes || jsonb_build_object(
				'name', v_product.name || coalesce(' (' || v_variant.name || ')', ''),
				'from', 0,
				'to', v_qty
			);
		end if;
	end loop;

	-- Saved untouched: nothing written, nothing in the trail.
	if jsonb_array_length(v_changes) = 0 then
		return;
	end if;

	-- An order has to be something, the same rule place_order holds a customer
	-- to. Taking everything off is what cancelling is for.
	if not exists (select 1 from order_items oi where oi.order_id = p_order_id)
		and coalesce(v_order.custom_request, '') !~ '[^[:space:]]'
		and coalesce(array_length(v_order.inspiration_image_paths, 1), 0) = 0
		and v_order.inspiration_url is null
	then
		raise exception 'EMPTY_ORDER';
	end if;

	-- `taken` is worked out over every line of the product, in place_order's own
	-- order, so a reprice here lands each line where the order form would have.
	for v_item in
		select
			oi.id,
			oi.product_id,
			oi.product_variant_id,
			oi.variant_name,
			oi.qty,
			pr.extra_unit_price_cents,
			coalesce(sum(oi.qty) over (
				partition by oi.product_id
				order by
					coalesce(pv.unit_price_cents, pr.unit_price_cents),
					oi.qty desc,
					oi.product_variant_id nulls first
				rows between unbounded preceding and 1 preceding
			), 0)::int as taken
		from order_items oi
		join products pr on pr.id = oi.product_id
		left join product_variants pv on pv.id = oi.product_variant_id
		where oi.order_id = p_order_id and not oi.price_on_request
	loop
		continue when not (
			v_item.id = any(v_touched)
			or (v_item.extra_unit_price_cents is not null and v_item.product_id = any(v_products))
		);

		-- A line whose flavour has gone still uses up the allowance, but keeps the
		-- price it was ordered at.
		continue when v_item.product_variant_id is null and v_item.variant_name is not null;

		update order_items oi
		set (line_total_cents, pricing_note) = (
			select f.total_cents, f.note
			from price_for_qty(v_item.product_id, v_item.qty, v_item.product_variant_id, v_item.taken) f
		)
		where oi.id = v_item.id;
	end loop;

	-- From the lines rather than by adjusting the old figure, so the total is
	-- whatever the lines now say even if it had drifted before.
	select coalesce(sum(
		oi.line_total_cents
		+ coalesce((
			select sum(e.line_total_cents) from order_item_extras e where e.order_item_id = oi.id
		), 0)
	), 0)::int
	into v_subtotal
	from order_items oi
	where oi.order_id = p_order_id;

	v_total := v_subtotal + v_order.delivery_fee_cents + v_order.quote_cents;

	update orders o
	set subtotal_cents = v_subtotal, total_cents = v_total
	where o.id = p_order_id;

	insert into order_events (order_id, type, data)
	values (
		p_order_id,
		'details_edited',
		jsonb_build_object(
			'items', v_changes,
			'total_cents', jsonb_build_object('from', v_order.total_cents, 'to', v_total)
		)
	);
end;
$fn$;
