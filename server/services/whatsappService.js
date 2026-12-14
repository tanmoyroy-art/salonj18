const axios = require('axios');
const { pool } = require('../db');
const PDFDocument = require('pdfkit');

/**
 * WhatsApp Service - Handles all WhatsApp integration
 */

class WhatsAppService {
  /**
   * Get WhatsApp configuration from database
   */
  static async getConfig() {
    try {
      const result = await pool.query('SELECT * FROM whatsapp_config LIMIT 1');
      return result.rows[0] || null;
    } catch (err) {
      console.error('❌ [WhatsApp] Get config error:', err.message);
      return null;
    }
  }

  /**
   * Check if WhatsApp is enabled
   */
  static async isEnabled() {
    const config = await this.getConfig();
    return config && config.is_enabled && config.access_token;
  }

  /**
   * Test WhatsApp connection
   */
  static async testConnection() {
    try {
      const config = await this.getConfig();
      if (!config) {
        return { success: false, error: 'No configuration found' };
      }

      if (!config.access_token) {
        return { success: false, error: 'Access token not configured' };
      }

      console.log(`🧪 [WhatsApp] Testing connection with:
        - API: https://graph.facebook.com/${config.cloud_api_version}
        - Phone ID: ${config.phone_number_id}
        - Token length: ${config.access_token?.length || 0}`);

      // Test by getting phone number info using correct WhatsApp Business API endpoint
      const response = await axios.get(
        `https://graph.facebook.com/${config.cloud_api_version}/${config.phone_number_id}`,
        {
          params: { access_token: config.access_token }
        }
      );

      if (response.status === 200) {
        console.log('✅ [WhatsApp] Phone info received:', response.data);
        return {
          success: true,
          message: 'Connection successful',
          phone_number: response.data.display_phone_number || response.data.phone_number_id
        };
      }
    } catch (err) {
      console.error('❌ [WhatsApp] Test connection error:');
      console.error('  Status:', err.response?.status);
      console.error('  Error:', err.response?.data?.error || err.message);
      
      return {
        success: false,
        error: err.response?.data?.error?.message || err.message,
        details: err.response?.data?.error || null
      };
    }
  }

  /**
   * Save WhatsApp configuration
   */
  static async saveConfig(configData) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let { app_secret, verify_token, access_token, phone_number_id, cloud_api_version, is_enabled, updated_by } = configData;

      // Trim whitespace from sensitive fields
      access_token = access_token?.trim();
      app_secret = app_secret?.trim();
      verify_token = verify_token?.trim();
      phone_number_id = phone_number_id?.trim();
      cloud_api_version = cloud_api_version?.trim();

      // Try UPDATE first, if no rows affected then INSERT
      const updateResult = await client.query(
        `UPDATE whatsapp_config 
         SET app_secret=$1, verify_token=$2, access_token=$3, 
             phone_number_id=$4, cloud_api_version=$5, is_enabled=$6,
             updated_by=$7, updated_at=NOW()
         RETURNING *`,
        [app_secret, verify_token, access_token, phone_number_id, cloud_api_version, is_enabled, updated_by]
      );

      let result = updateResult;
      
      // If UPDATE didn't update anything (no rows), INSERT instead
      if (updateResult.rows.length === 0) {
        console.log('⚠️ [WhatsApp] No existing config found, inserting new one');
        result = await client.query(
          `INSERT INTO whatsapp_config 
           (app_secret, verify_token, access_token, phone_number_id, cloud_api_version, is_enabled, updated_by, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
           RETURNING *`,
          [app_secret, verify_token, access_token, phone_number_id, cloud_api_version, is_enabled, updated_by]
        );
      }

      await client.query('COMMIT');
      console.log('✅ [WhatsApp] Config saved successfully');
      
      if (result.rows.length === 0) {
        console.error('❌ [WhatsApp] Neither UPDATE nor INSERT returned rows');
        return null;
      }
      
