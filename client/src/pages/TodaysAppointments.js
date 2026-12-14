import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import toast from 'react-hot-toast';
import logo from '../assets/logo2.png';

const api = axios.create({ baseURL: '/api' });

const BG = 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)';
const card = { background: 'white', borderRadius: 16, padding: 24, boxShadow: '0 10px 30px rgba(0,0,0,0.1)' };
const Section = ({ label, children, error }) => (
  <div style={{ marginBottom: 24 }}>
    {label && (
      <label style={{
        display: 'block', fontSize: 13, fontWeight: 700, color: '#374151',
        marginBottom: 8, textTransform: 'uppercase', letterSpacing: '0.5px'
      }}>
        {label} {error && <span style={{ color: '#DC2626' }}>*</span>}
      </label>
    )}
    {children}
    {error && <div style={{ marginTop: 6, fontSize: 12, color: '#DC2626', background: '#FEF2F2', padding: '6px 12px', borderRadius: 6 }}>⚠️ {error}</div>}
  </div>
);

const btnPrimary = {
  padding: '12px 24px', background: '#8B5CF6', color: 'white', border: 'none',
  borderRadius: 10, cursor: 'pointer', fontSize: 14, fontWeight: 700,
  transition: 'all 0.3s', boxShadow: '0 4px 15px rgba(139, 92, 246, 0.3)'
};

const btnSecondary = {
  ...btnPrimary, background: '#6B7280'
};

const btnDanger = {
  ...btnPrimary, background: '#DC2626', padding: '8px 16px', fontSize: 12
};

