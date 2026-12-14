const express = require('express');
const router = express.Router();
const WhatsappWebhookService = require('../services/whatsappWebhookService');

/**
 * GET /api/meta/webhook
 * Webhook verification endpoint (called by Meta when setting up webhook)
 * Meta sends: hub.mode=subscribe, hub.verify_token=TOKEN, hub.challenge=CHALLENGE
 * We respond with hub.challenge to verify ownership
 */
router.get('/webhook', (req, res) => {
  try {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    // Verify token from environment
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;

    console.log(`🔐 [Webhook] Verification attempt`);
    console.log(`   Mode: ${mode}`);
    console.log(`   Token match: ${token === verifyToken}`);

    if (!mode || !token || !challenge) {
      console.error('❌ [Webhook] Missing verification parameters');
      return res.status(400).json({ error: 'Missing parameters' });
    }

    if (mode !== 'subscribe') {
      console.error(`❌ [Webhook] Invalid mode: ${mode}`);
      return res.status(403).json({ error: 'Invalid mode' });
    }

    if (token !== verifyToken) {
      console.error('❌ [Webhook] Token verification failed');
      return res.status(403).json({ error: 'Token verification failed' });
    }

    console.log('✅ [Webhook] Verification successful - responding with challenge');
    res.status(200).send(challenge);
  } catch (err) {
    console.error('❌ [Webhook] Verification error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/meta/webhook
 * Receives webhook events from Meta WhatsApp API
 * Handles: messages, message_status, read_receipts, etc.
 */
router.post('/webhook', async (req, res) => {
  try {
    const webhook = req.body;

    console.log('\n📨 ═══════════════════════════════════════════════════════════');
    console.log('📨 [Webhook] Received POST request');
    console.log('📨 ═══════════════════════════════════════════════════════════\n');

    // Validate webhook structure
    if (!webhook.entry || !Array.isArray(webhook.entry)) {
      console.error('❌ [Webhook] Invalid webhook structure');
      return res.status(400).json({ error: 'Invalid webhook structure' });
    }

    // Log raw webhook (useful for debugging)
    console.log('📋 [Webhook] Raw payload:');
    console.log(JSON.stringify(webhook, null, 2));

    // Save webhook event to database
    const webhookEventId = await WhatsappWebhookService.saveWebhookEvent(webhook);

    // Log webhook event
    await WhatsappWebhookService.logWebhookEvent(webhookEventId, 'received', 'Webhook received from Meta');

    // Parse webhook asynchronously (don't wait for response)
    // This allows us to respond to Meta quickly (required for webhook reliability)
    setImmediate(async () => {
      try {
        await WhatsappWebhookService.parseWebhook(webhook, webhookEventId);
        await WhatsappWebhookService.logWebhookEvent(webhookEventId, 'success', 'Webhook processed successfully');
      } catch (err) {
        console.error(`❌ [Webhook] Processing failed for event ${webhookEventId}:`, err.message);
        await WhatsappWebhookService.logWebhookEvent(webhookEventId, 'failed', err.message);
      }
    });

    console.log('✅ [Webhook] Event saved and queued for processing');
    console.log('✅ [Webhook] Responding with 200 OK to Meta\n');

    // Respond immediately with 200 OK (Meta expects this within 30 seconds)
    res.status(200).json({ success: true, event_id: webhookEventId });
  } catch (err) {
    console.error('❌ [Webhook] Error handling webhook:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/meta/webhook/stats
 * Get webhook statistics (optional - for monitoring)
 */
router.get('/webhook/stats', async (req, res) => {
  try {
    const { pool } = require('../db');

    const stats = await pool.query(`
      SELECT 
        COUNT(*) as total_events,
        SUM(CASE WHEN processed = TRUE THEN 1 ELSE 0 END) as processed_events,
        SUM(CASE WHEN processed = FALSE THEN 1 ELSE 0 END) as pending_events,
        SUM(CASE WHEN error_message IS NOT NULL THEN 1 ELSE 0 END) as failed_events
      FROM whatsapp_webhook_events
    `);

    const messageStats = await pool.query(`
      SELECT 
        COUNT(*) as total_messages,
        SUM(CASE WHEN direction = 'incoming' THEN 1 ELSE 0 END) as incoming,
        SUM(CASE WHEN direction = 'outgoing' THEN 1 ELSE 0 END) as outgoing
      FROM whatsapp_webhook_messages
    `);

    const deliveryStats = await pool.query(`
      SELECT 
        status,
        COUNT(*) as count
      FROM whatsapp_message_delivery_status
      GROUP BY status
    `);

    res.json({
      webhook_events: stats.rows[0],
      messages: messageStats.rows[0],
      delivery_status: deliveryStats.rows
    });
  } catch (err) {
    console.error('❌ [Stats] Error fetching statistics:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/meta/webhook/messages/:phone
 * Get conversation history with a customer (optional - for support)
 */
router.get('/webhook/messages/:phone', async (req, res) => {
  try {
    const { phone } = req.params;
    const { limit = 50 } = req.query;

    if (!phone || phone.length < 10) {
      return res.status(400).json({ error: 'Invalid phone number' });
    }

    const messages = await WhatsappWebhookService.getConversationHistory(phone, Math.min(limit, 500));

    res.json({
      phone,
      count: messages.length,
      messages
    });
  } catch (err) {
    console.error('❌ [Messages] Error fetching messages:', err.message);
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/meta/webhook/message/:id/status
 * Get delivery status of a message (optional - for tracking)
 */
router.get('/webhook/message/:id/status', async (req, res) => {
  try {
    const { id } = req.params;

    const status = await WhatsappWebhookService.getMessageStatus(id);

    if (!status) {
      return res.status(404).json({ error: 'Message status not found' });
    }

    res.json(status);
  } catch (err) {
    console.error('❌ [Status] Error fetching status:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
