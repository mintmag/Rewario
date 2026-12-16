
-- ============================================================
-- REWARIO
-- STAGE 9.8.15
-- PROCUREMENT, INVENTORY AND DELIVERY FULFILMENT
-- Migration: 015_procurement_and_delivery.sql
--
-- Covers:
-- 1. Supplier procurement orders and lines
-- 2. Supplier dispatch and receiving
-- 3. Warehouse and inventory control
-- 4. Stock reservations and inventory movements
-- 5. Regional delivery zones and delivery options
-- 6. Physical surprise fulfilment
-- 7. Packages, parcels and tracking
-- 8. Delivery attempts and proof of delivery
--
-- Physical Rewario Surprises only.
-- Digital Rewario Gifts are not handled here.
-- ============================================================

-- ============================================================
-- SECTION 1: PROCUREMENT ORDERS
-- ============================================================

create table public.surprise_procurement_orders (
    id uuid primary key default gen_random_uuid(),

    procurement_reference text not null unique,

    supplier_id uuid not null
        references public.suppliers(id) on delete restrict,

    surprise_order_id uuid
        references public.surprise_orders(id) on delete restrict,

    country_code char(2) not null default 'NG',

    currency_code char(3) not null default 'NGN',

    procurement_status text not null default 'draft'
        check (
            procurement_status in (
                'draft',
                'submitted',
                'acknowledged',
                'confirmed',
                'partially_shipped',
                'shipped',
                'partially_received',
                'received',
                'cancelled',
                'failed',
                'disputed'
            )
        ),

    supplier_reference text,

    ordered_at timestamptz,
    acknowledged_at timestamptz,
    confirmed_at timestamptz,
    expected_delivery_at timestamptz,
    shipped_at timestamptz,
    received_at timestamptz,
    cancelled_at timestamptz,

    subtotal_minor bigint not null default 0
        check (subtotal_minor >= 0),

    shipping_cost_minor bigint not null default 0
        check (shipping_cost_minor >= 0),

    tax_minor bigint not null default 0
        check (tax_minor >= 0),

    other_cost_minor bigint not null default 0
        check (other_cost_minor >= 0),

    total_cost_minor bigint not null default 0
        check (total_cost_minor >= 0),

    supplier_contact_snapshot jsonb not null default '{}'::jsonb,

    delivery_address_snapshot jsonb not null default '{}'::jsonb,

    notes text,

    internal_metadata jsonb not null default '{}'::jsonb,

    created_by uuid references auth.users(id) on delete set null,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_procurement_total_check
        check (
            total_cost_minor =
            subtotal_minor +
            shipping_cost_minor +
            tax_minor +
            other_cost_minor
        )
);

create index surprise_procurement_supplier_idx
    on public.surprise_procurement_orders(supplier_id, created_at desc);

create index surprise_procurement_surprise_order_idx
    on public.surprise_procurement_orders(surprise_order_id);

create index surprise_procurement_status_idx
    on public.surprise_procurement_orders(procurement_status);

create index surprise_procurement_expected_delivery_idx
    on public.surprise_procurement_orders(expected_delivery_at);


-- ============================================================
-- SECTION 2: PROCUREMENT ORDER ITEMS
-- ============================================================

create table public.surprise_procurement_order_items (
    id uuid primary key default gen_random_uuid(),

    procurement_order_id uuid not null
        references public.surprise_procurement_orders(id) on delete restrict,

    surprise_order_item_id uuid
        references public.surprise_order_items(id) on delete restrict,

    product_id uuid
        references public.marketplace_products(id) on delete restrict,

    variant_id uuid
        references public.marketplace_product_variants(id) on delete restrict,

    supplier_offer_id uuid
        references public.supplier_product_offers(id) on delete restrict,

    product_name_snapshot text not null,

    variant_snapshot jsonb not null default '{}'::jsonb,

    supplier_sku text,

    quantity_ordered integer not null
        check (quantity_ordered > 0),

    quantity_acknowledged integer not null default 0
        check (quantity_acknowledged >= 0),

    quantity_shipped integer not null default 0
        check (quantity_shipped >= 0),

    quantity_received integer not null default 0
        check (quantity_received >= 0),

    quantity_accepted integer not null default 0
        check (quantity_accepted >= 0),

    quantity_rejected integer not null default 0
        check (quantity_rejected >= 0),

    unit_cost_minor bigint not null
        check (unit_cost_minor >= 0),

    line_total_minor bigint not null
        check (line_total_minor >= 0),

    item_status text not null default 'pending'
        check (
            item_status in (
                'pending',
                'acknowledged',
                'confirmed',
                'partially_shipped',
                'shipped',
                'partially_received',
                'received',
                'rejected',
                'cancelled',
                'disputed'
            )
        ),

    product_snapshot jsonb not null default '{}'::jsonb,

    notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint procurement_item_quantity_check
        check (
            quantity_acknowledged <= quantity_ordered
            and quantity_shipped <= quantity_ordered
            and quantity_received <= quantity_shipped
            and quantity_accepted + quantity_rejected <= quantity_received
        ),

    constraint procurement_item_total_check
        check (line_total_minor = unit_cost_minor * quantity_ordered)
);

