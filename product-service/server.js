const express = require('express');
const { Pool } = require('pg');
const cors = require('cors');
require('dotenv').config();

const app = express();

// Dynamic configuration from environment variables (FIXED)
const port = process.env.PRODUCT_SERVICE_PORT || 3002;
const dbHost = process.env.DB_HOST || 'localhost';
const dbPort = process.env.PRODUCT_DB_PORT || 5432;
const serviceHost = process.env.SERVICE_HOST || '0.0.0.0';

// CORS configuration
const corsOptions = {
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);

    const allowedOrigins = process.env.ALLOWED_ORIGINS
      ? process.env.ALLOWED_ORIGINS.split(',')
      : ['http://localhost:3000', 'http://localhost:8080', 'http://127.0.0.1:3000'];

    const dynamicOrigins = [
      `http://${process.env.API_HOST || 'localhost'}:8080`,
      `http://${process.env.API_HOST || 'localhost'}:3000`,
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
  database: process.env.PRODUCT_DB_NAME || 'productdb',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD || 'password123',
  // Connection pool settings
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// Database connection error handling
pool.on('error', (err) => {
  console.error('Unexpected error on idle client', err);
  process.exit(-1);
});

// Create products table with indexes
async function createTable() {
  let client;
  try {
    client = await pool.connect();
    
    // Create table
    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        description TEXT,
        price DECIMAL(10,2) NOT NULL CHECK (price >= 0),
        stock INTEGER DEFAULT 0 CHECK (stock >= 0),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    
    // Create indexes for performance
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
      CREATE INDEX IF NOT EXISTS idx_products_price ON products(price);
      CREATE INDEX IF NOT EXISTS idx_products_stock ON products(stock);
      CREATE INDEX IF NOT EXISTS idx_products_created_at ON products(created_at);
    `);
    
    console.log('Products table and indexes created/verified');
  } catch (err) {
    console.error('Error creating table:', err);
    throw err;
  } finally {
    if (client) client.release();
  }
}

// Health check endpoint with detailed information
app.get('/health', async (req, res) => {
  try {
    const client = await pool.connect();
    await client.query('SELECT 1');
    client.release();

    res.json({
      status: 'healthy',
      service: 'product-service',
      port: port,
      database: 'connected',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development'
    });
  } catch (error) {
    res.status(503).json({
      status: 'unhealthy',
      service: 'product-service',
      port: port,
      database: 'disconnected',
      error: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// CRUD Routes

// GET all products
app.get('/api/products', async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query('SELECT * FROM products ORDER BY id');
    res.json(result.rows);
  } catch (err) {
    console.error('Error fetching products:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// GET product by ID
app.get('/api/products/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;

    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    client = await pool.connect();
    const result = await client.query('SELECT * FROM products WHERE id = $1', [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error fetching product:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// POST create product
app.post('/api/products', async (req, res) => {
  let client;
  try {
    const { name, description, price, stock } = req.body;

    if (!name || price === undefined || price === null) {
      return res.status(400).json({ error: 'Name and price are required' });
    }

    // Validate price
    if (isNaN(price) || price < 0) {
      return res.status(400).json({ error: 'Price must be a non-negative number' });
    }

    // Validate stock
    if (stock !== undefined && (isNaN(stock) || stock < 0)) {
      return res.status(400).json({ error: 'Stock must be a non-negative number' });
    }

    // Validate name length
    if (name.trim().length < 2) {
      return res.status(400).json({ error: 'Product name must be at least 2 characters long' });
    }

    client = await pool.connect();
    const result = await client.query(
      'INSERT INTO products (name, description, price, stock) VALUES ($1, $2, $3, $4) RETURNING *',
      [name.trim(), description || '', parseFloat(price), parseInt(stock) || 0]
    );

    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error('Error creating product:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// PUT update product
app.put('/api/products/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;
    const { name, description, price, stock } = req.body;

    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    if (!name || price === undefined || price === null) {
      return res.status(400).json({ error: 'Name and price are required' });
    }

    if (isNaN(price) || price < 0) {
      return res.status(400).json({ error: 'Price must be a non-negative number' });
    }

    if (stock !== undefined && (isNaN(stock) || stock < 0)) {
      return res.status(400).json({ error: 'Stock must be a non-negative number' });
    }

    if (name.trim().length < 2) {
      return res.status(400).json({ error: 'Product name must be at least 2 characters long' });
    }

    client = await pool.connect();
    const result = await client.query(
      'UPDATE products SET name = $1, description = $2, price = $3, stock = $4 WHERE id = $5 RETURNING *',
      [name.trim(), description || '', parseFloat(price), parseInt(stock) || 0, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json(result.rows[0]);
  } catch (err) {
    console.error('Error updating product:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// PUT update stock - NEW ENDPOINT for order processing
app.put('/api/products/:id/stock', async (req, res) => {
  let client;
  try {
    const { id } = req.params;
    const { quantity } = req.body;

    if (isNaN(id) || isNaN(quantity)) {
      return res.status(400).json({ error: 'Invalid ID or quantity' });
    }

    if (quantity <= 0) {
      return res.status(400).json({ error: 'Quantity must be greater than 0' });
    }

    client = await pool.connect();
    
    // Use atomic operation to prevent race conditions
    const result = await client.query(
      'UPDATE products SET stock = stock - $1 WHERE id = $2 AND stock >= $1 RETURNING *',
      [quantity, id]
    );

    if (result.rows.length === 0) {
      // Check if product exists
      const productCheck = await client.query('SELECT stock FROM products WHERE id = $1', [id]);
      if (productCheck.rows.length === 0) {
        return res.status(404).json({ error: 'Product not found' });
      } else {
        return res.status(400).json({ 
          error: 'Insufficient stock', 
          available: productCheck.rows[0].stock,
          requested: quantity
        });
      }
    }

    res.json({
      message: 'Stock updated successfully',
      product: result.rows[0],
      stockDeducted: quantity
    });
  } catch (err) {
    console.error('Error updating stock:', err);
    res.status(500).json({ error: 'Internal server error', message: err.message });
  } finally {
    if (client) client.release();
  }
});

// DELETE product
app.delete('/api/products/:id', async (req, res) => {
  let client;
  try {
    const { id } = req.params;

    if (isNaN(id)) {
      return res.status(400).json({ error: 'Invalid product ID' });
    }

    client = await pool.connect();
    const result = await client.query('DELETE FROM products WHERE id = $1 RETURNING *', [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' });
    }

    res.json({ message: 'Product deleted successfully', product: result.rows[0] });
  } catch (err) {
    console.error('Error deleting product:', err);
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
      'GET /api/products',
      'GET /api/products/:id',
      'POST /api/products',
      'PUT /api/products/:id',
      'PUT /api/products/:id/stock',
      'DELETE /api/products/:id'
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
      console.log(`Product Service running on ${serviceHost}:${port}`);
      console.log(`Health check: http://${serviceHost}:${port}/health`);
      console.log(`Database: ${dbHost}:${dbPort}`);
      console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
}

startServer();

module.exports = app;