      return result.rows[0];
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('❌ [WhatsApp] Save config error:', err.message);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Get message template
   */
  static async getMessageTemplate(templateName = 'payment_confirmation') {
    try {
      const result = await pool.query(
        'SELECT template_text, template_variables FROM whatsapp_message_templates WHERE name=$1 AND is_active=TRUE LIMIT 1',
        [templateName]
      );
      return result.rows[0] || null;
    } catch (err) {
      console.error('❌ [WhatsApp] Get template error:', err.message);
      return null;
    }
  }

  /**
   * Format message with variables
   */
  static formatMessage(templateText, variables) {
    let message = templateText;
    Object.keys(variables).forEach(key => {
      const regex = new RegExp(`{{${key}}}`, 'g');
      message = message.replace(regex, variables[key]);
    });
    return message;
  }

  /**
   * Generate bill PDF as buffer
   */
  static async generateBillPDF(appointmentId) {
  try {
    const appt = await pool.query(`
      SELECT a.*,
        c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
        spec.name as specialist_name,
        jsonb_agg(
          jsonb_build_object('service_id', s.id, 'service_name', s.name, 'price', aps.price)
          ORDER BY aps.id
        ) FILTER (WHERE aps.id IS NOT NULL) as services
      FROM appointments a
      JOIN customers c ON a.customer_id = c.id
      LEFT JOIN specialists spec ON a.specialist_id = spec.id
      LEFT JOIN appointment_services aps ON a.id = aps.appointment_id
      LEFT JOIN services s ON aps.service_id = s.id
      WHERE a.id = $1
      GROUP BY a.id, c.name, c.phone, c.email, spec.name
    `, [appointmentId]);

    if (!appt.rows.length) {
      throw new Error('Appointment not found');
    }

    const appointment = appt.rows[0];
    const PDFDocument = require('pdfkit');
    const path = require('path');
    const fs = require('fs');

    const doc = new PDFDocument({ size: 'A4', margin: 45, autoFirstPage: true });

    const chunks = [];
    return new Promise((resolve, reject) => {
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      // Palette matching the redesigned bill
      const primaryPink = '#B81D6C';
      const accentPink = '#F059A8';
      const softPinkBg = '#FFF5FA';
      const totalPinkBg = '#FFF0F7';
      const zebraPinkBg = '#FFFAFD';
      const borderPink = '#F3D5E6';
      const rowBorderPink = '#F5DCE9';
      const darkText = '#261B22';
      const subtitleText = '#6D4C60';
      const summaryLabelText = '#5A3E4F';
      const footerText = '#64748B';

      const leftEdge = 45;
      const rightEdge = 550;
      const contentWidth = rightEdge - leftEdge; // 505pt

      // ═══════════════════════════════════════════════════════════════
      // 1. MASTHEAD (LOGO + BRAND + BILL BADGE)
      // ═══════════════════════════════════════════════════════════════
      let y = 45;
      const logoPath = path.join(__dirname, '..', 'assets', 'logo2.png');

      let textStartX = leftEdge;
      if (fs.existsSync(logoPath)) {
        doc.image(logoPath, leftEdge, y, { width: 58 });
        textStartX = leftEdge + 70;
      }

      doc.font('Times-Bold').fontSize(17).fillColor(primaryPink)
        .text('J Eighteen Beauty Salon Academy', textStartX, y + 4, { lineBreak: false });

      doc.font('Times-Italic').fontSize(10.5).fillColor(subtitleText)
        .text('Professional Salon Services', textStartX, y + 26, { lineBreak: false });

      // Right Bill Badge with left accent bar
      const badgeX = 415;
      doc.moveTo(badgeX, y).lineTo(badgeX, y + 44).strokeColor(accentPink).lineWidth(2.5).stroke();

      doc.font('Times-Bold').fontSize(9.5).fillColor(primaryPink)
        .text('BILL', badgeX + 12, y + 2, { width: rightEdge - (badgeX + 12), align: 'right', lineBreak: false });

      doc.font('Times-Bold').fontSize(15).fillColor(darkText)
        .text(`BILL NO. #${appointmentId}`, badgeX + 12, y + 18, { width: rightEdge - (badgeX + 12), align: 'right', lineBreak: false });

      y += 58;
      doc.moveTo(leftEdge, y).lineTo(rightEdge, y).strokeColor(accentPink).lineWidth(1.5).stroke();

      // ═══════════════════════════════════════════════════════════════
      // 2. METADATA TABLE (DATE, TIME, CUSTOMER, PHONE, SPECIALIST)
      // ═══════════════════════════════════════════════════════════════
      y += 18;
      const apptDate = new Date(appointment.appointment_date);
      const metaHeaders = ['DATE', 'TIME', 'CUSTOMER', 'PHONE', 'SPECIALIST'];
      const metaValues = [
        apptDate.toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }),
        apptDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
        appointment.customer_name || 'N/A',
        appointment.customer_phone || 'N/A',
        appointment.specialist_name || 'N/A'
      ];
      const metaColWidths = [105, 75, 130, 95, 100]; // sum = 505

      const metaHeaderH = 22;
      const metaValueH = 26;

      let colX = leftEdge;
      for (let i = 0; i < metaHeaders.length; i++) {
        const w = metaColWidths[i];
        doc.rect(colX, y, w, metaHeaderH).fillAndStroke(softPinkBg, borderPink);
        doc.font('Times-Bold').fontSize(8.5).fillColor('#9E185D')
          .text(metaHeaders[i], colX + 7, y + 7, { width: w - 14, lineBreak: false });
        colX += w;
      }

      y += metaHeaderH;

      colX = leftEdge;
      for (let i = 0; i < metaValues.length; i++) {
        const w = metaColWidths[i];
        doc.rect(colX, y, w, metaValueH).fillAndStroke('#FFFFFF', borderPink);
        doc.font('Times-Roman').fontSize(9.5).fillColor(darkText)
          .text(String(metaValues[i]), colX + 7, y + 8, { width: w - 14, lineBreak: false });
        colX += w;
      }

      // ═══════════════════════════════════════════════════════════════
      // 3. SERVICE DETAILS SECTION & TABLE
      // ═══════════════════════════════════════════════════════════════
      y += metaValueH + 20;

      doc.font('Times-Bold').fontSize(13).fillColor(primaryPink)
        .text('Service Details', leftEdge, y, { lineBreak: false });

      y += 19;
      doc.moveTo(leftEdge, y - 3).lineTo(rightEdge, y - 3).strokeColor(borderPink).lineWidth(1).stroke();

      const descColX = leftEdge;
      const descColW = 285;
      const qtyColX = leftEdge + descColW;
      const qtyColW = 50;
      const rateColX = qtyColX + qtyColW;
      const rateColW = 85;
      const amtColX = rateColX + rateColW;
      const amtColW = 85; // total 505

      const srvHeaderH = 25;
      doc.rect(leftEdge, y, contentWidth, srvHeaderH).fillAndStroke(primaryPink, primaryPink);

      doc.font('Times-Bold').fontSize(10).fillColor('#FFFFFF');
      doc.text('Description', descColX + 10, y + 7.5, { width: descColW - 14, align: 'left', lineBreak: false });
      doc.text('Qty', qtyColX, y + 7.5, { width: qtyColW, align: 'center', lineBreak: false });
      doc.text('Rate', rateColX, y + 7.5, { width: rateColW - 10, align: 'right', lineBreak: false });
      doc.text('Amount', amtColX, y + 7.5, { width: amtColW - 10, align: 'right', lineBreak: false });

      y += srvHeaderH;

      let totalServices = 0;
      const servicesList = Array.isArray(appointment.services) ? appointment.services : [];
      const maxTableBottomY = 560; // leaves clean room for summary + payment note + footer on 1 page

      servicesList.forEach((service, idx) => {
        if (y + 22 > maxTableBottomY) return;

        const qty = parseInt(service.qty || 1, 10) || 1;
        const rate = parseFloat(service.price || 0);
        const amount = rate * qty;
        totalServices += amount;

        const rowH = 22;
        const rowBg = idx % 2 === 1 ? zebraPinkBg : '#FFFFFF';

        doc.rect(leftEdge, y, contentWidth, rowH).fill(rowBg);
        doc.moveTo(leftEdge, y + rowH).lineTo(rightEdge, y + rowH)
          .strokeColor(rowBorderPink).lineWidth(0.8).stroke();

        doc.font('Times-Roman').fontSize(9.5).fillColor(darkText);
        doc.text(service.service_name || '', descColX + 10, y + 6.5, { width: descColW - 16, align: 'left', lineBreak: false });
        doc.text(String(qty), qtyColX, y + 6.5, { width: qtyColW, align: 'center', lineBreak: false });
        doc.text(rate.toLocaleString('en-IN'), rateColX, y + 6.5, { width: rateColW - 10, align: 'right', lineBreak: false });
        doc.text(amount.toLocaleString('en-IN'), amtColX, y + 6.5, { width: amtColW - 10, align: 'right', lineBreak: false });

        y += rowH;
      });

      // ═══════════════════════════════════════════════════════════════
      // 4. SUMMARY TABLE & PAYMENT INFO
      // ═══════════════════════════════════════════════════════════════
      y += 14;

      const totalDiscount = parseFloat(appointment.membership_discount || 0);
      const membershipCost = parseFloat(appointment.membership_cost || 0);
      const baseTotal = appointment.total_amount !== undefined && appointment.total_amount !== null
        ? parseFloat(appointment.total_amount)
        : totalServices;
      
      // Net payable = services with discount + membership
      const netPayable = Math.max(0, baseTotal);

      const summaryRows = [
        {
          label: 'Subtotal',
          value: totalServices.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          type: 'normal'
        }
      ];

      // Add membership line if applicable
      if (membershipCost > 0) {
        summaryRows.push({
          label: 'Membership',
          value: `+${membershipCost.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          type: 'normal'
        });
      }

      if (totalDiscount > 0) {
        summaryRows.push({
          label: 'Discount (Services)',
          value: `-${totalDiscount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          type: 'normal'
        });
      }

      summaryRows.push({
        label: 'AMOUNT DUE',
        value: netPayable.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        type: 'total'
      });

      if (appointment.payment_status === 'paid') {
        const amountPaid = appointment.amount_paid !== undefined && appointment.amount_paid !== null
          ? parseFloat(appointment.amount_paid)
          : netPayable;

        summaryRows.push({
          label: 'PAID',
          value: amountPaid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
          type: 'paid'
        });
      }

      const sumRowH = 24;
      const sumValColW = 140;
      const sumLabelColW = contentWidth - sumValColW;

      summaryRows.forEach((row) => {
        if (row.type === 'normal') {
          doc.rect(leftEdge, y, sumLabelColW, sumRowH).fillAndStroke(zebraPinkBg, borderPink);
          doc.rect(leftEdge + sumLabelColW, y, sumValColW, sumRowH).fillAndStroke('#FFFFFF', borderPink);

          doc.font('Times-Roman').fontSize(9.5).fillColor(summaryLabelText)
            .text(row.label, leftEdge + 12, y + 7, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
          doc.font('Times-Roman').fontSize(9.5).fillColor(darkText)
            .text(row.value, leftEdge + sumLabelColW, y + 7, { width: sumValColW - 12, align: 'right', lineBreak: false });
        } else if (row.type === 'total') {
          doc.rect(leftEdge, y, contentWidth, sumRowH).fillAndStroke(totalPinkBg, accentPink);

          doc.font('Times-Bold').fontSize(10.5).fillColor('#9E185D')
            .text(row.label, leftEdge + 12, y + 6.5, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
          doc.font('Times-Bold').fontSize(10.5).fillColor('#9E185D')
            .text(row.value, leftEdge + sumLabelColW, y + 6.5, { width: sumValColW - 12, align: 'right', lineBreak: false });
        } else if (row.type === 'paid') {
          doc.rect(leftEdge, y, contentWidth, sumRowH).fillAndStroke(primaryPink, primaryPink);

          doc.font('Times-Bold').fontSize(10.5).fillColor('#FFFFFF')
            .text(row.label, leftEdge + 12, y + 6.5, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
          doc.font('Times-Bold').fontSize(10.5).fillColor('#FFFFFF')
            .text(row.value, leftEdge + sumLabelColW, y + 6.5, { width: sumValColW - 12, align: 'right', lineBreak: false });
        }

        y += sumRowH;
      });

      // Payment status / method / partial / pending line
      y += 10;
      const maxPaymentY = 710;

      if (appointment.payment_status === 'paid' && appointment.payment_method && y <= maxPaymentY) {
        const cashAmt = parseFloat(appointment.cash_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 });
        const upiAmt = parseFloat(appointment.upi_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 });
        const paymentMethodText = appointment.payment_method === 'cash+upi'
          ? `Cash+UPI (Cash: ${cashAmt} + UPI: ${upiAmt})`
          : appointment.payment_method.toUpperCase();

        doc.font('Times-Roman').fontSize(9).fillColor(summaryLabelText)
          .text(`Payment Method: ${paymentMethodText}`, leftEdge, y, { width: contentWidth, align: 'left', lineBreak: false });
        y += 14;

        if ((appointment.payment_method === 'upi' || appointment.payment_method === 'cash+upi') && appointment.upi_utr && y <= maxPaymentY) {
          doc.font('Times-Roman').fontSize(8.5).fillColor(footerText)
            .text(`UTR: ${appointment.upi_utr}`, leftEdge, y, { width: contentWidth, align: 'left', lineBreak: false });
          y += 14;
        }
      } else if (appointment.payment_status === 'partial' && y <= maxPaymentY) {
        const amountPaid = parseFloat(appointment.amount_paid || 0);
        const outstanding = Math.max(0, netPayable - amountPaid);

        doc.font('Times-Bold').fontSize(9.5).fillColor('#B45309')
          .text(
            `Partial Payment — Paid: ${amountPaid.toLocaleString('en-IN', { minimumFractionDigits: 2 })} | Outstanding: ${outstanding.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`,
            leftEdge, y, { width: contentWidth, align: 'left', lineBreak: false }
          );
        y += 14;
      } else if (appointment.payment_status !== 'paid' && y <= maxPaymentY) {
        doc.font('Times-Bold').fontSize(9.5).fillColor('#B91C1C')
          .text('PENDING PAYMENT', leftEdge, y, { width: contentWidth, align: 'left', lineBreak: false });
        y += 14;
      }

      // ═══════════════════════════════════════════════════════════════
      // 5. THANK YOU NOTE & PAGE FOOTER (SAFE SINGLE-PAGE POSITION)
      // ═══════════════════════════════════════════════════════════════
      const thankYouY = Math.min(y + 12, 738);
      doc.font('Times-Italic').fontSize(11).fillColor('#9E185D')
        .text('Thank you for your business!', leftEdge, thankYouY, {
          width: contentWidth,
          align: 'center',
          lineBreak: false
        });

      const footerY = 772;
      doc.moveTo(leftEdge, footerY - 8).lineTo(rightEdge, footerY - 8)
        .strokeColor(borderPink).lineWidth(1).stroke();

      doc.font('Times-Roman').fontSize(8.5).fillColor(footerText)
        .text(`Bill generated on ${new Date().toLocaleString('en-IN')}`, leftEdge, footerY, {
          width: 350,
          align: 'left',
          lineBreak: false
        });

      doc.font('Times-Roman').fontSize(8.5).fillColor(footerText)
        .text('Page 1 of 1', leftEdge, footerY, {
          width: contentWidth,
          align: 'right',
          lineBreak: false
        });

      doc.end();
    });
  } catch (err) {
    console.error('❌ [WhatsApp] Bill generation error:', err.message);
    throw err;
  }
}

