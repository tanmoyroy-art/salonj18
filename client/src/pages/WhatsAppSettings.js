import React, { useState, useEffect } from 'react';
import toast from 'react-hot-toast';
import api from '../utils/api';

const Section = ({ title, children }) => (
  <div style={{ marginBottom: 32 }}>
    <h3 style={{ fontSize: 16, fontWeight: 700, color: '#1F2937', marginBottom: 16 }}>
      {title}
    </h3>
    {children}
  </div>
);

const Input = ({ label, value, onChange, type = 'text', placeholder = '', error = false }) => (
  <div style={{ marginBottom: 16 }}>
    {label && (
      <label style={{
        display: 'block', fontSize: 13, fontWeight: 600, color: '#374151',
        marginBottom: 6
      }}>
        {label}
      </label>
    )}
    <input
      type={type}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      style={{
        width: '100%', padding: 12, border: `1px solid ${error ? '#DC2626' : '#E5E7EB'}`,
        borderRadius: 8, fontSize: 14, fontFamily: type === 'password' ? 'monospace' : 'inherit',
        backgroundColor: 'white', color: '#1F2937'
      }}
    />
  </div>
);

const Button = ({ children, onClick, variant = 'primary', loading = false, style = {} }) => {
  const variants = {
    primary: {
      background: '#8B5CF6', color: 'white', border: 'none',
      padding: '10px 24px', borderRadius: 8, cursor: 'pointer',
      fontWeight: 700, fontSize: 14, transition: 'all 0.3s'
    },
    secondary: {
      background: '#E5E7EB', color: '#1F2937', border: 'none',
      padding: '10px 24px', borderRadius: 8, cursor: 'pointer',
      fontWeight: 700, fontSize: 14, transition: 'all 0.3s'
    },
    success: {
      background: '#10B981', color: 'white', border: 'none',
      padding: '10px 24px', borderRadius: 8, cursor: 'pointer',
      fontWeight: 700, fontSize: 14, transition: 'all 0.3s'
    },
    danger: {
      background: '#EF4444', color: 'white', border: 'none',
      padding: '10px 24px', borderRadius: 8, cursor: 'pointer',
      fontWeight: 700, fontSize: 14, transition: 'all 0.3s'
    }
  };

  return (
    <button
      onClick={onClick}
      disabled={loading}
      style={{ ...variants[variant], opacity: loading ? 0.7 : 1, ...style }}
    >
      {loading ? '⏳ Loading...' : children}
    </button>
  );
};

const StatusBadge = ({ isEnabled, connectionStatus }) => {
  if (connectionStatus === 'testing') {
    return (
      <div style={{
        display: 'inline-flex', alignItems: 'center', gap: 8,
        background: '#FEF3C7', color: '#92400E', padding: '8px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600
      }}>
        <span>⏳</span> Testing Connection...
      </div>
    );
  }

  if (connectionStatus === 'connected') {
    return (
      <div style={{
        display: 'inline-flex', alignItems: 'center', gap: 8,
        background: '#D1FAE5', color: '#065F46', padding: '8px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600
      }}>
        <span>✅</span> Connected
      </div>
    );
  }

  if (connectionStatus === 'error') {
    return (
      <div style={{
        display: 'inline-flex', alignItems: 'center', gap: 8,
        background: '#FEE2E2', color: '#991B1B', padding: '8px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600
      }}>
        <span>❌</span> Connection Failed
      </div>
    );
  }

  return (
    <div style={{
      display: 'inline-flex', alignItems: 'center', gap: 8,
      background: '#F3F4F6', color: '#6B7280', padding: '8px 12px', borderRadius: 6, fontSize: 12, fontWeight: 600
    }}>
      <span>⚪</span> Not Configured
    </div>
  );
};

