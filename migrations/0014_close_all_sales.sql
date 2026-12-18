-- SWRM 2026 is over: take every package off sale so the checkout endpoint
-- refuses new orders (checkout only reserves rows with active = 1).
UPDATE packages
SET active = 0,
    updated_at = CURRENT_TIMESTAMP;