  /**
   * Send message via WhatsApp Cloud API with optional PDF attachment
   */
  static async sendMessage(toPhoneNumber, messageText, billBuffer = null, billFileName = null) {
    try {
      const config = await this.getConfig();

      if (!config || !config.is_enabled) {
        throw new Error('WhatsApp is not enabled');
      }

      if (!config.access_token) {
        throw new Error('WhatsApp access token not configured');
      }

      // Normalize phone number (remove non-digits, add country code if needed)
      let phoneNumber = toPhoneNumber.replace(/\D/g, '');
      if (phoneNumber.length === 10) {
        phoneNumber = '91' + phoneNumber; // India country code
      }

      const url = `https://graph.facebook.com/${config.cloud_api_version}/${config.phone_number_id}/messages`;

      // First send the text message
      const textPayload = {
        messaging_product: 'whatsapp',
        to: phoneNumber,
        type: 'text',
        text: { body: messageText }
      };

      console.log(`📱 [WhatsApp] Sending text message to ${phoneNumber}...`);

      const textResponse = await axios.post(url, textPayload, {
        headers: {
          'Authorization': `Bearer ${config.access_token}`,
          'Content-Type': 'application/json'
        }
      });

      const messageId = textResponse.data.messages[0].id;
      console.log(`✅ [WhatsApp] Text message sent. ID: ${messageId}`);

      // Then send PDF if available
      if (billBuffer && billBuffer.length > 0) {
        console.log(`📄 [WhatsApp] Processing PDF attachment (${billBuffer.length} bytes)...`);
        
        try {
          // Try S3 upload first if configured
          const S3Service = require('./s3Service');
          let pdfUrl = null;

          if (process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID) {
            console.log('📤 [S3] Attempting S3 upload...');
            console.log(`    Bucket: ${process.env.AWS_S3_BUCKET}`);
            console.log(`    Region: ${process.env.AWS_REGION}`);
            console.log(`    Access Key ID: ${process.env.AWS_ACCESS_KEY_ID?.substring(0, 10)}...`);
            pdfUrl = await S3Service.uploadPDF(billBuffer, billFileName || `Invoice_${Date.now()}.pdf`);
          } else {
            console.log('⚠️ [S3] Not configured:', {
              bucket: !!process.env.AWS_S3_BUCKET,
              accessKey: !!process.env.AWS_ACCESS_KEY_ID
            });
          }

          // If S3 URL available, send via URL
          if (pdfUrl) {
            console.log(`📄 [WhatsApp] Sending PDF via S3 URL: ${pdfUrl}`);
            
            const pdfPayload = {
              messaging_product: 'whatsapp',
              to: phoneNumber,
              type: 'document',
              document: {
                link: pdfUrl,
                filename: billFileName || `Invoice_${Date.now()}.pdf`
              }
            };

            console.log(`📄 [WhatsApp] PDF Payload:`, JSON.stringify(pdfPayload, null, 2));

            const pdfResponse = await axios.post(url, pdfPayload, {
              headers: {
                'Authorization': `Bearer ${config.access_token}`,
                'Content-Type': 'application/json'
              },
              timeout: 30000
            });

            console.log(`✅ [WhatsApp] PDF sent via S3 URL. ID: ${pdfResponse.data.messages[0].id}`);
            
            return {
              success: true,
              message_id: messageId,
              pdf_id: pdfResponse.data.messages[0].id,
              pdf_url: pdfUrl,
              status: 'sent'
            };
          } else {
            // Fallback to form-data upload if S3 not configured
            console.log(`📄 [WhatsApp] S3 not configured, sending PDF via form-data...`);
            
            const FormData = require('form-data');
            const Readable = require('stream').Readable;
            const form = new FormData();
            
            // Convert buffer to stream
            const stream = new Readable();
            stream.push(billBuffer);
            stream.push(null);
            
            form.append('messaging_product', 'whatsapp');
            form.append('to', phoneNumber);
            form.append('type', 'document');
            form.append('document', stream, { 
              filename: billFileName || `Invoice_${Date.now()}.pdf`,
              contentType: 'application/pdf'
            });

            const pdfResponse = await axios.post(url, form, {
              headers: {
                'Authorization': `Bearer ${config.access_token}`,
                ...form.getHeaders()
              },
              timeout: 30000,
              maxContentLength: Infinity,
              maxBodyLength: Infinity
            });

            console.log(`✅ [WhatsApp] PDF sent via form-data. ID: ${pdfResponse.data.messages[0].id}`);
            
            return {
              success: true,
              message_id: messageId,
              pdf_id: pdfResponse.data.messages[0].id,
              status: 'sent'
            };
          }
        } catch (pdfErr) {
          console.warn(`⚠️ [WhatsApp] PDF send failed (non-blocking):`, pdfErr.response?.data?.error || pdfErr.message);
          // Don't fail the whole request if PDF fails
          return {
            success: true,
            message_id: messageId,
            status: 'sent',
            pdf_error: pdfErr.response?.data?.error?.message || pdfErr.message
          };
        }
      }

      return {
        success: true,
        message_id: messageId,
        status: 'sent'
      };
    } catch (err) {
      console.error('❌ [WhatsApp] Send message error:', err.response?.data || err.message);
      return {
        success: false,
        error: err.response?.data?.error?.message || err.message,
        status: 'failed'
      };
    }
  }

