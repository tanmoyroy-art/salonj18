const express = require('express');
const router = express.Router();
const { pool } = require('../db');
const { authenticate, authorize } = require('../middleware/auth');
const { awardPointsAfterPayment, redeemPoints } = require('./loyalty');
const { awardFirstVisitCashback, redeemCashback } = require('./cashback');
const { getActiveOffer } = require('./offers');
const { createGoogleCalendarEvent, deleteGoogleCalendarEvent, markGoogleCalendarEventCompleted } = require('../utils/googleCalendar');

// Get appointments
router.get('/', authenticate, async (req, res) => {
  try {
    const { date, status, customer_id } = req.query;
    let query = `
      SELECT a.*,
        c.name as customer_name, c.phone as customer_phone,
        spec.name as specialist_name,
        mp.name as membership_plan_name,
        mp.tier as membership_tier,
        mp.discount_percent as membership_discount_percent,
        COALESCE(cp.total_points, 0) as customer_points,
        o.name as offer_name,
        o.discount_percent as offer_discount_percent,
        jsonb_agg(
          jsonb_build_object('service_id', s.id, 'service_name', s.name, 'price', aps.price, 'status', aps.status)
          ORDER BY aps.id
        ) FILTER (WHERE aps.id IS NOT NULL) as services
      FROM appointments a
      JOIN customers c ON a.customer_id = c.id
      LEFT JOIN specialists spec ON a.specialist_id = spec.id
      LEFT JOIN appointment_services aps ON a.id = aps.appointment_id
      LEFT JOIN services s ON aps.service_id = s.id
      LEFT JOIN customer_memberships cm ON a.membership_id = cm.id
      LEFT JOIN membership_plans mp ON cm.plan_id = mp.id
      LEFT JOIN customer_points cp ON c.id = cp.customer_id
      LEFT JOIN offers o ON a.offer_id = o.id
      WHERE 1=1
    `;
    const params = [];
    if (date)        { params.push(date);        query += ` AND DATE(a.appointment_date) = $${params.length}`; }
    if (status)      { params.push(status);      query += ` AND a.status = $${params.length}`; }
    if (customer_id) { params.push(customer_id); query += ` AND a.customer_id = $${params.length}`; }

    query += ' GROUP BY a.id, c.name, c.phone, spec.name, mp.name, mp.tier, mp.discount_percent, cp.total_points, o.name, o.discount_percent ORDER BY a.appointment_date DESC';
    const result = await pool.query(query, params);
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get today's appointments (PUBLIC - for TodaysAppointments page)
router.get('/today', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        a.id,
        a.customer_id,
        a.appointment_date,
        a.total_amount,
        a.membership_cost,
        COALESCE(SUM(aps.price), 0) as services_total,
        -- Calculate membership discount dynamically and round to 2 decimals
        ROUND(
          CASE 
            -- If appointment has membership_cost (new booking with membership), use it
            WHEN a.membership_cost > 0 THEN a.membership_discount
            -- If customer has active membership, apply discount on services only
            WHEN cm.id IS NOT NULL THEN ROUND((COALESCE(SUM(aps.price), 0) * mp.discount_percent / 100)::NUMERIC, 2)
            ELSE 0
          END::NUMERIC, 2
        ) as total_discount,
        ROUND(
          (COALESCE(SUM(aps.price), 0) - 
            CASE 
              WHEN a.membership_cost > 0 THEN a.membership_discount
              WHEN cm.id IS NOT NULL THEN ROUND((COALESCE(SUM(aps.price), 0) * mp.discount_percent / 100)::NUMERIC, 2)
              ELSE 0
            END +
            a.membership_cost
          )::NUMERIC, 2
        ) as net_payable,
        a.amount_paid,
        a.payment_status,
        a.payment_method,
        a.cash_amount,
        a.upi_amount,
        a.upi_utr,
        c.name as customer_name,
        c.phone as customer_phone,
        c.email as customer_email,
        jsonb_agg(
          jsonb_build_object('id', s.id, 'name', s.name, 'price', aps.price)
          ORDER BY aps.id
        ) FILTER (WHERE aps.id IS NOT NULL) as services
      FROM appointments a
      JOIN customers c ON a.customer_id = c.id
      LEFT JOIN appointment_services aps ON a.id = aps.appointment_id
      LEFT JOIN services s ON aps.service_id = s.id
      -- Join with active membership to get discount (only for existing members, not new purchases)
      LEFT JOIN customer_memberships cm ON a.customer_id = cm.customer_id 
        AND a.membership_cost = 0
        AND cm.status = 'active' 
        AND CURRENT_DATE BETWEEN cm.start_date AND cm.end_date
      LEFT JOIN membership_plans mp ON cm.plan_id = mp.id
      WHERE DATE(a.appointment_date) = CURRENT_DATE
      GROUP BY a.id, c.name, c.phone, c.email, mp.discount_percent, a.membership_discount, a.membership_cost, cm.id
      ORDER BY a.appointment_date ASC
    `);
    res.json(result.rows);
  } catch (err) { 
    res.status(500).json({ error: err.message }); 
  }
});

// Create appointment — auto membership discount
router.post('/', authenticate, authorize('super_admin', 'receptionist'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { customer_id, specialist_id, appointment_date, services, notes } = req.body;

    let totalAmount = 0;
    const serviceRows = [];
    if (services && services.length > 0) {
      for (const svc of services) {
        const s = await client.query('SELECT * FROM services WHERE id = $1', [svc.service_id]);
        if (s.rows.length) { totalAmount += parseFloat(s.rows[0].price); serviceRows.push(s.rows[0]); }
      }
    }

    let membershipDiscount = 0;
    let membershipId = null;
    let membershipInfo = null;
    let offerDiscount = 0;
    let offerId = null;
    let offerInfo = null;
    const apptDate = appointment_date.split('T')[0];
    const serviceIds = serviceRows.map(s => s.id);

    // Check active offer first — offer takes priority over membership
    try {
      offerInfo = await getActiveOffer(client, apptDate, serviceIds);
      if (offerInfo) {
        offerDiscount = (totalAmount * parseFloat(offerInfo.discount_percent)) / 100;
        offerId = offerInfo.id;
      }
    } catch (_) {}

    // Only apply membership if NO offer is active
    if (!offerInfo) {
      try {
        const blackout = await client.query('SELECT id FROM membership_blackout_dates WHERE date = $1', [apptDate]);
        if (!blackout.rows.length) {
          const mem = await client.query(`
            SELECT cm.*, mp.discount_percent, mp.name as plan_name, mp.tier
            FROM customer_memberships cm
            JOIN membership_plans mp ON cm.plan_id = mp.id
            WHERE cm.customer_id=$1 AND cm.status='active' AND cm.end_date >= $2
            ORDER BY mp.discount_percent DESC LIMIT 1
          `, [customer_id, apptDate]);
          if (mem.rows.length) {
            membershipInfo = mem.rows[0];
            membershipDiscount = (totalAmount * parseFloat(mem.rows[0].discount_percent)) / 100;
            membershipId = mem.rows[0].id;
          }
        }
      } catch (_) {}
    }

    const appt = await client.query(
      `INSERT INTO appointments (customer_id, specialist_id, appointment_date, total_amount,
        membership_discount, membership_id, offer_id, offer_discount, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [customer_id, specialist_id || null, appointment_date, totalAmount,
       membershipDiscount, membershipId, offerId, offerDiscount, notes, req.user.id]
    );

    for (const svc of serviceRows) {
      await client.query(
        'INSERT INTO appointment_services (appointment_id, service_id, price) VALUES ($1,$2,$3)',
        [appt.rows[0].id, svc.id, svc.price]
      );
    }

    // Check if specialist_id matches GOOGLE_CALENDAR_SPECIALIST_ID for Google Calendar sync
    let googleCalendarEventId = null;
    const configuredSpecialistId = process.env.GOOGLE_CALENDAR_SPECIALIST_ID ? parseInt(process.env.GOOGLE_CALENDAR_SPECIALIST_ID) : null;
    const specialistIdNum = specialist_id ? parseInt(specialist_id) : null;
    
    console.log('📅 [ADMIN BOOKING] Checking Google Calendar sync...');
    console.log('📅 [ADMIN BOOKING] specialist_id:', specialist_id, '(type:', typeof specialist_id, ')');
    console.log('📅 [ADMIN BOOKING] specialistIdNum:', specialistIdNum, '(type:', typeof specialistIdNum, ')');
    console.log('📅 [ADMIN BOOKING] configuredSpecialistId:', configuredSpecialistId, '(type:', typeof configuredSpecialistId, ')');
    console.log('📅 [ADMIN BOOKING] Match?', specialistIdNum && configuredSpecialistId && specialistIdNum === configuredSpecialistId);

    if (specialistIdNum && configuredSpecialistId && specialistIdNum === configuredSpecialistId) {
      console.log('✅ [ADMIN BOOKING] Specialist ID matches! Proceeding with Google Calendar sync...');
      try {
        // Get customer name for Google Calendar
        const customer = await client.query('SELECT name FROM customers WHERE id = $1', [customer_id]);
        if (customer.rows.length) {
          // Calculate total duration
          const totalDuration = serviceRows.reduce((sum, s) => sum + (s.duration_minutes || 0), 0);
          console.log('📅 [ADMIN BOOKING] Total duration calculated:', totalDuration, 'minutes');

          // Prepare appointment data for Google Calendar
          const googleCalendarData = {
            customer_name: customer.rows[0].name,
            services: serviceRows,
            appointment_date: appointment_date,
            notes: notes,
            total_duration_minutes: totalDuration,
          };

          console.log('📅 [ADMIN BOOKING] Calling createGoogleCalendarEvent...');
          // Create Google Calendar event
          googleCalendarEventId = await createGoogleCalendarEvent(googleCalendarData);

          if (googleCalendarEventId) {
            console.log('✅ [ADMIN BOOKING] Google Calendar event created with ID:', googleCalendarEventId);
            // Update appointment with Google Calendar event ID
            await client.query(
              `UPDATE appointments 
               SET google_calendar_event_id = $1, google_calendar_synced = TRUE, google_calendar_synced_at = NOW()
               WHERE id = $2`,
              [googleCalendarEventId, appt.rows[0].id]
            );
            console.log('✅ [ADMIN BOOKING] Appointment updated with Google Calendar event ID');
          } else {
            console.warn('⚠️ [ADMIN BOOKING] Google Calendar event ID is null');
          }
        }
      } catch (err) {
        console.error('❌ [ADMIN BOOKING] Failed to create Google Calendar event:', err.message);
        // Don't fail the appointment creation if Google Calendar sync fails
      }
    } else {
      console.log('❌ [ADMIN BOOKING] Specialist ID does not match configured ID. Skipping Google Calendar sync.');
    }

    await client.query('COMMIT');
    res.status(201).json({
      ...appt.rows[0],
      google_calendar_event_id: googleCalendarEventId,
      membership_plan_name: membershipInfo?.plan_name || null,
      membership_tier: membershipInfo?.tier || null,
      membership_discount_percent: membershipInfo?.discount_percent || 0,
      offer_name: offerInfo?.name || null,
      offer_discount_percent: offerInfo?.discount_percent || 0,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// Update appointment status
router.patch('/:id/status', authenticate, async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { status } = req.body;
    const appt = await client.query('SELECT * FROM appointments WHERE id = $1', [req.params.id]);
    if (!appt.rows.length) throw new Error('Appointment not found');

    await client.query('UPDATE appointments SET status=$1, updated_at=NOW() WHERE id=$2', [status, req.params.id]);

    if (status === 'completed') {
      const apptServices = await client.query(
        `SELECT aps.service_id FROM appointment_services aps WHERE aps.appointment_id=$1 AND aps.status != 'skipped'`,
        [req.params.id]
      );
      for (const svc of apptServices.rows) {
        const products = await client.query('SELECT * FROM service_products WHERE service_id=$1', [svc.service_id]);
        for (const prod of products.rows) {
          await client.query(
            'UPDATE products SET current_stock_ml=GREATEST(0, current_stock_ml-$1), updated_at=NOW() WHERE id=$2',
            [prod.quantity_ml, prod.product_id]
          );
          await client.query(
            `INSERT INTO stock_transactions (product_id, transaction_type, quantity_ml, notes, performed_by)
             VALUES ($1,'deduction',$2,$3,$4)`,
            [prod.product_id, prod.quantity_ml, `Used in appointment #${req.params.id}`, req.user.id]
          );
          await client.query(
            `INSERT INTO appointment_product_usage (appointment_id, product_id, quantity_used_ml)
             VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
            [req.params.id, prod.product_id, prod.quantity_ml]
          );
        }
      }

      // Mark Google Calendar event as completed if it exists
      if (appt.rows[0].google_calendar_event_id) {
        try {
          await markGoogleCalendarEventCompleted(appt.rows[0].google_calendar_event_id);
        } catch (err) {
          console.error('⚠️ Failed to update Google Calendar event:', err.message);
          // Don't fail the appointment status update if Google Calendar update fails
        }
      }
    }

    await client.query('COMMIT');
    res.json({ message: `Appointment status updated to ${status}` });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// Process payment — with optional points redemption + auto points award after
// NO AUTH REQUIRED - Called from public TodaysAppointments page by receptionists
router.patch('/:id/payment', async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { payment_method, amount_paid, extra_discount, redeem_points, redeem_cashback, cash_amount, upi_amount, upi_utr } = req.body;

    const appt = await client.query('SELECT * FROM appointments WHERE id=$1', [req.params.id]);
    if (!appt.rows.length) throw new Error('Appointment not found');
    const a = appt.rows[0];

    // Prevent editing if already paid
    if (a.payment_status === 'paid') {
      throw new Error('This appointment is already paid. Cannot modify payment.');
    }

    // Validation for cash+upi
    if (payment_method === 'cash+upi') {
      if (!cash_amount || parseFloat(cash_amount) <= 0) {
        throw new Error('Cash amount must be greater than 0 for cash+upi method');
      }
      if (!upi_amount || parseFloat(upi_amount) <= 0) {
        throw new Error('UPI amount must be greater than 0 for cash+upi method');
      }
      if (!upi_utr || upi_utr.toString().length < 12) {
        throw new Error('UTR number must be at least 12 digits');
      }
    }

    // Use authenticated user ID if available (admin), otherwise use system user (1)
    const performedByUserId = req.user?.id || 1;

    const membershipDiscount = parseFloat(a.membership_discount || 0);
    const extraDiscount      = parseFloat(extra_discount || 0);
    let pointsDiscount       = 0;
    let pointsRedeemed       = 0;
    let cashbackDiscount     = 0;
    let cashbackRedeemed     = 0;

    // Redeem points if requested
    if (redeem_points && parseFloat(redeem_points) > 0) {
      pointsRedeemed = parseFloat(redeem_points);
      pointsDiscount = await redeemPoints(client, a.id, a.customer_id, pointsRedeemed, performedByUserId);
    }

    // Redeem cashback if requested
    if (redeem_cashback && parseFloat(redeem_cashback) > 0) {
      cashbackRedeemed = parseFloat(redeem_cashback);
      cashbackDiscount = await redeemCashback(client, a.id, a.customer_id, cashbackRedeemed, performedByUserId);
    }
    const totalDiscount = extraDiscount + pointsDiscount + cashbackDiscount;
    const netPayable    = Math.max(0, parseFloat(a.total_amount) - totalDiscount);
    const paid          = parseFloat(amount_paid || 0);
    const paymentStatus = paid >= netPayable ? 'paid' : paid > 0 ? 'partial' : 'pending';

    // Update appointment with payment details
    const updateQuery = payment_method === 'cash+upi'
      ? `UPDATE appointments
         SET payment_method=$1, amount_paid=$2, discount=$3, payment_status=$4,
             cash_amount=$5, upi_amount=$6, upi_utr=$7, updated_at=NOW()
         WHERE id=$8`
      : `UPDATE appointments
         SET payment_method=$1, amount_paid=$2, discount=$3, payment_status=$4,
             updated_at=NOW()
         WHERE id=$5`;

    const updateParams = payment_method === 'cash+upi'
      ? [payment_method, paid, totalDiscount, paymentStatus, cash_amount, upi_amount, upi_utr, a.id]
      : [payment_method, paid, totalDiscount, paymentStatus, a.id];

    await client.query(updateQuery, updateParams);

    // Award points ONLY when fully paid
    let pointsEarned = 0;
    if (paymentStatus === 'paid') {
      pointsEarned = await awardPointsAfterPayment(client, a.id, a.customer_id, paid, performedByUserId);
    }
    // Award first-visit cashback
    let cashbackEarned = 0;
    if (paymentStatus === 'paid') {
      cashbackEarned = await awardFirstVisitCashback(client, a.id, a.customer_id, paid, performedByUserId);
    }

    await client.query('COMMIT');

    // If payment marked as PAID and WhatsApp enabled, trigger message
    let whatsappResult = { skipped: true };
    if (paymentStatus === 'paid') {
      try {
        const WhatsAppService = require('../services/whatsappService');
        const isEnabled = await WhatsAppService.isEnabled();
        
        if (isEnabled) {
          // Get customer phone
          const custResult = await pool.query('SELECT phone FROM customers WHERE id=$1', [a.customer_id]);
          if (custResult.rows.length) {
            const customerPhone = custResult.rows[0].phone;
            whatsappResult = await WhatsAppService.sendBillWithMessage(a.id, customerPhone);
          }
        }
      } catch (err) {
        console.error('⚠️ [Payment] WhatsApp send failed (non-blocking):', err.message);
        whatsappResult = { error: err.message, skipped: true };
      }
    }

    res.json({
      message: 'Payment processed',
      payment_status: paymentStatus,
      total_discount: totalDiscount,
      net_payable: netPayable,
      points_redeemed: pointsRedeemed,
      points_discount: pointsDiscount,
      points_earned: pointsEarned,
      cashback_earned: cashbackEarned,
      cashback_redeemed: cashbackRedeemed,
      whatsapp_sent: whatsappResult.success || false,
      whatsapp_message_id: whatsappResult.message_id || null,
      whatsapp_status: whatsappResult.status || 'skipped'
    });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// Admin: verify UPI payment
router.patch('/:id/verify-upi', authenticate, authorize('super_admin', 'receptionist'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const appt = await client.query('SELECT * FROM appointments WHERE id=$1', [req.params.id]);
    if (!appt.rows.length) throw new Error('Appointment not found');
    const a = appt.rows[0];

    const netPayable = parseFloat(a.total_amount) - parseFloat(a.membership_discount || 0) - parseFloat(a.offer_discount || 0);

    await client.query(
      `UPDATE appointments 
       SET payment_status='paid', payment_method='upi', amount_paid=$1, updated_at=NOW()
       WHERE id=$2`,
      [netPayable, req.params.id]
    );

    await client.query(
      `UPDATE upi_payments 
       SET status='verified', verified_at=NOW(), verified_by=$1
       WHERE appointment_id=$2`,
      [req.user.id, req.params.id]
    );

    // Award loyalty points
    try {
      const { awardPointsAfterPayment } = require('./loyalty');
      await awardPointsAfterPayment(client, parseInt(req.params.id), a.customer_id, netPayable, req.user.id);

    } catch (_) {}
    // Award first-visit cashback for UPI payments too
    try {
      await awardFirstVisitCashback(client, parseInt(req.params.id), a.customer_id, netPayable, req.user.id);
    } catch (_) {}

    await client.query('COMMIT');
    res.json({ success: true, message: 'UPI payment verified' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally { client.release(); }
});

// Get UPI payment details for an appointment
router.get('/:id/upi-details', authenticate, authorize('super_admin', 'receptionist'), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT utr_number, amount, status, submitted_at 
       FROM upi_payments 
       WHERE appointment_id = $1 
       ORDER BY submitted_at DESC LIMIT 1`,
      [req.params.id]
    );
    res.json(result.rows[0] || null);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Generate bill for completed appointment
// router.get('/:id/generate-bill', authenticate, async (req, res) => {
//   try {
//     const appointmentId = req.params.id;
    
//     // Get appointment details
//     const appt = await pool.query(`
//       SELECT a.*,
//         c.name as customer_name, c.phone as customer_phone, c.email as customer_email,
//         spec.name as specialist_name,
//         jsonb_agg(
//           jsonb_build_object('service_id', s.id, 'service_name', s.name, 'price', aps.price)
//           ORDER BY aps.id
//         ) FILTER (WHERE aps.id IS NOT NULL) as services
//       FROM appointments a
//       JOIN customers c ON a.customer_id = c.id
//       LEFT JOIN specialists spec ON a.specialist_id = spec.id
//       LEFT JOIN appointment_services aps ON a.id = aps.appointment_id
//       LEFT JOIN services s ON aps.service_id = s.id
//       WHERE a.id = $1
//       GROUP BY a.id, c.name, c.phone, c.email, spec.name
//     `, [appointmentId]);

//     if (!appt.rows.length) {
//       return res.status(404).json({ error: 'Appointment not found' });
//     }

//     const appointment = appt.rows[0];

//     // Generate PDF
//     const PDFDocument = require('pdfkit');
//     const doc = new PDFDocument({ size: 'A4', margin: 30 });

//     // Set response headers
//     res.setHeader('Content-Type', 'application/pdf');
//     res.setHeader('Content-Disposition', `attachment; filename="Bill_${appointmentId}.pdf"`);
    
//     res.on('error', (err) => {
//       console.error('Response error:', err);
//       doc.destroy();
//     });

//     doc.on('error', (err) => {
//       console.error('PDF Document error:', err);
//       if (!res.headersSent) {
//         res.status(500).json({ error: 'Failed to generate PDF' });
//       }
//       res.end();
//     });

//     doc.pipe(res);

//     // ═══════════════════════════════════════════════════════════════
//     // HEADER - SIMPLE & CLEAN
//     // ═══════════════════════════════════════════════════════════════
//     doc.fontSize(28).font('Helvetica-Bold').fillColor('#1F2937').text('BILL', { align: 'left' });
//     doc.moveDown(2);

//     doc.fontSize(12).font('Helvetica-Bold').fillColor('#1F2937').text('J Eighteen Beauty Salon Academy', { align: 'left' });
//     doc.fontSize(9).font('Helvetica').fillColor('#6B7280').text('Professional Salon Services', { align: 'left' });
//     doc.moveDown(1);

//     // Divider line
//     doc.moveTo(30, doc.y).lineTo(565, doc.y).stroke('#E5E7EB').lineWidth(1);
//     doc.moveDown(2);

//     // ═══════════════════════════════════════════════════════════════
//     // BILL DETAILS - TWO COLUMNS
//     // ═══════════════════════════════════════════════════════════════
//     const leftCol = 30;
//     const rightCol = 320;
//     let currentY = doc.y;

//     // LEFT COLUMN - BILL INFO
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('BILL NO.', leftCol, currentY);
//     doc.fontSize(11).font('Helvetica-Bold').fillColor('#1F2937').text(`#${appointmentId}`, leftCol, currentY + 15);
    
//     currentY += 35;
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('DATE', leftCol, currentY);
//     doc.fontSize(10).font('Helvetica').fillColor('#1F2937').text(
//       new Date(appointment.appointment_date).toLocaleDateString('en-IN', { year: 'numeric', month: 'long', day: 'numeric' }),
//       leftCol, currentY + 15
//     );

//     currentY += 35;
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('TIME', leftCol, currentY);
//     doc.fontSize(10).font('Helvetica').fillColor('#1F2937').text(
//       new Date(appointment.appointment_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true }),
//       leftCol, currentY + 15
//     );

//     // RIGHT COLUMN - CUSTOMER INFO
//     currentY = doc.y - 70;
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('CUSTOMER', rightCol, currentY);
//     doc.fontSize(10).font('Helvetica').fillColor('#1F2937').text(appointment.customer_name, rightCol, currentY + 15);
    
//     currentY += 35;
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('PHONE', rightCol, currentY);
//     doc.fontSize(10).font('Helvetica').fillColor('#1F2937').text(appointment.customer_phone, rightCol, currentY + 15);

//     currentY += 35;
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#374151').text('SPECIALIST', rightCol, currentY);
//     doc.fontSize(10).font('Helvetica').fillColor('#1F2937').text(appointment.specialist_name || 'N/A', rightCol, currentY + 15);

//     // ═══════════════════════════════════════════════════════════════
//     // SERVICES TABLE
//     // ═══════════════════════════════════════════════════════════════
//     currentY = doc.y + 20;
    
//     // Table Header
//     const headerY = currentY;
//     doc.rect(30, headerY, 535, 22).fill('#F9FAFB').stroke('#E5E7EB');
    
//     doc.fontSize(9).font('Helvetica-Bold').fillColor('#1F2937');
//     doc.text('Description', 45, headerY + 7);
//     doc.text('Qty', 350, headerY + 7);
//     doc.text('Rate', 400, headerY + 7);
//     doc.text('Amount', 480, headerY + 7, { align: 'right' });
    
//     currentY = headerY + 22;

//     // Service rows
//     let totalServices = 0;
//     if (appointment.services && Array.isArray(appointment.services)) {
//       appointment.services.forEach(service => {
//         const price = parseFloat(service.price || 0);
//         totalServices += price;

//         doc.rect(30, currentY, 535, 20).stroke('#E5E7EB');
        
//         doc.fontSize(9).font('Helvetica').fillColor('#1F2937');
//         doc.text(service.service_name, 45, currentY + 6);
//         doc.text('1', 350, currentY + 6);
//         doc.text(`₹${price.toLocaleString('en-IN')}`, 400, currentY + 6);
//         doc.text(`₹${price.toLocaleString('en-IN')}`, 480, currentY + 6, { align: 'right' });

//         currentY += 20;
//       });
//     }

//     // ═══════════════════════════════════════════════════════════════
//     // TOTALS
//     // ═══════════════════════════════════════════════════════════════
//     currentY += 10;

//     // Subtotal
//     doc.fontSize(10).font('Helvetica').fillColor('#6B7280');
//     doc.text('Subtotal', 400, currentY);
//     doc.text(`₹${totalServices.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 480, currentY, { align: 'right' });
//     currentY += 18;

//     // Discount line
//     if (appointment.membership_discount && parseFloat(appointment.membership_discount) > 0) {
//       doc.fontSize(9).font('Helvetica').fillColor('#059669');
//       doc.text('Membership Discount (10%)', 400, currentY);
//       doc.text(`−₹${parseFloat(appointment.membership_discount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 480, currentY, { align: 'right' });
//       currentY += 16;
//     }

//     // Total box
//     doc.rect(400, currentY - 2, 115, 25).fill('#1F2937');
    
//     doc.fontSize(10).font('Helvetica-Bold').fillColor('#FFFFFF');
//     doc.text('TOTAL', 410, currentY + 4);
    
//     const totalAmount = parseFloat(appointment.total_amount || totalServices);
//     doc.fontSize(12).font('Helvetica-Bold').fillColor('#FFFFFF');
//     doc.text(`₹${totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 480, currentY + 2, { align: 'right' });

//     currentY += 30;

//     // Payment status
//     if (appointment.payment_status === 'paid') {
//       const amountPaid = parseFloat(appointment.amount_paid || appointment.total_amount || totalServices);
//       doc.fontSize(9).font('Helvetica-Bold').fillColor('#059669');
//       doc.text(`PAID: ₹${amountPaid.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, 30, currentY);
//     }

//     // ═══════════════════════════════════════════════════════════════
//     // FOOTER
//     // ═══════════════════════════════════════════════════════════════
//     currentY += 20;
//     doc.moveTo(30, currentY).lineTo(565, currentY).stroke('#E5E7EB');
//     currentY += 10;

//     doc.fontSize(8).font('Helvetica').fillColor('#9CA3AF');
//     doc.text('Thank you for your business!', { align: 'center' });
//     doc.text(`Bill generated on ${new Date().toLocaleString('en-IN')}`, { align: 'center' });

//     doc.end();
//   } catch (err) {
//     console.error('Bill generation error:', err);
//     if (!res.headersSent) {
//       res.status(500).json({ error: err.message });
//     } else {
//       res.end();
//     }
//   }
// });
router.get('/:id/generate-bill', authenticate, async (req, res) => {
  try {
    const appointmentId = req.params.id;

    // Get appointment details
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
      return res.status(404).json({ error: 'Appointment not found' });
    }

    const appointment = appt.rows[0];

    const PDFDocument = require('pdfkit');
    const path = require('path');
    const fs = require('fs');

    const doc = new PDFDocument({ size: 'A4', margin: 45, autoFirstPage: true });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Bill_${appointmentId}.pdf"`);

    res.on('error', (err) => {
      console.error('Response error:', err);
      doc.destroy();
    });

    doc.on('error', (err) => {
      console.error('PDF Document error:', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to generate PDF' });
      }
      res.end();
    });

    doc.pipe(res);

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
    const metaHeaders = ['DATE', 'TIME', 'CUSTOMER', 'PHONE', 'SPECIALIST'];
    const metaValues = [
      new Date(appointment.appointment_date).toLocaleDateString('en-IN', {
        year: 'numeric', month: 'long', day: 'numeric'
      }),
      new Date(appointment.appointment_date).toLocaleTimeString('en-IN', {
        hour: '2-digit', minute: '2-digit', hour12: true
      }),
      appointment.customer_name || 'N/A',
      appointment.customer_phone || 'N/A',
      appointment.specialist_name || 'N/A'
    ];
    const metaColWidths = [105, 75, 130, 95, 100]; // sum = 505

    const metaHeaderH = 22;
    const metaValueH = 26;

    // Header row background & borders
    let colX = leftEdge;
    for (let i = 0; i < metaHeaders.length; i++) {
      const w = metaColWidths[i];
      doc.rect(colX, y, w, metaHeaderH).fillAndStroke(softPinkBg, borderPink);
      doc.font('Times-Bold').fontSize(8.5).fillColor('#9E185D')
        .text(metaHeaders[i], colX + 7, y + 7, { width: w - 14, lineBreak: false });
      colX += w;
    }

    y += metaHeaderH;

    // Value row background & borders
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
    y += metaValueH + 22;

    doc.font('Times-Bold').fontSize(13).fillColor(primaryPink)
      .text('Service Details', leftEdge, y, { lineBreak: false });

    y += 20;
    doc.moveTo(leftEdge, y - 3).lineTo(rightEdge, y - 3).strokeColor(borderPink).lineWidth(1).stroke();

    const descColX = leftEdge;
    const descColW = 285;
    const qtyColX = leftEdge + descColW;
    const qtyColW = 50;
    const rateColX = qtyColX + qtyColW;
    const rateColW = 85;
    const amtColX = rateColX + rateColW;
    const amtColW = 85; // total 505

    const srvHeaderH = 26;
    doc.rect(leftEdge, y, contentWidth, srvHeaderH).fillAndStroke(primaryPink, primaryPink);

    doc.font('Times-Bold').fontSize(10).fillColor('#FFFFFF');
    doc.text('Description', descColX + 10, y + 8, { width: descColW - 14, align: 'left', lineBreak: false });
    doc.text('Qty', qtyColX, y + 8, { width: qtyColW, align: 'center', lineBreak: false });
    doc.text('Rate', rateColX, y + 8, { width: rateColW - 10, align: 'right', lineBreak: false });
    doc.text('Amount', amtColX, y + 8, { width: amtColW - 10, align: 'right', lineBreak: false });

    y += srvHeaderH;

    let totalServices = 0;
    const servicesList = Array.isArray(appointment.services) ? appointment.services : [];
    const maxTableBottomY = 610; // keeps room for summary + thank-you note + footer on page 1

    servicesList.forEach((service, idx) => {
      if (y + 24 > maxTableBottomY) return;

      const qty = parseInt(service.qty || 1, 10) || 1;
      const rate = parseFloat(service.price || 0);
      const amount = rate * qty;
      totalServices += amount;

      const rowH = 24;
      const rowBg = idx % 2 === 1 ? zebraPinkBg : '#FFFFFF';

      doc.rect(leftEdge, y, contentWidth, rowH).fill(rowBg);
      doc.moveTo(leftEdge, y + rowH).lineTo(rightEdge, y + rowH)
        .strokeColor(rowBorderPink).lineWidth(0.8).stroke();

      doc.font('Times-Roman').fontSize(10).fillColor(darkText);
      doc.text(service.service_name || '', descColX + 10, y + 7, { width: descColW - 16, align: 'left', lineBreak: false });
      doc.text(String(qty), qtyColX, y + 7, { width: qtyColW, align: 'center', lineBreak: false });
      doc.text(rate.toLocaleString('en-IN'), rateColX, y + 7, { width: rateColW - 10, align: 'right', lineBreak: false });
      doc.text(amount.toLocaleString('en-IN'), amtColX, y + 7, { width: amtColW - 10, align: 'right', lineBreak: false });

      y += rowH;
    });

    // ═══════════════════════════════════════════════════════════════
    // 4. SUMMARY TABLE (SUBTOTAL, DISCOUNT, TOTAL, PAID)
    // ═══════════════════════════════════════════════════════════════
    y += 18;

    const discountAmount = appointment.membership_discount
      ? parseFloat(appointment.membership_discount)
      : 0;
    const totalAmount = appointment.total_amount !== undefined && appointment.total_amount !== null
      ? parseFloat(appointment.total_amount)
      : Math.max(0, totalServices - discountAmount);

    const summaryRows = [
      {
        label: 'Subtotal',
        value: totalServices.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        type: 'normal'
      }
    ];

    if (discountAmount > 0) {
      summaryRows.push({
        label: 'Membership Discount (10%)',
        value: discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        type: 'normal'
      });
    }

    summaryRows.push({
      label: 'TOTAL',
      value: totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
      type: 'total'
    });

    if (appointment.payment_status === 'paid') {
      const amountPaid = appointment.amount_paid !== undefined && appointment.amount_paid !== null
        ? parseFloat(appointment.amount_paid)
        : totalAmount;

      summaryRows.push({
        label: 'PAID',
        value: amountPaid.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        type: 'paid'
      });
    }

    const sumRowH = 26;
    const sumValColW = 140;
    const sumLabelColW = contentWidth - sumValColW;

    summaryRows.forEach((row) => {
      if (row.type === 'normal') {
        doc.rect(leftEdge, y, sumLabelColW, sumRowH).fillAndStroke(zebraPinkBg, borderPink);
        doc.rect(leftEdge + sumLabelColW, y, sumValColW, sumRowH).fillAndStroke('#FFFFFF', borderPink);

        doc.font('Times-Roman').fontSize(10).fillColor(summaryLabelText)
          .text(row.label, leftEdge + 12, y + 8, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
        doc.font('Times-Roman').fontSize(10).fillColor(darkText)
          .text(row.value, leftEdge + sumLabelColW, y + 8, { width: sumValColW - 12, align: 'right', lineBreak: false });
      } else if (row.type === 'total') {
        doc.rect(leftEdge, y, contentWidth, sumRowH).fillAndStroke(totalPinkBg, accentPink);

        doc.font('Times-Bold').fontSize(11).fillColor('#9E185D')
          .text(row.label, leftEdge + 12, y + 7, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
        doc.font('Times-Bold').fontSize(11).fillColor('#9E185D')
          .text(row.value, leftEdge + sumLabelColW, y + 7, { width: sumValColW - 12, align: 'right', lineBreak: false });
      } else if (row.type === 'paid') {
        doc.rect(leftEdge, y, contentWidth, sumRowH).fillAndStroke(primaryPink, primaryPink);

        doc.font('Times-Bold').fontSize(11).fillColor('#FFFFFF')
          .text(row.label, leftEdge + 12, y + 7, { width: sumLabelColW - 20, align: 'left', lineBreak: false });
        doc.font('Times-Bold').fontSize(11).fillColor('#FFFFFF')
          .text(row.value, leftEdge + sumLabelColW, y + 7, { width: sumValColW - 12, align: 'right', lineBreak: false });
      }

      y += sumRowH;
    });

    // ═══════════════════════════════════════════════════════════════
    // 5. THANK YOU NOTE & PAGE FOOTER (SAFE SINGLE-PAGE POSITION)
    // ═══════════════════════════════════════════════════════════════
    const thankYouY = Math.min(y + 20, 738);
    doc.font('Times-Italic').fontSize(11).fillColor('#9E185D')
      .text('Thank you for your business!', leftEdge, thankYouY, {
        width: contentWidth,
        align: 'center',
        lineBreak: false
      });

    const footerY = 772; // safely inside A4 (841.89pt) with 45pt bottom margin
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
  } catch (err) {
    console.error('Bill generation error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    } else {
      res.end();
    }
  }
});

module.exports = router;
