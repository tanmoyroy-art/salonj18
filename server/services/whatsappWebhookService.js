const { pool } = require('../db');
const crypto = require('crypto');

class WhatsappWebhookService {
  /**
   * Verify webhook signature from Meta (optional but recommended)
   * @param {string} body - Raw request body as string
   * @param {string} signature - X-Hub-Signature header value
   * @param {string} appSecret - WHATSAPP_APP_SECRET from env
   * @returns {boolean} - True if signature is valid
   */
  static verifySignature(body, signature, appSecret) {
    if (!signature || !appSecret) return false;
    const hash = crypto
      .createHmac('sha256', appSecret)
      .update(body)
      .digest('hex');
    return signature === `sha256=${hash}`;
  }

  /**
   * Save raw webhook event to database
   * @param {object} webhook - Entire webhook payload
   * @returns {Promise<number>} - webhook_event_id
   */
  static async saveWebhookEvent(webhook) {
    try {
      const eventEntry = webhook.entry?.[0];
      if (!eventEntry) throw new Error('Invalid webhook structure: no entry found');

      const webhookId = `${eventEntry.id}-${eventEntry.time}`;
      const change = eventEntry.changes?.[0];
      const field = change?.field || 'unknown';
      const eventType = this.getEventType(field, change?.value);

      const result = await pool.query(
        `INSERT INTO whatsapp_webhook_events 
         (webhook_id, event_type, field, raw_data, received_at, processed)
         VALUES ($1, $2, $3, $4, NOW(), FALSE)
         RETURNING id`,
        [webhookId, eventType, field, JSON.stringify(webhook)]
      );

      console.log(`✅ [Webhook] Saved event ${result.rows[0].id}: ${eventType}/${field}`);
      return result.rows[0].id;
    } catch (err) {
      console.error('❌ [Webhook] Error saving event:', err.message);
      throw err;
    }
  }

  /**
   * Determine event type from field and value
   */
  static getEventType(field, value) {
    if (field === 'messages') return 'message_received';
    if (field === 'message_status') return 'message_status_update';
    if (field === 'message_template_status_update') return 'template_status_update';
    if (field === 'read_receipts') return 'read_receipt';
    return 'unknown';
  }

  /**
   * Parse webhook and extract messages
   * @param {object} webhook - Entire webhook payload
   * @param {number} webhookEventId - ID from whatsapp_webhook_events table
   */
  static async parseWebhook(webhook, webhookEventId) {
    try {
      const eventEntry = webhook.entry?.[0];
      if (!eventEntry) return;

      const change = eventEntry.changes?.[0];
      if (!change) return;

      const field = change.field;
      const value = change.value;

      console.log(`📨 [Webhook] Processing field: ${field}`);

      if (field === 'messages') {
        await this.processMessages(value, webhookEventId);
      } else if (field === 'message_status') {
        await this.processDeliveryStatus(value, webhookEventId);
      } else if (field === 'read_receipts') {
        await this.processReadReceipts(value, webhookEventId);
      }

      // Mark as processed
      await pool.query(
        'UPDATE whatsapp_webhook_events SET processed = TRUE, updated_at = NOW() WHERE id = $1',
        [webhookEventId]
      );

      console.log(`✅ [Webhook] Event ${webhookEventId} processed successfully`);
    } catch (err) {
      console.error('❌ [Webhook] Error parsing webhook:', err.message);
      await pool.query(
        'UPDATE whatsapp_webhook_events SET error_message = $1, updated_at = NOW() WHERE id = $2',
        [err.message, webhookEventId]
      );
      throw err;
    }
  }

  /**
   * Process incoming/outgoing messages
   */
  static async processMessages(value, webhookEventId) {
    const messages = value.messages || [];
    const contacts = value.contacts || [];
    const metadata = value.metadata || {};

    // Build contact map
    const contactMap = {};
    contacts.forEach(c => {
      contactMap[c.wa_id] = c;
    });

    console.log(`📱 [Messages] Processing ${messages.length} messages`);

    for (const msg of messages) {
      try {
        await this.saveMessage(msg, contactMap, metadata, webhookEventId);
      } catch (err) {
        console.error(`❌ [Messages] Error saving message ${msg.id}:`, err.message);
      }
    }
  }

