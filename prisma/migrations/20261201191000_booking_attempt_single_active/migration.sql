-- Enforce at most one pending, booked, or unknown booking attempt per order at
-- the database level so concurrent requests with different idempotency keys
-- cannot both book a physical shipment with the courier.
CREATE UNIQUE INDEX "BookingAttempt_orderId_active_key"
    ON "BookingAttempt"("orderId")
    WHERE "state" IN ('pending', 'booked', 'unknown');
