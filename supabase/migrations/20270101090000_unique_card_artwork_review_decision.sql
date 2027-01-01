-- A preview artwork version may receive one final independent review decision.
-- This partial unique index makes the rule atomic under concurrent requests.
-- Existing duplicate decisions must be reconciled before this migration is applied.
create unique index if not exists audit_logs_one_card_artwork_review_per_asset
  on public.audit_logs (target_id)
  where target_type = 'gift_design_asset'
    and action = 'gift_card_design_asset_reviewed'
    and result = 'success';