  /**
   * Send notification to admin about new booking
   */
  static async sendAdminNotification(appointmentData) {
    try {
      const adminNumber = process.env.ADMIN_WHATSAPP_NUMBER;
      
      if (!adminNumber) {
        console.log('⚠️ [WhatsApp] Admin WhatsApp number not configured, skipping notification');
        return { success: true, skipped: true, reason: 'Admin number not configured' };
      }

      const isEnabled = await this.isEnabled();
      if (!isEnabled) {
        console.log('⚠️ [WhatsApp] WhatsApp is not enabled, skipping admin notification');
        return { success: true, skipped: true, reason: 'WhatsApp not enabled' };
      }

      // Format appointment details for notification
      const appointmentDate = new Date(appointmentData.appointment_date);
      const dateStr = appointmentDate.toLocaleDateString('en-IN', { 
        day: '2-digit', 
        month: 'short', 
        year: 'numeric' 
      });
      const timeStr = appointmentDate.toLocaleTimeString('en-IN', { 
        hour: '2-digit', 
        minute: '2-digit', 
        hour12: true 
      });

      // Build services list
      let servicesList = 'N/A';
      if (appointmentData.services && appointmentData.services.length > 0) {
        servicesList = appointmentData.services
          .map(s => `• ${s.name} - ₹${parseFloat(s.price).toLocaleString('en-IN')}`)
          .join('\n   ');
      }

      // Format message
      const messageText = `📱 NEW APPOINTMENT BOOKING 📱

👤 Customer: ${appointmentData.customer_name}
📞 Phone: ${appointmentData.customer_phone}
📅 Date: ${dateStr}
⏰ Time: ${timeStr}
💇 Services:
   ${servicesList}
${appointmentData.membership_cost > 0 ? `💳 Membership: +₹${parseFloat(appointmentData.membership_cost).toLocaleString('en-IN')}\n` : ''}${appointmentData.total_discount > 0 ? `💰 Discount: -₹${parseFloat(appointmentData.total_discount).toFixed(2)}\n` : ''}
💰 Total Amount: ₹${parseFloat(appointmentData.payable).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
🎫 Booking ID: #${appointmentData.appointment_id}

(Automated notification)`;

      console.log(`📱 [WhatsApp] Sending admin notification to ${adminNumber}...`);

      // Send message
      const result = await this.sendMessage(adminNumber, messageText);

      if (result.success) {
        console.log(`✅ [WhatsApp] Admin notification sent successfully. Message ID: ${result.message_id}`);
        return {
          success: true,
          message_id: result.message_id,
          status: 'sent'
        };
      } else {
        console.warn(`⚠️ [WhatsApp] Admin notification failed:`, result.error);
        return {
          success: false,
          error: result.error,
          status: 'failed'
        };
      }
    } catch (err) {
      console.error('❌ [WhatsApp] Send admin notification error:', err.message);
      return {
        success: false,
        error: err.message,
        status: 'failed'
      };
    }
  }