// ── Payment Modal Component ──────────────────────────────────────────────────
function PaymentModal({ appointment, onClose, onSuccess }) {
  const [paymentMethod, setPaymentMethod] = useState('cash');
  const [amountPaid, setAmountPaid] = useState(appointment.net_payable?.toString() || appointment.total_amount.toString());
  const [cashAmount, setCashAmount] = useState('');
  const [upiAmount, setUpiAmount] = useState('');
  const [utrNumber, setUtrNumber] = useState('');
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});

  const totalAmount = parseFloat(appointment.net_payable || appointment.total_amount || 0);
  const paid = parseFloat(amountPaid || 0);

  const handleSubmit = async () => {
    const newErrors = {};

    // Validation
    if (!paymentMethod) newErrors.payment_method = 'Select a payment method';
    if (paymentMethod === 'cash+upi') {
      const cash = parseFloat(cashAmount || 0);
      const upi = parseFloat(upiAmount || 0);
      if (cash <= 0) newErrors.cash_amount = 'Cash amount must be > 0';
      if (upi <= 0) newErrors.upi_amount = 'UPI amount must be > 0';
      if (utrNumber.length < 12) newErrors.utr_number = 'UTR must be 12 digits';
      if (Math.abs(cash + upi - totalAmount) > 0.01) newErrors.total = `Cash + UPI must equal ₹${totalAmount}`;
    } else {
      if (paid <= 0) newErrors.amount_paid = 'Amount must be > 0';
      if (paid > totalAmount) newErrors.amount_paid = 'Amount cannot exceed ₹' + totalAmount;
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setLoading(true);
    try {
      const payload = {
        payment_method: paymentMethod,
        amount_paid: paymentMethod === 'cash+upi' ? parseFloat(cashAmount) + parseFloat(upiAmount) : paid,
        ...(paymentMethod === 'cash+upi' && {
          cash_amount: parseFloat(cashAmount),
          upi_amount: parseFloat(upiAmount),
          upi_utr: utrNumber
        })
      };

      const res = await api.patch(`/appointments/${appointment.id}/payment`, payload);
      toast.success('✅ Payment processed successfully!');
      
      if (res.data.whatsapp_sent) {
        toast.success('📱 WhatsApp message sent to customer');
      }

      onSuccess();
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Payment failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20
    }} onClick={onClose}>
      <div style={{
        ...card, maxWidth: 700, maxHeight: '95vh', overflowY: 'auto',
        boxShadow: '0 20px 60px rgba(0,0,0,0.3)'
      }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
          <h3 style={{ fontSize: 20, fontWeight: 800, margin: 0, color: '#1F2937' }}>💳 Process Payment</h3>
          <button onClick={onClose} style={{
            background: 'none', border: 'none', fontSize: 24, cursor: 'pointer',
            color: '#9CA3AF'
          }}>×</button>
        </div>

        {/* Customer & Appointment Info */}
        <div style={{ background: '#F9FAFB', borderRadius: 12, padding: 16, marginBottom: 24 }}>
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 12, color: '#9CA3AF', marginBottom: 4 }}>CUSTOMER</div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#1F2937' }}>{appointment.customer_name}</div>
            <div style={{ fontSize: 13, color: '#6B7280' }}>{appointment.customer_phone}</div>
          </div>
          <div>
            <div style={{ fontSize: 12, color: '#9CA3AF', marginBottom: 4 }}>SERVICES</div>
            <div style={{ fontSize: 13, color: '#1F2937' }}>
              {appointment.services?.map(s => s.name).join(', ')}
            </div>
          </div>
        </div>

        {/* Amount Breakdown */}
        <Section label="Total Amount">
          <div style={{ fontSize: 24, fontWeight: 800, color: '#8B5CF6' }}>
            ₹{totalAmount.toLocaleString('en-IN')}
          </div>
        </Section>

        {/* Payment Method Selection */}
        <Section label="Payment Method" error={errors.payment_method}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 10 }}>
            {['cash', 'card', 'upi', 'other'].map(method => (
              <div
                key={method}
                onClick={() => { setPaymentMethod(method); setErrors(x => ({ ...x, payment_method: null })); }}
                style={{
                  border: `2px solid ${paymentMethod === method ? '#8B5CF6' : '#E5E7EB'}`,
                  borderRadius: 10, padding: 12, cursor: 'pointer', textAlign: 'center',
                  background: paymentMethod === method ? '#F5F3FF' : 'white',
                  transition: 'all 0.2s'
                }}
              >
                <div style={{ fontSize: 20, marginBottom: 6 }}>
                  {method === 'cash' && '💵'}
                  {method === 'card' && '💳'}
                  {method === 'upi' && '📱'}
                  {method === 'other' && '💰'}
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#1F2937', textTransform: 'capitalize' }}>{method}</div>
              </div>
            ))}
          </div>

          {/* Cash+UPI Option */}
          <div style={{ marginTop: 10 }}>
            <div
              onClick={() => { setPaymentMethod('cash+upi'); setErrors(x => ({ ...x, payment_method: null })); }}
              style={{
                border: `2px solid ${paymentMethod === 'cash+upi' ? '#8B5CF6' : '#E5E7EB'}`,
                borderRadius: 10, padding: 12, cursor: 'pointer',
                background: paymentMethod === 'cash+upi' ? '#F5F3FF' : 'white',
                transition: 'all 0.2s'
              }}
            >
              <div style={{ fontSize: 20, marginBottom: 6 }}>💵+📱</div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#1F2937' }}>Cash + UPI</div>
            </div>
          </div>
        </Section>

        {/* Amount Input for Regular Methods */}
        {paymentMethod !== 'cash+upi' && (
          <Section label="Amount Paid" error={errors.amount_paid}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 18, fontWeight: 700, color: '#8B5CF6' }}>₹</span>
              <input
                type="number"
                value={amountPaid}
                onChange={e => { setAmountPaid(e.target.value); setErrors(x => ({ ...x, amount_paid: null })); }}
                style={{
                  flex: 1, padding: 10, border: `1px solid ${errors.amount_paid ? '#DC2626' : '#E5E7EB'}`,
                  borderRadius: 8, fontSize: 14, fontWeight: 600
                }}
                min="0"
                step="0.01"
              />
            </div>
          </Section>
        )}

        {/* Cash+UPI Specific Inputs */}
        {paymentMethod === 'cash+upi' && (
          <>
            <Section label="Cash Amount" error={errors.cash_amount}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 700, color: '#8B5CF6' }}>₹</span>
                <input
                  type="number"
                  value={cashAmount}
                  onChange={e => { setCashAmount(e.target.value); setErrors(x => ({ ...x, cash_amount: null })); }}
                  style={{
                    flex: 1, padding: 10, border: `1px solid ${errors.cash_amount ? '#DC2626' : '#E5E7EB'}`,
                    borderRadius: 8, fontSize: 14, fontWeight: 600
                  }}
                  min="0"
                  step="0.01"
                />
              </div>
            </Section>

            <Section label="UPI Amount" error={errors.upi_amount}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: 18, fontWeight: 700, color: '#8B5CF6' }}>₹</span>
                <input
                  type="number"
                  value={upiAmount}
                  onChange={e => { setUpiAmount(e.target.value); setErrors(x => ({ ...x, upi_amount: null })); }}
                  style={{
                    flex: 1, padding: 10, border: `1px solid ${errors.upi_amount ? '#DC2626' : '#E5E7EB'}`,
                    borderRadius: 8, fontSize: 14, fontWeight: 600
                  }}
                  min="0"
                  step="0.01"
                />
              </div>
            </Section>

            <Section label="UPI Transaction ID (UTR)" error={errors.utr_number}>
              <input
                type="text"
                placeholder="12-digit UTR number"
                maxLength="12"
                value={utrNumber}
                onChange={e => { setUtrNumber(e.target.value.replace(/\D/g, '')); setErrors(x => ({ ...x, utr_number: null })); }}
                style={{
                  width: '100%', padding: 10, border: `1px solid ${errors.utr_number ? '#DC2626' : '#E5E7EB'}`,
                  borderRadius: 8, fontSize: 14, fontWeight: 600, fontFamily: 'monospace'
                }}
              />
            </Section>

            {errors.total && (
              <div style={{ background: '#FEF2F2', border: '1px solid #DC2626', borderRadius: 8, padding: 12, marginBottom: 16, color: '#DC2626', fontSize: 13 }}>
                ⚠️ {errors.total}
              </div>
            )}

            <div style={{ background: '#ECFDF5', border: '1px solid #86EFAC', borderRadius: 8, padding: 12, marginBottom: 16 }}>
              <div style={{ fontSize: 12, color: '#065F46', fontWeight: 600 }}>
                Total: ₹{(parseFloat(cashAmount || 0) + parseFloat(upiAmount || 0)).toLocaleString('en-IN')} / ₹{totalAmount.toLocaleString('en-IN')}
              </div>
            </div>
          </>
        )}

        {/* Action Buttons */}
        <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
          <button onClick={onClose} style={{ ...btnSecondary, flex: 1 }} disabled={loading}>
            Cancel
          </button>
          <button onClick={handleSubmit} style={{ ...btnPrimary, flex: 1 }} disabled={loading}>
            {loading ? '⏳ Processing...' : '✅ Confirm Payment'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main Component ──────────────────────────────────────────────────────────
export default function TodaysAppointments() {
  const navigate = useNavigate();
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selectedAppt, setSelectedAppt] = useState(null);
  const [showPaymentModal, setShowPaymentModal] = useState(false);

  useEffect(() => {
    fetchAppointments();
  }, []);

  const fetchAppointments = async () => {
    setLoading(true);
    try {
      const res = await api.get('/appointments/today');
      // Sort: pending first, then paid
      const sorted = (res.data || []).sort((a, b) => {
        // pending=0, paid=1, everything else=999
        const getPriority = (status) => {
          if (status === 'pending') return 0;
          if (status === 'paid') return 1;
          return 999;
        };
        return getPriority(a.payment_status) - getPriority(b.payment_status);
      });
      setAppointments(sorted);
    } catch (err) {
      toast.error('Failed to load appointments');
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleProcessPayment = (appt) => {
    setSelectedAppt(appt);
    setShowPaymentModal(true);
  };

  const handlePaymentSuccess = () => {
    fetchAppointments();
  };

  const handleSendBill = async (appt) => {
    if (!appt.customer_phone) {
      toast.error('No phone number found for customer');
      return;
    }

    try {
      toast.loading('📱 Sending bill via WhatsApp...');
      const res = await api.post('/whatsapp/send-bill', {
        appointment_id: appt.id
      });

      if (res.data.success || res.data.whatsapp_sent) {
        toast.success('✅ Bill sent successfully!');
      } else {
        toast.error(res.data.error || 'Failed to send bill');
      }
      fetchAppointments();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Error sending bill');
    }
  };

  const getStatusBadge = (status) => {
    const styles = {
      pending: { bg: '#FEF3C7', color: '#92400E', text: '⏳ Pending' },
      partial: { bg: '#DBEAFE', color: '#1E40AF', text: '⚡ Partial' },
      paid: { bg: '#DCFCE7', color: '#166534', text: '✅ Paid' }
    };
    const s = styles[status] || styles.pending;
    return (
      <span style={{
        background: s.bg, color: s.color, padding: '4px 10px',
        borderRadius: 20, fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap'
      }}>
        {s.text}
      </span>
    );
  };

  if (loading) {
    return (
      <div style={{ minHeight: '100vh', background: BG, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: 'white', fontSize: 18, textAlign: 'center' }}>
          <div style={{ fontSize: 40, marginBottom: 12 }}>📋</div>
          Loading today's appointments...
        </div>
      </div>
    );
  }

  return (
    <>
      <div style={{ minHeight: '100vh', background: BG, paddingBottom: 60 }}>
        {/* Header */}
        <div style={{ padding: '24px 24px 0', maxWidth: 1200, margin: '0 auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 28 }}>
            <button 
              onClick={() => navigate('/appointment')}
              style={{
                width: 44, height: 44, borderRadius: 12, display: 'flex', 
                alignItems: 'center', justifyContent: 'center', fontSize: 20,
                background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)',
                color: 'white', cursor: 'pointer', transition: 'all 0.3s'
              }}
              title="Back to Appointments"
            >
              ←
            </button>
            <div style={{ width: 44, height: 44, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22 }}>
              <img src={logo} alt="Logo" style={{ height: 40 }} />
            </div>
            <div>
              <div style={{ color: 'white', fontWeight: 800, fontSize: 20, fontFamily: 'serif' }}>
                Today's Appointments
              </div>
              <div style={{ color: '#A78BFA', fontSize: 11, letterSpacing: 2, textTransform: 'uppercase' }}>
                {new Date().toLocaleDateString('en-IN', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
              </div>
            </div>
            <div style={{ marginLeft: 'auto' }}>
              <button
                onClick={fetchAppointments}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 8,
                  padding: '10px 18px', background: 'rgba(255,255,255,0.1)',
                  color: 'white', border: '1px solid rgba(255,255,255,0.2)',
                  borderRadius: 10, cursor: 'pointer', fontWeight: 700, fontSize: 14
                }}
              >
                🔄 Refresh
              </button>
            </div>
          </div>
        </div>

        <div style={{ maxWidth: 1200, margin: '0 auto', padding: '0 16px' }}>
          {appointments.length === 0 ? (
            <div style={{ ...card, textAlign: 'center', padding: 60 }}>
              <div style={{ fontSize: 60, marginBottom: 16 }}>📭</div>
              <div style={{ fontSize: 18, fontWeight: 700, color: '#1F2937', marginBottom: 8 }}>No Appointments Today</div>
              <div style={{ color: '#6B7280' }}>Looks like there are no appointments scheduled for today.</div>
            </div>
          ) : (
            <div style={{ ...card }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{
                  width: '100%', borderCollapse: 'collapse',
                  fontSize: 13
                }}>
                  <thead>
                    <tr style={{ borderBottom: '2px solid #E5E7EB', background: '#F9FAFB' }}>
                      <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>ID</th>
                      <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Customer</th>
                      <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Phone</th>
                      <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Time</th>
                      <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Services</th>
                      <th style={{ padding: 12, textAlign: 'right', fontWeight: 700, color: '#6B7280' }}>Amount</th>
                      <th style={{ padding: 12, textAlign: 'center', fontWeight: 700, color: '#6B7280' }}>Status</th>
                      <th style={{ padding: 12, textAlign: 'center', fontWeight: 700, color: '#6B7280' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {appointments.map((appt, idx) => (
                      <tr key={appt.id} style={{ borderBottom: '1px solid #E5E7EB' }}>
                        <td style={{ padding: 12, color: '#1F2937', fontWeight: 700 }}>#{appt.id}</td>
                        <td style={{ padding: 12, color: '#1F2937' }}>{appt.customer_name}</td>
                        <td style={{ padding: 12, color: '#6B7280', fontFamily: 'monospace' }}>{appt.customer_phone}</td>
                        <td style={{ padding: 12, color: '#1F2937', fontWeight: 600 }}>
                          {new Date(appt.appointment_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}
                        </td>
                        <td style={{ padding: 12, color: '#6B7280' }}>
                          {appt.services?.map(s => s.name).join(', ')}
                        </td>
                        <td style={{ padding: 12, textAlign: 'right', color: '#1F2937', fontWeight: 700 }}>
                          ₹{(appt.net_payable || appt.total_amount).toLocaleString('en-IN')}
                        </td>
                        <td style={{ padding: 12, textAlign: 'center' }}>
                          {getStatusBadge(appt.payment_status)}
                        </td>
                        <td style={{ padding: 12, textAlign: 'center' }}>
                          {appt.payment_status === 'paid' ? (
                            <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                              <span style={{ color: '#059669', fontWeight: 700, alignSelf: 'center' }}>✅ Paid</span>
                              <button
                                onClick={() => handleSendBill(appt)}
                                style={{
                                  ...btnPrimary,
                                  padding: '6px 14px', fontSize: 11,
                                  background: '#06B6D4', flex: 0
                                }}
                                title="Send bill via WhatsApp"
                              >
                                📱 Bill
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => handleProcessPayment(appt)}
                              style={{
                                ...btnPrimary,
                                padding: '6px 14px', fontSize: 11,
                                background: '#8B5CF6'
                              }}
                            >
                              Process
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Payment Modal */}
      {showPaymentModal && selectedAppt && (
        <PaymentModal
          appointment={selectedAppt}
          onClose={() => setShowPaymentModal(false)}
          onSuccess={handlePaymentSuccess}
        />
      )}
    </>
  );
}
