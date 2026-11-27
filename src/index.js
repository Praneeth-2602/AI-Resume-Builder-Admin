require('dotenv').config();
const express = require('express');
const cors = require('cors');

const authRoutes = require('./routes/auth');
const resumeRoutes = require('./routes/resumes');
const educationRoutes = require('./routes/education');
const experienceRoutes = require('./routes/experience');
const skillsRoutes = require('./routes/skills');
const aiAgentRoutes = require('./routes/ai-agents');
const errorHandler = require('./middleware/errorHandler');

const app = express();
const PORT = process.env.PORT || 1337;

app.use(cors());
app.use(express.json());

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/resumes', resumeRoutes);
app.use('/api/education', educationRoutes);
app.use('/api/experience', experienceRoutes);
app.use('/api/skills', skillsRoutes);
app.use('/api/ai-agents', aiAgentRoutes);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Centralized error handler
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`Ai Resume Builder Admin API listening on port ${PORT}`);
});

module.exports = app;
