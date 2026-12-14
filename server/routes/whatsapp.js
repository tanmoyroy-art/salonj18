const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const WhatsAppService = require('../services/whatsappService');
const { authenticate, authorize } = require('../middleware/auth');

// ── Get WhatsApp Configuration (Admin only)
router.get('/config', authenticate, authorize('super_admin'), async (req, res) => {
  try {
    const config = await WhatsAppService.getConfig();
    if (!config) {
      return res.json({ 
        is_enabled: false,
        app_secret: '',
        verify_token: '',
        access_token: '',
        phone_number_id: '',
        cloud_api_version: 'v25.0'
      });
    }

    // Return full config (admin only - allow editing)
    res.json({
      is_enabled: config.is_enabled,
      app_secret: config.app_secret || '',
      verify_token: config.verify_token || '',
      access_token: config.access_token || '',
      phone_number_id: config.phone_number_id || '',
      cloud_api_version: config.cloud_api_version || 'v25.0',
      updated_at: config.updated_at
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Update WhatsApp Configuration (Admin only)
router.patch('/config', authenticate, authorize('super_admin'), async (req, res) => {
  try {
    const { app_secret, verify_token, access_token, phone_number_id, cloud_api_version, is_enabled } = req.body;

    const config = await WhatsAppService.saveConfig({
      app_secret,
      verify_token,
      access_token,
      phone_number_id,
      cloud_api_version,
      is_enabled,
      updated_by: req.user.id
    });

    if (!config) {
      return res.status(400).json({ error: 'Failed to save configuration - no data returned' });
    }

    res.json({
      message: 'Configuration saved successfully',
      is_enabled: config.is_enabled,
      phone_number_id: config.phone_number_id
    });
  } catch (err) {
    console.error('❌ [WhatsApp] PATCH /config error:', err);
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

// ── Test WhatsApp Connection (Admin only)
router.post('/test', authenticate, authorize('super_admin'), async (req, res) => {
  try {
    const result = await WhatsAppService.testConnection();
    
    if (result.success) {
      res.json({
        success: true,
        message: result.message,
        phone_number: result.phone_number
      });
    } else {
      res.status(400).json({
        success: false,
        error: result.error
      });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Send Bill with Message (Public - triggered after payment)
router.post('/send-bill', async (req, res) => {
  try {
    const { appointment_id } = req.body;

    if (!appointment_id) {
      return res.status(400).json({ error: 'appointment_id is required' });
    }

    // Get customer phone
    const apptResult = await pool.query(`
      SELECT c.phone as customer_phone
      FROM appointments a
      JOIN customers c ON a.customer_id = c.id
      WHERE a.id = $1
    `, [appointment_id]);

    if (!apptResult.rows.length) {
      return res.status(404).json({ error: 'Appointment not found' });
    }

    const customerPhone = apptResult.rows[0].customer_phone;

    // Send bill with message
    const result = await WhatsAppService.sendBillWithMessage(appointment_id, customerPhone);

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Get Message Logs (Admin only)
router.get('/messages/logs', authenticate, authorize('super_admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT wm.*, a.id as appointment_id, c.name as customer_name
      FROM whatsapp_messages wm
      JOIN appointments a ON wm.appointment_id = a.id
      JOIN customers c ON a.customer_id = c.id
      ORDER BY wm.created_at DESC
      LIMIT 50
    `);

    res.json(result.rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Webhook for WhatsApp incoming messages (optional for future)
router.post('/webhook', async (req, res) => {
  try {
    const { body } = req.body;

    // For now, just acknowledge
    console.log('📱 [WhatsApp] Webhook received:', body);

    res.json({ status: 'received' });
  } catch (err) {
    console.error('❌ [WhatsApp] Webhook error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