create index surprise_procurement_items_order_idx
    on public.surprise_procurement_order_items(procurement_order_id);

create index surprise_procurement_items_surprise_item_idx
    on public.surprise_procurement_order_items(surprise_order_item_id);


-- ============================================================
-- SECTION 3: PROCUREMENT SHIPMENTS
-- ============================================================

create table public.surprise_supplier_shipments (
    id uuid primary key default gen_random_uuid(),

    procurement_order_id uuid not null
        references public.surprise_procurement_orders(id) on delete restrict,

    shipment_reference text not null unique,

    supplier_tracking_reference text,

    carrier_name text,

    shipment_status text not null default 'preparing'
        check (
            shipment_status in (
                'preparing',
                'ready_for_collection',
                'collected',
                'in_transit',
                'arrived',
                'partially_received',
                'received',
                'delayed',
                'lost',
                'cancelled'
            )
        ),

    shipped_at timestamptz,
    estimated_arrival_at timestamptz,
    arrived_at timestamptz,

    shipment_metadata jsonb not null default '{}'::jsonb,

    notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_supplier_shipments_order_idx
    on public.surprise_supplier_shipments(procurement_order_id);

create index surprise_supplier_shipments_status_idx
    on public.surprise_supplier_shipments(shipment_status);


-- ============================================================
-- SECTION 4: WAREHOUSES AND STOCK LOCATIONS
-- ============================================================

create table public.surprise_warehouses (
    id uuid primary key default gen_random_uuid(),

    warehouse_code text not null unique,

    warehouse_name text not null,

    country_code char(2) not null default 'NG',

    state_code text,
    city_code text,

    address_snapshot jsonb not null default '{}'::jsonb,

    contact_name text,
    contact_phone text,

    warehouse_type text not null default 'main'
        check (
            warehouse_type in (
                'main',
                'regional',
                'partner',
                'production',
                'temporary'
            )
        ),

    warehouse_status text not null default 'active'
        check (
            warehouse_status in (
                'active',
                'inactive',
                'under_maintenance',
                'closed'
            )
        ),

    notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_warehouses_region_idx
    on public.surprise_warehouses(country_code, state_code, city_code);


create table public.surprise_warehouse_locations (
    id uuid primary key default gen_random_uuid(),

    warehouse_id uuid not null
        references public.surprise_warehouses(id) on delete restrict,

    location_code text not null,

    location_name text,

    location_type text not null default 'storage'
        check (
            location_type in (
                'storage',
                'receiving',
                'inspection',
                'production',
                'packing',
                'dispatch',
                'returns',
                'quarantine'
            )
        ),

    is_active boolean not null default true,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (warehouse_id, location_code)
);


-- ============================================================
-- SECTION 5: INVENTORY RECORDS
-- ============================================================

create table public.surprise_inventory (
    id uuid primary key default gen_random_uuid(),

    product_id uuid not null
        references public.marketplace_products(id) on delete restrict,

    variant_id uuid
        references public.marketplace_product_variants(id) on delete restrict,

    warehouse_id uuid not null
        references public.surprise_warehouses(id) on delete restrict,

    warehouse_location_id uuid
        references public.surprise_warehouse_locations(id) on delete restrict,

    stock_code text,

    quantity_on_hand integer not null default 0
        check (quantity_on_hand >= 0),

    quantity_reserved integer not null default 0
        check (
            quantity_reserved >= 0
            and quantity_reserved <= quantity_on_hand
        ),

    quantity_damaged integer not null default 0
        check (
            quantity_damaged >= 0
            and quantity_damaged <= quantity_on_hand
        ),

    reorder_level integer not null default 0
        check (reorder_level >= 0),

    maximum_stock_level integer
        check (
            maximum_stock_level is null
            or maximum_stock_level >= reorder_level
        ),

    inventory_status text not null default 'active'
        check (
            inventory_status in (
                'active',
                'low_stock',
                'out_of_stock',
                'quarantined',
                'inactive'
            )
        ),

    last_counted_at timestamptz,

    notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint surprise_inventory_location_product_unique
        unique nulls not distinct (
            product_id,
            variant_id,
            warehouse_id,
            warehouse_location_id
        )
);

create index surprise_inventory_product_idx
    on public.surprise_inventory(product_id, variant_id);

create index surprise_inventory_warehouse_idx
    on public.surprise_inventory(warehouse_id);

create index surprise_inventory_status_idx
    on public.surprise_inventory(inventory_status);


-- ============================================================
-- SECTION 6: INVENTORY MOVEMENTS
-- ============================================================

create table public.surprise_inventory_movements (
    id uuid primary key default gen_random_uuid(),

    inventory_id uuid not null
        references public.surprise_inventory(id) on delete restrict,

    movement_type text not null
        check (
            movement_type in (
                'opening_balance',
                'procurement_received',
                'reservation',
                'reservation_release',
                'order_fulfilment',
                'transfer_in',
                'transfer_out',
                'damage',
                'return_received',
                'manual_adjustment',
                'stock_count_adjustment'
            )
        ),

    quantity_change integer not null
        check (quantity_change <> 0),

    quantity_before integer not null
        check (quantity_before >= 0),

    quantity_after integer not null
        check (quantity_after >= 0),

    related_procurement_order_id uuid
        references public.surprise_procurement_orders(id) on delete restrict,

    related_surprise_order_id uuid
        references public.surprise_orders(id) on delete restrict,

    related_reservation_id uuid,

    reference text,

    reason text,

    metadata jsonb not null default '{}'::jsonb,

    performed_by uuid references auth.users(id) on delete set null,

    created_at timestamptz not null default now(),

    constraint inventory_movement_balance_check
        check (quantity_after = quantity_before + quantity_change)
);

create index surprise_inventory_movements_inventory_idx
    on public.surprise_inventory_movements(inventory_id, created_at desc);

create index surprise_inventory_movements_order_idx
    on public.surprise_inventory_movements(related_surprise_order_id);


-- ============================================================
-- SECTION 7: INVENTORY RESERVATIONS
-- ============================================================

create table public.surprise_inventory_reservations (
    id uuid primary key default gen_random_uuid(),

    surprise_order_id uuid not null
        references public.surprise_orders(id) on delete restrict,

    surprise_order_item_id uuid
        references public.surprise_order_items(id) on delete restrict,

    inventory_id uuid not null
        references public.surprise_inventory(id) on delete restrict,

    quantity_reserved integer not null
        check (quantity_reserved > 0),

    quantity_fulfilled integer not null default 0
        check (
            quantity_fulfilled >= 0
            and quantity_fulfilled <= quantity_reserved
        ),

    reservation_status text not null default 'reserved'
        check (
            reservation_status in (
                'reserved',
                'partially_fulfilled',
                'fulfilled',
                'released',
                'expired',
                'cancelled'
            )
        ),

    reserved_at timestamptz not null default now(),

    expires_at timestamptz,

    released_at timestamptz,

    fulfilled_at timestamptz,

    idempotency_key text unique,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_inventory_reservations_order_idx
    on public.surprise_inventory_reservations(surprise_order_id);

create index surprise_inventory_reservations_inventory_idx
    on public.surprise_inventory_reservations(inventory_id);

create index surprise_inventory_reservations_status_idx
    on public.surprise_inventory_reservations(reservation_status);


-- ============================================================
-- SECTION 8: RECEIVING AND QUALITY INSPECTION
-- ============================================================

create table public.surprise_goods_receipts (
    id uuid primary key default gen_random_uuid(),

    receipt_reference text not null unique,

    procurement_order_id uuid not null
        references public.surprise_procurement_orders(id) on delete restrict,

    supplier_shipment_id uuid
        references public.surprise_supplier_shipments(id) on delete restrict,

    warehouse_id uuid not null
        references public.surprise_warehouses(id) on delete restrict,

    received_by uuid references auth.users(id) on delete set null,

    receipt_status text not null default 'pending_inspection'
        check (
            receipt_status in (
                'pending_inspection',
                'inspecting',
                'accepted',
                'partially_accepted',
                'rejected',
                'disputed'
            )
        ),

    received_at timestamptz not null default now(),

    inspection_completed_at timestamptz,

    supplier_delivery_note text,

    inspection_notes text,

    evidence_metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_goods_receipts_procurement_idx
    on public.surprise_goods_receipts(procurement_order_id);

create index surprise_goods_receipts_status_idx
    on public.surprise_goods_receipts(receipt_status);


create table public.surprise_goods_receipt_items (
    id uuid primary key default gen_random_uuid(),

    goods_receipt_id uuid not null
        references public.surprise_goods_receipts(id) on delete restrict,

    procurement_order_item_id uuid not null
        references public.surprise_procurement_order_items(id) on delete restrict,

    quantity_received integer not null
        check (quantity_received > 0),

    quantity_accepted integer not null default 0
        check (quantity_accepted >= 0),

    quantity_rejected integer not null default 0
        check (quantity_rejected >= 0),

    quantity_damaged integer not null default 0
        check (quantity_damaged >= 0),

    inspection_status text not null default 'pending'
        check (
            inspection_status in (
                'pending',
                'passed',
                'partially_passed',
                'failed'
            )
        ),

    rejection_reason text,

    inspection_metadata jsonb not null default '{}'::jsonb,

    inspected_by uuid references auth.users(id) on delete set null,

    inspected_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint goods_receipt_item_quantity_check
        check (
            quantity_accepted + quantity_rejected = quantity_received
            and quantity_damaged <= quantity_rejected
        )
);

create index surprise_goods_receipt_items_receipt_idx
    on public.surprise_goods_receipt_items(goods_receipt_id);


-- ============================================================
-- SECTION 9: REGIONAL DELIVERY ZONES
-- ============================================================

create table public.surprise_delivery_zones (
    id uuid primary key default gen_random_uuid(),

    zone_code text not null unique,

    zone_name text not null,

    country_code char(2) not null default 'NG',

    state_code text,
    city_code text,

    coverage_description text,

    zone_status text not null default 'active'
        check (
            zone_status in (
                'active',
                'inactive',
                'temporarily_unavailable'
            )
        ),

    delivery_metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_delivery_zones_region_idx
    on public.surprise_delivery_zones(country_code, state_code, city_code);


-- ============================================================
-- SECTION 10: DELIVERY OPTIONS AND PRICING
-- ============================================================

create table public.surprise_delivery_options (
    id uuid primary key default gen_random_uuid(),

    option_code text not null unique,

    option_name text not null,

    delivery_method text not null
        check (
            delivery_method in (
                'standard',
                'express',
                'same_day',
                'scheduled',
                'local_courier',
                'special_handling'
            )
        ),

    country_code char(2) not null default 'NG',

    currency_code char(3) not null default 'NGN',

    base_fee_minor bigint not null default 0
        check (base_fee_minor >= 0),

    distance_fee_minor bigint not null default 0
        check (distance_fee_minor >= 0),

    handling_fee_minor bigint not null default 0
        check (handling_fee_minor >= 0),

    minimum_delivery_days integer
        check (minimum_delivery_days is null or minimum_delivery_days >= 0),

    maximum_delivery_days integer
        check (
            maximum_delivery_days is null
            or maximum_delivery_days >= 0
        ),

    requires_recipient_confirmation boolean not null default false,

    supports_scheduled_delivery boolean not null default false,

    option_status text not null default 'active'
        check (
            option_status in (
                'active',
                'inactive',
                'temporarily_unavailable'
            )
        ),

    pricing_rules jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint delivery_option_days_check
        check (
            maximum_delivery_days is null
            or minimum_delivery_days is null
            or maximum_delivery_days >= minimum_delivery_days
        )
);

create index surprise_delivery_options_region_idx
    on public.surprise_delivery_options(country_code, currency_code);


create table public.surprise_delivery_zone_options (
    id uuid primary key default gen_random_uuid(),

    delivery_zone_id uuid not null
        references public.surprise_delivery_zones(id) on delete restrict,

    delivery_option_id uuid not null
        references public.surprise_delivery_options(id) on delete restrict,

    zone_fee_adjustment_minor bigint not null default 0,

    is_available boolean not null default true,

    availability_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (delivery_zone_id, delivery_option_id)
);


-- ============================================================
-- SECTION 11: PHYSICAL ORDER FULFILMENT
-- ============================================================

create table public.surprise_fulfilments (
    id uuid primary key default gen_random_uuid(),

    fulfilment_reference text not null unique,

    surprise_order_id uuid not null
        references public.surprise_orders(id) on delete restrict,

    fulfilment_status text not null default 'pending'
        check (
            fulfilment_status in (
                'pending',
                'stock_check',
                'procurement_required',
                'awaiting_production',
                'awaiting_packaging',
                'ready_for_dispatch',
                'dispatched',
                'partially_delivered',
                'delivered',
                'delivery_failed',
                'returned',
                'cancelled',
                'on_hold'
            )
        ),

    sourcing_method text not null default 'mixed'
        check (
            sourcing_method in (
                'warehouse_stock',
                'supplier_procurement',
                'mixed',
                'card_only'
            )
        ),

    delivery_zone_id uuid
        references public.surprise_delivery_zones(id) on delete restrict,

    delivery_option_id uuid
        references public.surprise_delivery_options(id) on delete restrict,

    warehouse_id uuid
        references public.surprise_warehouses(id) on delete restrict,

    recipient_address_snapshot jsonb not null default '{}'::jsonb,

    recipient_contact_snapshot jsonb not null default '{}'::jsonb,

    surprise_privacy_snapshot jsonb not null default '{}'::jsonb,

    scheduled_dispatch_at timestamptz,

    scheduled_delivery_at timestamptz,

    ready_for_dispatch_at timestamptz,

    dispatched_at timestamptz,

    delivered_at timestamptz,

    delivery_instructions text,

    internal_notes text,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (surprise_order_id)
);

create index surprise_fulfilments_status_idx
    on public.surprise_fulfilments(fulfilment_status);

create index surprise_fulfilments_scheduled_delivery_idx
    on public.surprise_fulfilments(scheduled_delivery_at);


-- ============================================================
-- SECTION 12: FULFILMENT ITEMS
-- ============================================================

create table public.surprise_fulfilment_items (
    id uuid primary key default gen_random_uuid(),

    fulfilment_id uuid not null
        references public.surprise_fulfilments(id) on delete restrict,

    surprise_order_item_id uuid
        references public.surprise_order_items(id) on delete restrict,

    inventory_reservation_id uuid
        references public.surprise_inventory_reservations(id) on delete restrict,

    procurement_order_item_id uuid
        references public.surprise_procurement_order_items(id) on delete restrict,

    item_name_snapshot text not null,

    quantity_required integer not null
        check (quantity_required > 0),

    quantity_picked integer not null default 0
        check (quantity_picked >= 0),

    quantity_packed integer not null default 0
        check (quantity_packed >= 0),

    quantity_dispatched integer not null default 0
        check (quantity_dispatched >= 0),

    quantity_delivered integer not null default 0
        check (quantity_delivered >= 0),

    item_status text not null default 'pending'
        check (
            item_status in (
                'pending',
                'awaiting_stock',
                'picked',
                'packed',
                'dispatched',
                'delivered',
                'missing',
                'damaged',
                'cancelled'
            )
        ),

    item_snapshot jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    constraint fulfilment_item_quantity_check
        check (
            quantity_picked <= quantity_required
            and quantity_packed <= quantity_picked
            and quantity_dispatched <= quantity_packed
            and quantity_delivered <= quantity_dispatched
        )
);

create index surprise_fulfilment_items_fulfilment_idx
    on public.surprise_fulfilment_items(fulfilment_id);


-- ============================================================
-- SECTION 13: DELIVERY PARCELS
-- ============================================================

create table public.surprise_delivery_parcels (
    id uuid primary key default gen_random_uuid(),

    fulfilment_id uuid not null
        references public.surprise_fulfilments(id) on delete restrict,

    parcel_reference text not null unique,

    parcel_status text not null default 'preparing'
        check (
            parcel_status in (
                'preparing',
                'packed',
                'label_created',
                'ready_for_collection',
                'collected',
                'in_transit',
                'out_for_delivery',
                'delivered',
                'delivery_failed',
                'returned',
                'lost',
                'cancelled'
            )
        ),

    carrier_name text,

    carrier_service text,

    carrier_tracking_reference text,

    tracking_url text,

    parcel_weight_grams integer
        check (parcel_weight_grams is null or parcel_weight_grams >= 0),

    parcel_length_mm integer
        check (parcel_length_mm is null or parcel_length_mm >= 0),

    parcel_width_mm integer
        check (parcel_width_mm is null or parcel_width_mm >= 0),

    parcel_height_mm integer
        check (parcel_height_mm is null or parcel_height_mm >= 0),

    packaging_snapshot jsonb not null default '{}'::jsonb,

    sender_label_snapshot jsonb not null default '{}'::jsonb,

    recipient_label_snapshot jsonb not null default '{}'::jsonb,

    dispatched_at timestamptz,

    estimated_delivery_at timestamptz,

    delivered_at timestamptz,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now()
);

create index surprise_delivery_parcels_fulfilment_idx
    on public.surprise_delivery_parcels(fulfilment_id);

create index surprise_delivery_parcels_tracking_idx
    on public.surprise_delivery_parcels(carrier_tracking_reference);

create index surprise_delivery_parcels_status_idx
    on public.surprise_delivery_parcels(parcel_status);


create table public.surprise_delivery_parcel_items (
    id uuid primary key default gen_random_uuid(),

    parcel_id uuid not null
        references public.surprise_delivery_parcels(id) on delete restrict,

    fulfilment_item_id uuid not null
        references public.surprise_fulfilment_items(id) on delete restrict,

    quantity integer not null
        check (quantity > 0),

    created_at timestamptz not null default now(),

    unique (parcel_id, fulfilment_item_id)
);


-- ============================================================
-- SECTION 14: DELIVERY TRACKING EVENTS
-- ============================================================

create table public.surprise_delivery_tracking_events (
    id uuid primary key default gen_random_uuid(),

    parcel_id uuid not null
        references public.surprise_delivery_parcels(id) on delete restrict,

    event_code text not null,

    event_description text,

    event_location text,

    event_status text not null
        check (
            event_status in (
                'information',
                'collected',
                'in_transit',
                'arrived_at_hub',
                'out_for_delivery',
                'delivery_attempted',
                'delivered',
                'delayed',
                'exception',
                'returned'
            )
        ),

    source text not null default 'internal'
        check (
            source in (
                'internal',
                'carrier_webhook',
                'carrier_api',
                'manual_admin'
            )
        ),

    provider_event_reference text,

    event_metadata jsonb not null default '{}'::jsonb,

    occurred_at timestamptz not null default now(),

    received_at timestamptz not null default now(),

    created_at timestamptz not null default now()
);

create unique index surprise_delivery_tracking_provider_event_unique
    on public.surprise_delivery_tracking_events(parcel_id, provider_event_reference)
    where provider_event_reference is not null;

create index surprise_delivery_tracking_parcel_idx
    on public.surprise_delivery_tracking_events(parcel_id, occurred_at desc);


-- ============================================================
-- SECTION 15: DELIVERY ATTEMPTS
-- ============================================================

create table public.surprise_delivery_attempts (
    id uuid primary key default gen_random_uuid(),

    parcel_id uuid not null
        references public.surprise_delivery_parcels(id) on delete restrict,

    attempt_number integer not null
        check (attempt_number > 0),

    attempt_status text not null
        check (
            attempt_status in (
                'scheduled',
                'in_progress',
                'successful',
                'recipient_unavailable',
                'recipient_refused',
                'address_issue',
                'contact_failed',
                'access_issue',
                'other_failure',
                'rescheduled'
            )
        ),

    attempted_at timestamptz,

    next_attempt_at timestamptz,

    delivery_agent_name text,

    delivery_agent_phone text,

    failure_reason text,

    recipient_response text,

    privacy_protocol_followed boolean not null default true,

    internal_notes text,

    metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now(),

    updated_at timestamptz not null default now(),

    unique (parcel_id, attempt_number)
);

create index surprise_delivery_attempts_parcel_idx
    on public.surprise_delivery_attempts(parcel_id, attempt_number);


-- ============================================================
-- SECTION 16: PROOF OF DELIVERY
-- ============================================================

create table public.surprise_proofs_of_delivery (
    id uuid primary key default gen_random_uuid(),

    parcel_id uuid not null unique
        references public.surprise_delivery_parcels(id) on delete restrict,

    delivery_attempt_id uuid
        references public.surprise_delivery_attempts(id) on delete restrict,

    proof_method text not null
        check (
            proof_method in (
                'recipient_otp',
                'recipient_signature',
                'delivery_photo',
                'delivery_agent_confirmation',
                'authorised_representative',
                'other'
            )
        ),

    recipient_name_confirmed text,

    recipient_relationship text,

    confirmation_reference_hash text,

    signature_file_reference text,

    photo_file_reference text,

    delivered_at timestamptz not null default now(),

    confirmed_by uuid references auth.users(id) on delete set null,

    confirmation_metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now()
);


-- ============================================================
-- SECTION 17: FULFILMENT EVENTS
-- ============================================================

create table public.surprise_fulfilment_events (
    id uuid primary key default gen_random_uuid(),

    fulfilment_id uuid not null
        references public.surprise_fulfilments(id) on delete restrict,

    event_type text not null,

    previous_status text,

    new_status text,

    event_description text,

    actor_user_id uuid references auth.users(id) on delete set null,

    actor_type text not null default 'system'
        check (
            actor_type in (
                'system',
                'customer',
                'admin',
                'warehouse_staff',
                'supplier',
                'delivery_agent'
            )
        ),

    event_metadata jsonb not null default '{}'::jsonb,

    created_at timestamptz not null default now()
);

create index surprise_fulfilment_events_idx
    on public.surprise_fulfilment_events(fulfilment_id, created_at desc);


-- ============================================================
-- SECTION 18: UPDATED_AT TRIGGERS
-- ============================================================

create trigger surprise_procurement_orders_updated_at
before update on public.surprise_procurement_orders
for each row execute function private.set_updated_at();

create trigger surprise_procurement_order_items_updated_at
before update on public.surprise_procurement_order_items
for each row execute function private.set_updated_at();

create trigger surprise_supplier_shipments_updated_at
before update on public.surprise_supplier_shipments
for each row execute function private.set_updated_at();

create trigger surprise_warehouses_updated_at
before update on public.surprise_warehouses
for each row execute function private.set_updated_at();

create trigger surprise_warehouse_locations_updated_at
before update on public.surprise_warehouse_locations
for each row execute function private.set_updated_at();

create trigger surprise_inventory_updated_at
before update on public.surprise_inventory
for each row execute function private.set_updated_at();

create trigger surprise_inventory_reservations_updated_at
before update on public.surprise_inventory_reservations
for each row execute function private.set_updated_at();

create trigger surprise_goods_receipts_updated_at
before update on public.surprise_goods_receipts
for each row execute function private.set_updated_at();

create trigger surprise_goods_receipt_items_updated_at
before update on public.surprise_goods_receipt_items
for each row execute function private.set_updated_at();

create trigger surprise_delivery_zones_updated_at
before update on public.surprise_delivery_zones
for each row execute function private.set_updated_at();

create trigger surprise_delivery_options_updated_at
before update on public.surprise_delivery_options
for each row execute function private.set_updated_at();

create trigger surprise_delivery_zone_options_updated_at
before update on public.surprise_delivery_zone_options
for each row execute function private.set_updated_at();

create trigger surprise_fulfilments_updated_at
before update on public.surprise_fulfilments
for each row execute function private.set_updated_at();

create trigger surprise_fulfilment_items_updated_at
before update on public.surprise_fulfilment_items
for each row execute function private.set_updated_at();

create trigger surprise_delivery_parcels_updated_at
before update on public.surprise_delivery_parcels
for each row execute function private.set_updated_at();

create trigger surprise_delivery_attempts_updated_at
before update on public.surprise_delivery_attempts
for each row execute function private.set_updated_at();


-- ============================================================
-- SECTION 19: ROW LEVEL SECURITY
-- ============================================================

alter table public.surprise_procurement_orders enable row level security;
alter table public.surprise_procurement_order_items enable row level security;
alter table public.surprise_supplier_shipments enable row level security;
alter table public.surprise_warehouses enable row level security;
alter table public.surprise_warehouse_locations enable row level security;
alter table public.surprise_inventory enable row level security;
alter table public.surprise_inventory_movements enable row level security;
alter table public.surprise_inventory_reservations enable row level security;
alter table public.surprise_goods_receipts enable row level security;
alter table public.surprise_goods_receipt_items enable row level security;
alter table public.surprise_delivery_zones enable row level security;
alter table public.surprise_delivery_options enable row level security;
alter table public.surprise_delivery_zone_options enable row level security;
alter table public.surprise_fulfilments enable row level security;
alter table public.surprise_fulfilment_items enable row level security;
alter table public.surprise_delivery_parcels enable row level security;
alter table public.surprise_delivery_parcel_items enable row level security;
alter table public.surprise_delivery_tracking_events enable row level security;
alter table public.surprise_delivery_attempts enable row level security;
alter table public.surprise_proofs_of_delivery enable row level security;
alter table public.surprise_fulfilment_events enable row level security;


-- ============================================================
-- SECTION 20: CUSTOMER READ ACCESS
-- Customers can read only their own fulfilment and parcel status.
-- Internal procurement, stock, supplier and staff data remain private.
-- ============================================================

create policy "Customers read own surprise fulfilments"
on public.surprise_fulfilments
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_orders so
        where so.id = surprise_fulfilments.surprise_order_id
          and so.sender_user_id = (select auth.uid())
    )
);

create policy "Customers read own surprise fulfilment items"
on public.surprise_fulfilment_items
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_fulfilments sf
        join public.surprise_orders so
          on so.id = sf.surprise_order_id
        where sf.id = surprise_fulfilment_items.fulfilment_id
          and so.sender_user_id = (select auth.uid())
    )
);

create policy "Customers read own surprise parcels"
on public.surprise_delivery_parcels
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_fulfilments sf
        join public.surprise_orders so
          on so.id = sf.surprise_order_id
        where sf.id = surprise_delivery_parcels.fulfilment_id
          and so.sender_user_id = (select auth.uid())
    )
);

