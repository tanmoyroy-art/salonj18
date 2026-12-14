-- ============================================================
-- WhatsApp Meta Webhook Events & Messages Storage
-- Run this migration to create webhook event tracking tables
-- ============================================================

-- ── Main Webhook Events Table ──────────────────────────────
-- Stores every webhook received from Meta (raw data)
CREATE TABLE IF NOT EXISTS whatsapp_webhook_events (
  id SERIAL PRIMARY KEY,
  webhook_id VARCHAR(100) UNIQUE,
  event_type VARCHAR(50) NOT NULL,
  field VARCHAR(50),
  raw_data JSONB NOT NULL,
  received_at TIMESTAMP DEFAULT NOW(),
  processed BOOLEAN DEFAULT FALSE,
  error_message TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_field ON whatsapp_webhook_events(field);
CREATE INDEX IF NOT EXISTS idx_webhook_events_processed ON whatsapp_webhook_events(processed);
CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON whatsapp_webhook_events(created_at);

-- ── Individual Messages Table ──────────────────────────────
-- Normalized message data extracted from webhooks
CREATE TABLE IF NOT EXISTS whatsapp_webhook_messages (
  id SERIAL PRIMARY KEY,
  webhook_event_id INTEGER REFERENCES whatsapp_webhook_events(id) ON DELETE CASCADE,
  message_id VARCHAR(100) UNIQUE,
  sender_phone VARCHAR(20) NOT NULL,
  sender_name VARCHAR(255),
  sender_user_id VARCHAR(255),
  recipient_phone VARCHAR(20),
  message_body TEXT,
  message_type VARCHAR(50) DEFAULT 'text', -- text, image, document, audio, video, etc.
  direction VARCHAR(20) NOT NULL CHECK (direction IN ('incoming', 'outgoing')), -- incoming or outgoing
  timestamp BIGINT,
  metadata_phone_number_id VARCHAR(100),
  metadata_display_phone VARCHAR(20),
  media_url TEXT,
  media_id VARCHAR(255),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_messages_sender_phone ON whatsapp_webhook_messages(sender_phone);
CREATE INDEX IF NOT EXISTS idx_webhook_messages_recipient_phone ON whatsapp_webhook_messages(recipient_phone);
CREATE INDEX IF NOT EXISTS idx_webhook_messages_direction ON whatsapp_webhook_messages(direction);
CREATE INDEX IF NOT EXISTS idx_webhook_messages_created_at ON whatsapp_webhook_messages(created_at);
CREATE INDEX IF NOT EXISTS idx_webhook_messages_message_id ON whatsapp_webhook_messages(message_id);
CREATE INDEX IF NOT EXISTS idx_webhook_messages_timestamp ON whatsapp_webhook_messages(timestamp);

-- ── Message Delivery Status Table ──────────────────────────
-- Tracks message delivery status (sent, delivered, read, failed)
CREATE TABLE IF NOT EXISTS whatsapp_message_delivery_status (
  id SERIAL PRIMARY KEY,
  webhook_event_id INTEGER REFERENCES whatsapp_webhook_events(id) ON DELETE CASCADE,
  message_id VARCHAR(100) NOT NULL,
  status VARCHAR(50) NOT NULL CHECK (status IN ('sent', 'delivered', 'read', 'failed')),
  timestamp BIGINT,
  phone_number_id VARCHAR(100),
  recipient_phone VARCHAR(20),
  error_code INTEGER,
  error_message TEXT,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_delivery_status_message_id ON whatsapp_message_delivery_status(message_id);
CREATE INDEX IF NOT EXISTS idx_delivery_status_status ON whatsapp_message_delivery_status(status);
CREATE INDEX IF NOT EXISTS idx_delivery_status_recipient_phone ON whatsapp_message_delivery_status(recipient_phone);
CREATE INDEX IF NOT EXISTS idx_delivery_status_created_at ON whatsapp_message_delivery_status(created_at);

-- ── Webhook Logs Table (Optional but useful) ───────────────
-- Keep a log of webhook processing for debugging
CREATE TABLE IF NOT EXISTS whatsapp_webhook_logs (
  id SERIAL PRIMARY KEY,
  webhook_event_id INTEGER REFERENCES whatsapp_webhook_events(id) ON DELETE SET NULL,
  event_type VARCHAR(50),
  status VARCHAR(20) CHECK (status IN ('received', 'processing', 'success', 'failed')),
  details TEXT,
  created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_logs_event_id ON whatsapp_webhook_logs(webhook_event_id);
CREATE INDEX IF NOT EXISTS idx_webhook_logs_status ON whatsapp_webhook_logs(status);
CREATE INDEX IF NOT EXISTS idx_webhook_logs_created_at ON whatsapp_webhook_logs(created_at);

SELECT 'WhatsApp Webhook tables created successfully!' as result;