  /**
   * Save individual message to database
   */
  static async saveMessage(msg, contactMap, metadata, webhookEventId) {
    const senderPhone = msg.from;
    const contact = contactMap[senderPhone] || {};
    const senderName = contact.profile?.name || null;
    const senderUserId = contact.user_id || null;

    // Extract message body based on type
    let messageBody = null;
    let mediaUrl = null;
    let mediaId = null;

    if (msg.type === 'text') {
      messageBody = msg.text?.body || null;
    } else if (msg.type === 'image') {
      mediaUrl = msg.image?.link || null;
      mediaId = msg.image?.id || null;
      messageBody = msg.image?.caption || null;
    } else if (msg.type === 'document') {
      mediaUrl = msg.document?.link || null;
      mediaId = msg.document?.id || null;
      messageBody = msg.document?.filename || null;
    } else if (msg.type === 'audio') {
      mediaUrl = msg.audio?.link || null;
      mediaId = msg.audio?.id || null;
      messageBody = '[Audio Message]';
    } else if (msg.type === 'video') {
      mediaUrl = msg.video?.link || null;
      mediaId = msg.video?.id || null;
      messageBody = msg.video?.caption || '[Video Message]';
    } else if (msg.type === 'reaction') {
      messageBody = `[Reaction: ${msg.reaction?.emoji}]`;
    }

    const result = await pool.query(
      `INSERT INTO whatsapp_webhook_messages 
       (webhook_event_id, message_id, sender_phone, sender_name, sender_user_id, 
        message_body, message_type, direction, timestamp, metadata_phone_number_id, 
        metadata_display_phone, media_url, media_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING id`,
      [
        webhookEventId,
        msg.id,
        senderPhone,
        senderName,
        senderUserId,
        messageBody,
        msg.type,
        'incoming',
        msg.timestamp,
        metadata.phone_number_id,
        metadata.display_phone_number,
        mediaUrl,
        mediaId
      ]
    );

    if (result.rows.length > 0) {
      console.log(
        `✅ [Message] Saved: ${msg.id} from ${senderPhone} (${msg.type})`
      );
    } else {
      console.log(`⏭️  [Message] Already exists: ${msg.id}`);
    }
  }

  /**
   * Process message delivery status updates
   */
  static async processDeliveryStatus(value, webhookEventId) {
    const statuses = value.statuses || [];
    const metadata = value.metadata || {};

    console.log(`📦 [Status] Processing ${statuses.length} status updates`);

    for (const status of statuses) {
      try {
        const statusValue = status.status; // sent, delivered, read, failed
        const recipientPhone = status.recipient_id;
        const msgId = status.id;
        const timestamp = status.timestamp;

        await pool.query(
          `INSERT INTO whatsapp_message_delivery_status 
           (webhook_event_id, message_id, status, timestamp, phone_number_id, recipient_phone)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT DO NOTHING`,
          [
            webhookEventId,
            msgId,
            statusValue,
            timestamp,
            metadata.phone_number_id,
            recipientPhone
          ]
        );

        console.log(`✅ [Status] ${msgId}: ${statusValue}`);
      } catch (err) {
        console.error(`❌ [Status] Error processing status:`, err.message);
      }
    }
  }

  /**
   * Process read receipts
   */
  static async processReadReceipts(value, webhookEventId) {
    const readReceipts = value.read_receipts || [];
    const metadata = value.metadata || {};

    console.log(`👁️  [Read] Processing ${readReceipts.length} read receipts`);

    for (const receipt of readReceipts) {
      try {
        const recipientPhone = receipt.recipient_id;
        const msgIds = receipt.message_ids || [];

        for (const msgId of msgIds) {
          await pool.query(
            `INSERT INTO whatsapp_message_delivery_status 
             (webhook_event_id, message_id, status, timestamp, phone_number_id, recipient_phone)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT DO NOTHING`,
            [
              webhookEventId,
              msgId,
              'read',
              receipt.timestamp || Date.now() / 1000,
              metadata.phone_number_id,
              recipientPhone
            ]
          );
        }

        console.log(`✅ [Read] Marked ${msgIds.length} messages as read`);
      } catch (err) {
        console.error(`❌ [Read] Error processing read receipt:`, err.message);
      }
    }
  }