create policy "Customers read own surprise parcel tracking"
on public.surprise_delivery_tracking_events
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_delivery_parcels p
        join public.surprise_fulfilments sf
          on sf.id = p.fulfilment_id
        join public.surprise_orders so
          on so.id = sf.surprise_order_id
        where p.id = surprise_delivery_tracking_events.parcel_id
          and so.sender_user_id = (select auth.uid())
    )
);

create policy "Customers read own fulfilment events"
on public.surprise_fulfilment_events
for select
to authenticated
using (
    exists (
        select 1
        from public.surprise_fulfilments sf
        join public.surprise_orders so
          on so.id = sf.surprise_order_id
        where sf.id = surprise_fulfilment_events.fulfilment_id
          and so.sender_user_id = (select auth.uid())
    )
);


-- ============================================================
-- SECTION 21: PRIVILEGE CONTROL
-- ============================================================

revoke all on
    public.surprise_procurement_orders,
    public.surprise_procurement_order_items,
    public.surprise_supplier_shipments,
    public.surprise_warehouses,
    public.surprise_warehouse_locations,
    public.surprise_inventory,
    public.surprise_inventory_movements,
    public.surprise_inventory_reservations,
    public.surprise_goods_receipts,
    public.surprise_goods_receipt_items,
    public.surprise_delivery_zones,
    public.surprise_delivery_options,
    public.surprise_delivery_zone_options,
    public.surprise_fulfilments,
    public.surprise_fulfilment_items,
    public.surprise_delivery_parcels,
    public.surprise_delivery_parcel_items,
    public.surprise_delivery_tracking_events,
    public.surprise_delivery_attempts,
    public.surprise_proofs_of_delivery,
    public.surprise_fulfilment_events
