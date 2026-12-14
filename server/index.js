require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { initializeDatabase } = require('./db');

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
// CORS configuration - Allow public enrollment endpoints from any origin
app.use((req, res, next) => {
  // Public endpoints can be accessed from any origin
  if (req.path.startsWith('/api/courses/public')) {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
  } else {
    // Other endpoints restricted to CLIENT_URL
    const clientUrl = process.env.CLIENT_URL || 'https://j18.in';
    res.header('Access-Control-Allow-Origin', clientUrl);
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.header('Access-Control-Allow-Credentials', 'true');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
  }
  next();
});
app.use(express.json());

// Serve uploaded service media files
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/products', require('./routes/products'));
app.use('/api/services', require('./routes/services'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/analytics', require('./routes/analytics'));
app.use('/api/membership', require('./routes/membership'));
app.use('/api/loyalty', require('./routes/loyalty'));
app.use('/api/cashback', require('./routes/cashback'));
app.use('/api/public', require('./routes/public'));
app.use('/api/payment', require('./routes/payment'));
app.use('/api/offers', require('./routes/offers'));
app.use('/api/page-view', require('./routes/pageview'));
app.use('/api/courses', require('./routes/courses'));
// app.use('/api/whatsapp', require('./routes/whatsapp'));
app.use('/api/meta', require('./routes/meta-webhook'));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ error: 'Internal server error' });
});

// Start server
async function start() {
  try {
    await initializeDatabase();
    app.listen(PORT, () => {
      console.log(`\n🚀 Salon Management Server running on http://localhost:${PORT}`);
      console.log(`📊 API available at http://localhost:${PORT}/api`);
      console.log(`\n📋 Default login: admin@salon.com / Admin@123\n`);
    });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

start();