  /**
   * Save outgoing message (called when we send a message via WhatsApp)
   */
  static async saveOutgoingMessage(params) {
    const {
      messageId,
      recipientPhone,
      messageBody,
      messageType = 'text',
      mediaUrl = null,
      mediaId = null,
      phoneNumberId = null,
      displayPhone = null
    } = params;

    try {
      const result = await pool.query(
        `INSERT INTO whatsapp_webhook_messages 
         (message_id, sender_phone, recipient_phone, message_body, message_type, 
          direction, metadata_phone_number_id, metadata_display_phone, media_url, media_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (message_id) DO NOTHING
         RETURNING id`,
        [
          messageId,
          displayPhone || phoneNumberId || 'system',
          recipientPhone,
          messageBody,
          messageType,
          'outgoing',
          phoneNumberId,
          displayPhone,
          mediaUrl,
          mediaId
        ]
      );

      if (result.rows.length > 0) {
        console.log(`✅ [Outgoing] Saved message ${messageId} to ${recipientPhone}`);
        return result.rows[0].id;
      }
      return null;
    } catch (err) {
      console.error('❌ [Outgoing] Error saving outgoing message:', err.message);
      throw err;
    }
  }

  /**
   * Save delivery status for outgoing message
   */
  static async saveDeliveryStatus(params) {
    const {
      messageId,
      status, // sent, delivered, read, failed
      recipientPhone,
      phoneNumberId = null,
      errorCode = null,
      errorMessage = null,
      timestamp = null
    } = params;

    try {
      await pool.query(
        `INSERT INTO whatsapp_message_delivery_status 
         (message_id, status, timestamp, phone_number_id, recipient_phone, error_code, error_message)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          messageId,
          status,
          timestamp || Math.floor(Date.now() / 1000),
          phoneNumberId,
          recipientPhone,
          errorCode,
          errorMessage
        ]
      );

      console.log(`✅ [Delivery] ${messageId}: ${status}`);
    } catch (err) {
      console.error('❌ [Delivery] Error saving delivery status:', err.message);
      throw err;
    }
  }

  /**
   * Get conversation history with a customer
   */
  static async getConversationHistory(phoneNumber, limit = 50) {
    try {
      const result = await pool.query(
        `SELECT * FROM whatsapp_webhook_messages 
         WHERE sender_phone = $1 OR recipient_phone = $1
         ORDER BY timestamp DESC, created_at DESC
         LIMIT $2`,
        [phoneNumber, limit]
      );
      return result.rows;
    } catch (err) {
      console.error('❌ Error fetching conversation history:', err.message);
      return [];
    }
  }

  /**
   * Get delivery status of a message
   */
  static async getMessageStatus(messageId) {
    try {
      const result = await pool.query(
        `SELECT * FROM whatsapp_message_delivery_status 
         WHERE message_id = $1
         ORDER BY created_at DESC
         LIMIT 1`,
        [messageId]
      );
      return result.rows[0] || null;
    } catch (err) {
      console.error('❌ Error fetching message status:', err.message);
      return null;
    }
  }

  /**
   * Log webhook event (for debugging)
   */
  static async logWebhookEvent(webhookEventId, status, details = null) {
    try {
      await pool.query(
        `INSERT INTO whatsapp_webhook_logs (webhook_event_id, event_type, status, details)
         SELECT id, event_type, $1, $2 FROM whatsapp_webhook_events WHERE id = $3`,
        [status, details, webhookEventId]
      );
    } catch (err) {
      console.error('❌ Error logging webhook event:', err.message);
    }
  }
}

module.exports = WhatsappWebhookService;
