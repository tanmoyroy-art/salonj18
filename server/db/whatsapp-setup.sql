-- ============================================
-- WhatsApp Integration Tables
-- ============================================

-- WhatsApp Configuration (API Credentials)
CREATE TABLE IF NOT EXISTS whatsapp_config (
  id SERIAL PRIMARY KEY,
  app_secret VARCHAR(500),
  verify_token VARCHAR(500),
  access_token VARCHAR(1000),
  phone_number_id VARCHAR(50),
  cloud_api_version VARCHAR(20) DEFAULT 'v25.0',
  is_enabled BOOLEAN DEFAULT FALSE,
  updated_by INTEGER REFERENCES users(id),
  updated_at TIMESTAMP DEFAULT NOW(),
  created_at TIMESTAMP DEFAULT NOW()
);

-- WhatsApp Message Logs (Track sent messages)
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id SERIAL PRIMARY KEY,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE CASCADE,
  customer_phone VARCHAR(20) NOT NULL,
  message_type VARCHAR(50) DEFAULT 'payment_bill',
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'delivered', 'read')),
  whatsapp_message_id VARCHAR(100),
  error_message TEXT,
  sent_at TIMESTAMP,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Message Templates (For future customization)
CREATE TABLE IF NOT EXISTS whatsapp_message_templates (
  id SERIAL PRIMARY KEY,
  name VARCHAR(100) DEFAULT 'default',
  template_text TEXT NOT NULL,
  template_variables TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id),
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- ============================================
-- INDEXES FOR PERFORMANCE
-- ============================================
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_appointment ON whatsapp_messages(appointment_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_status ON whatsapp_messages(status);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_phone ON whatsapp_messages(customer_phone);
CREATE INDEX IF NOT EXISTS idx_whatsapp_config_enabled ON whatsapp_config(is_enabled);

-- ============================================
-- INSERT DEFAULT MESSAGE TEMPLATE
-- ============================================
INSERT INTO whatsapp_message_templates 
  (name, template_text, template_variables, is_active)
VALUES (
  'payment_confirmation',
  'Payment Confirmed ✅

Dear {{customer_name}},

Thank you for your payment of ₹{{amount_paid}}.

Appointment Details:
📅 {{appointment_date}}
⏰ {{appointment_time}}
💇 Services: {{services_list}}
🧾 Appointment ID: #{{appointment_id}}

Your bill is attached.

We look forward to seeing you! 🤗

---
J Eighteen Beauty Salon Academy',
  'customer_name, amount_paid, appointment_date, appointment_time, services_list, appointment_id',
  TRUE
) ON CONFLICT DO NOTHING;

-- ============================================
-- INSERT EMPTY CONFIG (Will be filled by admin)
-- ============================================
INSERT INTO whatsapp_config 
  (app_secret, verify_token, access_token, phone_number_id, is_enabled)
VALUES (
  NULL, NULL, NULL, '1986992934751894', FALSE
) ON CONFLICT DO NOTHING;