from anon, authenticated;

grant select on
    public.surprise_fulfilments,
    public.surprise_fulfilment_items,
    public.surprise_delivery_parcels,
    public.surprise_delivery_tracking_events,
    public.surprise_fulfilment_events
to authenticated;

grant all on
    public.surprise_procurement_orders,
    public.surprise_procurement_order_items,
    public.surprise_supplier_shipments,
    public.surprise_warehouses,
    public.surprise_warehouse_locations,
    public.surprise_inventory,
    public.surprise_inventory_movements,
    public.surprise_inventory_reservations,
    public.surprise_goods_receipts,
    public.surprise_goods_receipt_items,
    public.surprise_delivery_zones,
    public.surprise_delivery_options,
    public.surprise_delivery_zone_options,
    public.surprise_fulfilments,
    public.surprise_fulfilment_items,
    public.surprise_delivery_parcels,
    public.surprise_delivery_parcel_items,
    public.surprise_delivery_tracking_events,
    public.surprise_delivery_attempts,
    public.surprise_proofs_of_delivery,
    public.surprise_fulfilment_events
to service_role;


-- ============================================================
-- SECTION 22: TABLE COMMENTS
-- ============================================================

comment on table public.surprise_procurement_orders is
'Tracks Rewario procurement orders placed with product suppliers for physical surprise fulfilment.';

