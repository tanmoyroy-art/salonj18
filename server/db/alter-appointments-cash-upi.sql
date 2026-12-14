-- ============================================
-- Alter Appointments Table for Cash+UPI Support
-- ============================================

-- Add columns for Cash+UPI payment tracking
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS cash_amount DECIMAL(10,2) DEFAULT 0;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS upi_amount DECIMAL(10,2) DEFAULT 0;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS upi_utr VARCHAR(20);

-- Update payment_method constraint to include 'cash+upi'
-- Note: If constraint already exists with these values, this won't cause error
-- payment_method already supports: 'cash', 'card', 'upi', 'other'
-- We'll handle 'cash+upi' as a string value (no DB constraint change needed)

-- Create index for faster queries
CREATE INDEX IF NOT EXISTS idx_appointments_payment_method ON appointments(payment_method);
CREATE INDEX IF NOT EXISTS idx_appointments_payment_status ON appointments(payment_status);
