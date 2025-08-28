const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
const axios = require('axios');
require('dotenv').config();

const app = express();

// Dynamic configuration from environment variables
const port = process.env.ORDER_SERVICE_PORT || 3003;
const dbHost = process.env.DB_HOST || 'localhost';
const dbPort = process.env.ORDER_DB_PORT || 5434;
const serviceHost = process.env.SERVICE_HOST || '0.0.0.0';
const apiHost = process.env.API_HOST || 'localhost';

// Service URLs - now dynamic
const USER_SERVICE_PORT = process.env.USER_SERVICE_PORT || 3001;
const PRODUCT_SERVICE_PORT = process.env.PRODUCT_SERVICE_PORT || 3002;
const USER_SERVICE_URL = `http://${apiHost}:${USER_SERVICE_PORT}`;
const PRODUCT_SERVICE_URL = `http://${apiHost}:${PRODUCT_SERVICE_PORT}`;

// CORS configuration
const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    
    const allowedOrigins = process.env.ALLOWED_ORIGINS 
      ? process.env.ALLOWED_ORIGINS.split(',') 
      : ['http://localhost:3000', 'http://localhost:8080', 'http://127.0.0.1:3000'];
    
    const dynamicOrigins = [
      `http://${apiHost}:8080`,
      `http://${apiHost}:3000`,
    ];
    
    const allAllowedOrigins = [...allowedOrigins, ...dynamicOrigins];
    
    if (allAllowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      if (process.env.NODE_ENV !== 'production') {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    }
  },
  credentials: true
};

// Middleware
app.use(cors(corsOptions));
app.use(express.json());

// Database connection with environment variables
const pool = new Pool({
  host: dbHost,
  port: dbPort,
  database: process.env.ORDER_DB_NAME || 'orderdb',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'password123',
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// Database connection error handling
pool.on('error', (err) => {
  console.error('Unexpected error on idle client', err);
  process.exit(-1);
});

// Create orders table
async function createTable() {
  let client;
  try {
    client = await pool.connect();
    await client.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        user_id INTEGER NOT NULL,
        product_id INTEGER NOT NULL,
        quantity INTEGER NOT NULL,
        total_price DECIMAL(10,2) NOT NULL,
        status VARCHAR(50) DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    console.log('Orders table created/verified');
  } catch (err) {
    console.error('Error creating table:', err);
    throw err;
  } finally {
    if (client) client.release();
  }
}

// Enhanced service communication with retry logic
async function callExternalService(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const response = await axios.get(url, { 
        timeout: 5000,
        headers: {
          'Content-Type': 'application/json'
        }
      });
      return response.data;
    } catch (error) {
      console.log(`Attempt ${attempt}/${retries} failed for ${url}:`, error.message);
      
      if (attempt === retries) {
        console.error(`All attempts failed for ${url}`);
        return null;
      }
      
      // Wait before retry (exponential backoff)
      await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 1000));
    }
  }
  return null;
}

// Helper function to verify user exists
async function verifyUser(userId) {
  return await callExternalService(`${USER_SERVICE_URL}/api/users/${userId}`);
}

// Helper function to verify product exists and get details
async function verifyProduct(productId) {
  return await callExternalService(`${PRODUCT_SERVICE_URL}/api/products/${productId}`);
}