export default function WhatsAppSettings() {
  const [config, setConfig] = useState({
    app_secret: '',
    verify_token: '',
    access_token: '',
    phone_number_id: '1986992934751894',
    cloud_api_version: 'v25.0',
    is_enabled: false
  });

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('untested');
  const [messages, setMessages] = useState([]);
  const [messagesLoading, setMessagesLoading] = useState(false);

  useEffect(() => {
    fetchConfig();
    fetchMessages();
  }, []);

  const fetchConfig = async () => {
    try {
      const res = await api.get('/whatsapp/config');
      setConfig(res.data);
      setConnectionStatus(res.data.is_enabled ? 'connected' : 'untested');
    } catch (err) {
      console.error('Failed to fetch config:', err);
      setConnectionStatus('error');
    } finally {
      setLoading(false);
    }
  };

  const fetchMessages = async () => {
    setMessagesLoading(true);
    try {
      const res = await api.get('/whatsapp/messages/logs');
      setMessages(res.data || []);
    } catch (err) {
      console.error('Failed to fetch messages:', err);
    } finally {
      setMessagesLoading(false);
    }
  };

  const handleInputChange = (field, value) => {
    setConfig(prev => ({ ...prev, [field]: value }));
  };

  const handleSave = async () => {
    if (!config.app_secret || !config.verify_token || !config.access_token) {
      toast.error('All fields are required');
      return;
    }

    setSaving(true);
    try {
      await api.patch('/whatsapp/config', config);
      toast.success('✅ WhatsApp configuration saved successfully!');
      fetchConfig();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save configuration');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setConnectionStatus('testing');
    try {
      const res = await api.post('/whatsapp/test');
      if (res.data.success) {
        setConnectionStatus('connected');
        toast.success('✅ Connection successful! Phone: ' + res.data.phone_number);
      } else {
        setConnectionStatus('error');
        toast.error(res.data.error || 'Connection failed');
      }
    } catch (err) {
      setConnectionStatus('error');
      toast.error(err.response?.data?.error || 'Connection test failed');
    } finally {
      setTesting(false);
    }
  };

  const handleToggle = async () => {
    if (!config.app_secret || !config.verify_token || !config.access_token) {
      toast.error('Please configure all credentials first');
      return;
    }

    setSaving(true);
    try {
      await api.patch('/whatsapp/config', { ...config, is_enabled: !config.is_enabled });
      setConfig(prev => ({ ...prev, is_enabled: !prev.is_enabled }));
      toast.success(config.is_enabled ? '❌ WhatsApp disabled' : '✅ WhatsApp enabled');
    } catch (err) {
      toast.error('Failed to toggle WhatsApp');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div style={{ padding: 24, textAlign: 'center' }}>
        <div style={{ fontSize: 20 }}>⏳ Loading...</div>
      </div>
    );
  }

  return (
    <div style={{ padding: 24, maxWidth: 900 }}>
      <div style={{ marginBottom: 32 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <h1 style={{ fontSize: 28, fontWeight: 800, color: '#1F2937', margin: 0 }}>
            🤖 WhatsApp Integration
          </h1>
          <StatusBadge isEnabled={config.is_enabled} connectionStatus={connectionStatus} />
        </div>
        <p style={{ color: '#6B7280', fontSize: 14 }}>
          Configure WhatsApp Cloud API to automatically send bills and payment confirmations to customers.
        </p>
      </div>

      {/* API Credentials Section */}
      <Section title="API Credentials">
        <div style={{ background: '#F9FAFB', border: '1px solid #E5E7EB', borderRadius: 12, padding: 24 }}>
          <Input
            label="App Secret"
            type="password"
            value={config.app_secret}
            onChange={(e) => handleInputChange('app_secret', e.target.value)}
            placeholder="Enter your WhatsApp App Secret"
          />

          <Input
            label="Verify Token"
            type="password"
            value={config.verify_token}
            onChange={(e) => handleInputChange('verify_token', e.target.value)}
            placeholder="Enter your Verify Token"
          />

          <Input
            label="Access Token"
            type="password"
            value={config.access_token}
            onChange={(e) => handleInputChange('access_token', e.target.value)}
            placeholder="Enter your WhatsApp API Access Token"
          />

          <Input
            label="Phone Number ID"
            value={config.phone_number_id}
            onChange={(e) => handleInputChange('phone_number_id', e.target.value)}
            placeholder="e.g., 1986992934751894"
          />

          <Input
            label="Cloud API Version"
            value={config.cloud_api_version}
            onChange={(e) => handleInputChange('cloud_api_version', e.target.value)}
            placeholder="e.g., v25.0"
          />

          <div style={{ display: 'flex', gap: 12, marginTop: 24 }}>
            <Button onClick={handleSave} variant="primary" loading={saving}>
              💾 Save Configuration
            </Button>
            <Button onClick={handleTest} variant="secondary" loading={testing}>
              🧪 Test Connection
            </Button>
          </div>
        </div>
      </Section>

      {/* Enable/Disable Section */}
      <Section title="Status">
        <div style={{ background: config.is_enabled ? '#DCFCE7' : '#F3F4F6', border: `1px solid ${config.is_enabled ? '#86EFAC' : '#D1D5DB'}`, borderRadius: 12, padding: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#1F2937', marginBottom: 4 }}>
              {config.is_enabled ? '✅ WhatsApp Enabled' : '⚪ WhatsApp Disabled'}
            </div>
            <div style={{ fontSize: 13, color: '#6B7280' }}>
              {config.is_enabled
                ? 'Automatic WhatsApp messages will be sent after payment confirmation'
                : 'WhatsApp messages are currently disabled'}
            </div>
          </div>
          <Button
            onClick={handleToggle}
            variant={config.is_enabled ? 'danger' : 'success'}
            loading={saving}
          >
            {config.is_enabled ? '❌ Disable' : '✅ Enable'}
          </Button>
        </div>
      </Section>

      {/* Information Section */}
      <Section title="ℹ️ How to Get WhatsApp Credentials">
        <div style={{ background: '#EFF6FF', border: '1px solid #BFDBFE', borderRadius: 12, padding: 24 }}>
          <div style={{ color: '#1E40AF', fontSize: 13, lineHeight: 1.8 }}>
            <p style={{ marginBottom: 12 }}>
              <strong>1. Create WhatsApp Business Account:</strong><br />
              Visit <a href="https://business.facebook.com" target="_blank" rel="noopener noreferrer" style={{ color: '#3B82F6' }}>business.facebook.com</a> and set up a WhatsApp Business Account.
            </p>

            <p style={{ marginBottom: 12 }}>
              <strong>2. Create App & Get Credentials:</strong><br />
              Go to Meta Developers → Create App → Collect App Secret, Verify Token, and Access Token.
            </p>

            <p style={{ marginBottom: 12 }}>
              <strong>3. Configure Webhooks:</strong><br />
              Set the Verify Token in your Meta app settings for webhook verification.
            </p>

            <p>
              <strong>4. Add Phone Number:</strong><br />
              Connect your WhatsApp phone number and get the Phone Number ID.
            </p>
          </div>
        </div>
      </Section>

      {/* Message Logs Section */}
      <Section title="📱 Recent Messages">
        {messagesLoading ? (
          <div style={{ textAlign: 'center', padding: 24, color: '#6B7280' }}>
            Loading message history...
          </div>
        ) : messages.length === 0 ? (
          <div style={{ background: '#F3F4F6', borderRadius: 12, padding: 24, textAlign: 'center', color: '#6B7280' }}>
            No messages sent yet
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid #E5E7EB', background: '#F9FAFB' }}>
                  <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Appointment</th>
                  <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Customer</th>
                  <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Status</th>
                  <th style={{ padding: 12, textAlign: 'left', fontWeight: 700, color: '#6B7280' }}>Sent At</th>
                </tr>
              </thead>
              <tbody>
                {messages.slice(0, 10).map((msg, idx) => (
                  <tr key={idx} style={{ borderBottom: '1px solid #E5E7EB' }}>
                    <td style={{ padding: 12, color: '#1F2937', fontWeight: 600 }}>#{msg.appointment_id}</td>
                    <td style={{ padding: 12, color: '#1F2937' }}>{msg.customer_name}</td>
                    <td style={{ padding: 12 }}>
                      <span style={{
                        padding: '4px 8px', borderRadius: 4, fontSize: 11, fontWeight: 600,
                        background: msg.status === 'sent' ? '#D1FAE5' : msg.status === 'delivered' ? '#DBEAFE' : '#FEE2E2',
                        color: msg.status === 'sent' ? '#065F46' : msg.status === 'delivered' ? '#1E40AF' : '#991B1B'
                      }}>
                        {msg.status === 'sent' ? '✅' : msg.status === 'delivered' ? '📬' : '❌'} {msg.status.toUpperCase()}
                      </span>
                    </td>
                    <td style={{ padding: 12, color: '#6B7280' }}>
                      {msg.sent_at ? new Date(msg.sent_at).toLocaleString('en-IN') : 'Pending'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {/* Footer Note */}
      <div style={{ background: '#FEF3C7', border: '1px solid #FCD34D', borderRadius: 12, padding: 16, marginTop: 32 }}>
        <div style={{ display: 'flex', gap: 12, color: '#92400E', fontSize: 13 }}>
          <span style={{ fontSize: 18 }}>💡</span>
          <div>
            <strong>Pro Tip:</strong> Make sure all credentials are correct and your WhatsApp Business Account is active. Test the connection before enabling automatic message delivery.
          </div>
        </div>
      </div>
    </div>
  );
}