  /**
   * Send bill with message
   */
  static async sendBillWithMessage(appointmentId, customerPhone) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      // Check if WhatsApp is enabled
      const isEnabled = await this.isEnabled();
      if (!isEnabled) {
        console.log('⚠️ [WhatsApp] Not enabled, skipping message');
        return { success: false, skipped: true, reason: 'WhatsApp not enabled' };
      }

      // Get appointment data
      const apptResult = await client.query(
        `SELECT c.name as customer_name, a.amount_paid, 
                a.appointment_date, 
                STRING_AGG(s.name, ', ') as services_list,
                a.id
         FROM appointments a
         JOIN customers c ON a.customer_id = c.id
         LEFT JOIN appointment_services aps ON a.id = aps.appointment_id
         LEFT JOIN services s ON aps.service_id = s.id
         WHERE a.id = $1
         GROUP BY a.id, c.name, a.amount_paid, a.appointment_date`,
        [appointmentId]
      );

      if (!apptResult.rows.length) {
        throw new Error('Appointment not found');
      }

      const appointment = apptResult.rows[0];

      // Try to get message template, but it's optional now
      let messageText = null;
      const template = await this.getMessageTemplate('payment_confirmation');
      if (template) {
        const appointmentDate = new Date(appointment.appointment_date);
        const messageVariables = {
          customer_name: appointment.customer_name,
          amount_paid: appointment.amount_paid.toLocaleString('en-IN'),
          appointment_date: appointmentDate.toLocaleDateString('en-IN'),
          appointment_time: appointmentDate.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
          services_list: appointment.services_list || 'Services',
          appointment_id: appointment.id
        };
        messageText = this.formatMessage(template.template_text, messageVariables);
      } else {
        // Use default message if no template
        messageText = `Hi ${appointment.customer_name},\n\nYour appointment payment of ₹${appointment.amount_paid.toLocaleString('en-IN')} has been confirmed.\n\nPlease find the invoice attached.\n\nThank you!`;
      }