// Health check endpoint with service connectivity check
app.get('/health', async (req, res) => {
  try {
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();
    
    // Check connectivity to other services
    const userServiceHealthy = await callExternalService(`${USER_SERVICE_URL}/health`) !== null;
    const productServiceHealthy = await callExternalService(`${PRODUCT_SERVICE_URL}/health`) !== null;
    
    res.json({ 
      status: 'healthy',
      service: 'order-service',
      port: port,
      database: 'connected',
      externalServices: {
        userService: userServiceHealthy ? 'connected' : 'disconnected',
        productService: productServiceHealthy ? 'connected' : 'disconnected'
      },
      serviceUrls: {
        userService: USER_SERVICE_URL,
        productService: PRODUCT_SERVICE_URL
      },
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development'
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      service: 'order-service',
      port: port,
      database: 'disconnected',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// CRUD Routes

// GET all orders with user and product details
app.get('/api/orders', async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query('SELECT * FROM orders ORDER BY id DESC');
    const orders = result.rows;

    // Enrich orders with user and product data
    const enrichedOrders = await Promise.all(orders.map(async (order) => {
      const [user, product] = await Promise.all([
        verifyUser(order.user_id),
        verifyProduct(order.product_id)
      ]);

      return {
        ...order,
        user: user || { id: order.user_id, name: 'Unknown User', email: 'N/A' },
        product: product || { id: order.product_id, name: 'Unknown Product', price: 0 }
      };
    }));

    res.json(enrichedOrders);
  } catch (err) {
    console.error('Error fetching orders:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// GET order by ID
app.get('/api/orders/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;
    
    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }
    
    client = await pool.connect();
    const result = await client.query('SELECT * FROM orders WHERE id = $1', [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    const order = result.rows[0];

    // Get user and product details
    const [user, product] = await Promise.all([
      verifyUser(order.user_id),
      verifyProduct(order.product_id)
    ]);

    const enrichedOrder = {
      ...order,
      user: user || { id: order.user_id, name: 'Unknown User', email: 'N/A' },
      product: product || { id: order.product_id, name: 'Unknown Product', price: 0 }
    };

    res.json(enrichedOrder);
  } catch (err) {
    console.error('Error fetching order:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// POST create order
app.post('/api/orders', async (req, res) => {
  let client;
  try {
    const { user_id, product_id, quantity } = req.body;

    if (!user_id || !product_id || !quantity) {
      return res.status(400).json({ error: 'user_id, product_id, and quantity are required' });
    }

    if (quantity <= 0) {
      return res.status(400).json({ error: 'Quantity must be greater than 0' });
    }

    // Verify user exists
    const user = await verifyUser(user_id);
    if (!user) {
      return res.status(400).json({ error: 'User not found or user service unavailable' });
    }

    // Verify product exists and get price
    const product = await verifyProduct(product_id);
    if (!product) {
      return res.status(400).json({ error: 'Product not found or product service unavailable' });
    }

    // Check stock availability
    if (product.stock < quantity) {
      return res.status(400).json({ error: `Insufficient stock. Available: ${product.stock}` });
    }

    // Calculate total price
    const total_price = parseFloat(product.price) * quantity;

    client = await pool.connect();
    const result = await client.query(
      'INSERT INTO orders (user_id, product_id, quantity, total_price) VALUES ($1, $2, $3, $4) RETURNING *',
      [user_id, product_id, quantity, total_price]
    );

    // TODO: In a real system, you would also update product stock here
    // This would require a transaction and possibly a distributed transaction pattern

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating order:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// PUT update order status
app.put('/api/orders/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }

    if (!status) {
      return res.status(400).json({ error: 'Status is required' });
    }

    const validStatuses = ['pending', 'processing', 'shipped', 'delivered', 'cancelled'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status. Valid statuses: ${validStatuses.join(', ')}` });
    }

    client = await pool.connect();
    const result = await client.query(
      'UPDATE orders SET status = $1 WHERE id = $2 RETURNING *',
      [status, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating order:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// DELETE order
app.delete('/api/orders/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;

    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid order ID' });
    }

    client = await pool.connect();
    const result = await client.query('DELETE FROM orders WHERE id = $1 RETURNING *', [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    res.json({ message: 'Order deleted successfully', order: result.rows[0] });
  } catch (err) {
    console.error('Error deleting order:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// Error handling middleware
app.use((error, req, res, next) => {
  console.error('Unhandled error:', error);
  res.status(500).json({
    error: 'Internal server error',
    message: process.env.NODE_ENV === 'development' ? error.message : 'Something went wrong'
  });
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({
    error: 'Endpoint not found',
    message: `Cannot ${req.method} ${req.originalUrl}`,
    availableEndpoints: [
      'GET /health',
      'GET /api/orders',
      'GET /api/orders/:id',
      'POST /api/orders',
      'PUT /api/orders/:id',
      'DELETE /api/orders/:id'
    ]
  });
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('Received SIGINT. Graceful shutdown...');
  await pool.end();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('Received SIGTERM. Graceful shutdown...');
  await pool.end();
  process.exit(0);
});

// Start server
async function startServer() {
  try {
    await createTable();
    
    app.listen(port, serviceHost, () => {
      console.log(`Order Service running on ${serviceHost}:${port}`);
      console.log(`Health check: http://${serviceHost}:${port}/health`);
      console.log(`Database: ${dbHost}:${dbPort}`);
      console.log(`User Service: ${USER_SERVICE_URL}`);
      console.log(`Product Service: ${PRODUCT_SERVICE_URL}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();

module.exports = app;