comment on table public.surprise_procurement_order_items is
'Product-level lines within a supplier procurement order, including ordered, shipped, received and accepted quantities.';

comment on table public.surprise_supplier_shipments is
'Tracks shipments sent by suppliers to Rewario warehouses or designated receiving locations.';

comment on table public.surprise_warehouses is
'Physical Rewario, regional, production or approved partner stock locations.';

comment on table public.surprise_warehouse_locations is
'Internal storage, receiving, inspection, packing and dispatch locations within a warehouse.';

comment on table public.surprise_inventory is
'Current stock balances for marketplace products and variants held for Rewario physical surprise fulfilment.';

comment on table public.surprise_inventory_movements is
'Inventory movement audit trail. Changes must be performed by trusted server-side operations.';

comment on table public.surprise_inventory_reservations is
'Reserves available stock for a specific paid physical surprise order.';

comment on table public.surprise_goods_receipts is
'Records supplier deliveries received by Rewario and the inspection process.';

comment on table public.surprise_goods_receipt_items is
'Records accepted, rejected and damaged quantities for received procurement items.';

comment on table public.surprise_delivery_zones is
'Geographic delivery coverage configured by Rewario for physical surprise orders.';

comment on table public.surprise_delivery_options is
'Delivery methods, service levels and base pricing configured by Rewario.';

comment on table public.surprise_delivery_zone_options is
'Connects delivery methods to the regions where they are available and stores regional fee adjustments.';

comment on table public.surprise_fulfilments is
'Physical fulfilment workflow for a Rewario Surprise order, independent of the digital gift lifecycle.';

comment on table public.surprise_fulfilment_items is
'Tracks product quantities picked, packed, dispatched and delivered for a physical surprise fulfilment.';

comment on table public.surprise_delivery_parcels is
'Individual packages created for dispatch to a surprise recipient.';

comment on table public.surprise_delivery_tracking_events is
'Chronological carrier and internal tracking events for each physical parcel.';

comment on table public.surprise_delivery_attempts is
'Records each delivery attempt and its outcome without exposing unnecessary surprise details.';

comment on table public.surprise_proofs_of_delivery is
'Stores references and confirmation metadata for a completed physical delivery. Evidence files must remain in private storage.';

comment on table public.surprise_fulfilment_events is
'Operational event history for physical surprise fulfilment.';


-- ============================================================
-- END OF MIGRATION 015
-- ============================================================