      // Generate bill PDF
      let billBuffer = null;
      try {
        billBuffer = await this.generateBillPDF(appointmentId);
        console.log('✅ [WhatsApp] Bill PDF generated');
      } catch (err) {
        console.warn('⚠️ [WhatsApp] Bill generation failed:', err.message);
        // Continue without PDF - send just the message
      }

      // Send message with or without PDF
      const sendResult = await this.sendMessage(customerPhone, messageText, billBuffer, `Invoice_${appointmentId}_${Date.now()}.pdf`);

      // Log message in database
      if (sendResult.success) {
        await client.query(
          `INSERT INTO whatsapp_messages 
           (appointment_id, customer_phone, message_type, status, whatsapp_message_id, sent_at)
           VALUES ($1, $2, 'payment_bill', 'sent', $3, NOW())`,
          [appointmentId, customerPhone, sendResult.message_id]
        );
      } else {
        await client.query(
          `INSERT INTO whatsapp_messages 
           (appointment_id, customer_phone, message_type, status, error_message)
           VALUES ($1, $2, 'payment_bill', 'failed', $3)`,
          [appointmentId, customerPhone, sendResult.error]
        );
      }

      await client.query('COMMIT');

      return sendResult;
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('❌ [WhatsApp] Send bill with message error:', err.message);
      
      // Log error in database
      try {
        await pool.query(
          `INSERT INTO whatsapp_messages 
           (appointment_id, customer_phone, message_type, status, error_message)
           VALUES ($1, $2, 'payment_bill', 'failed', $3)`,
          [appointmentId, customerPhone, err.message]
        );
      } catch (logErr) {
        console.error('❌ [WhatsApp] Failed to log error:', logErr.message);
      }

      return {
        success: false,
        error: err.message,
        status: 'failed'
      };
    } finally {
      client.release();
    }
  }
}

module.exports = WhatsAppService;
