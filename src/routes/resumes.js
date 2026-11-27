const { Router } = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/db');
const authMiddleware = require('../middleware/auth');

const router = Router();

// All resume routes require authentication
router.use(authMiddleware);

// GET /api/resumes — list resumes for current user
router.get('/', async (req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT * FROM resumes WHERE user_id = $1 ORDER BY updated_at DESC',
      [req.user.userId]
    );
    res.json({ resumes: result.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/resumes — create a new resume
router.post(
  '/',
  [
    body('title').notEmpty().withMessage('Title is required').trim(),
    body('resumeid').optional().trim(),
    body('user_email').optional().isEmail(),
    body('user_name').optional().trim(),
    body('first_name').optional().trim(),
    body('last_name').optional().trim(),
    body('address').optional().trim(),
    body('job_title').optional().trim(),
    body('phone').optional().trim(),
    body('email').optional().isEmail(),
    body('document_id').optional().trim(),
    body('summary').optional().trim(),
    body('theme_color').optional().trim(),
    body('template_id').optional().isInt(),
  ],
  async (req, res, next) => {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ errors: errors.array() });
      }

      const {
        title, resumeid, user_email, user_name, first_name, last_name,
        address, job_title, phone, email, document_id, summary,
        theme_color, template_id,
      } = req.body;

      const result = await pool.query(
        `INSERT INTO resumes (user_id, title, resumeid, user_email, user_name, first_name, last_name,
          address, job_title, phone, email, document_id, summary, theme_color, template_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING *`,
        [req.user.userId, title, resumeid, user_email, user_name, first_name, last_name,
         address, job_title, phone, email, document_id, summary, theme_color, template_id]
      );

      res.status(201).json({ resume: result.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/resumes/:id — get single resume with nested components
router.get('/:id', [
  param('id').isInt().withMessage('Invalid resume ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.id, 10);

    const resumeResult = await pool.query(
      'SELECT * FROM resumes WHERE id = $1 AND user_id = $2',
      [resumeId, req.user.userId]
    );
    if (resumeResult.rows.length === 0) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    const resume = resumeResult.rows[0];

    const [edu, exp, skills] = await Promise.all([
      pool.query('SELECT * FROM education WHERE resume_id = $1 ORDER BY id', [resumeId]),
      pool.query('SELECT * FROM experience WHERE resume_id = $1 ORDER BY id', [resumeId]),
      pool.query('SELECT * FROM skills WHERE resume_id = $1 ORDER BY id', [resumeId]),
    ]);

    res.json({
      resume: {
        ...resume,
        education: edu.rows,
        experience: exp.rows,
        skills: skills.rows,
      },
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/resumes/:id — update a resume
router.put('/:id', [
  param('id').isInt().withMessage('Invalid resume ID'),
  body('title').optional().notEmpty().withMessage('Title cannot be empty').trim(),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.id, 10);
    const {
      title, resumeid, user_email, user_name, first_name, last_name,
      address, job_title, phone, email, document_id, summary,
      theme_color, template_id,
    } = req.body;

    const result = await pool.query(
      `UPDATE resumes SET
        title = COALESCE($1, title),
        resumeid = COALESCE($2, resumeid),
        user_email = COALESCE($3, user_email),
        user_name = COALESCE($4, user_name),
        first_name = COALESCE($5, first_name),
        last_name = COALESCE($6, last_name),
        address = COALESCE($7, address),
        job_title = COALESCE($8, job_title),
        phone = COALESCE($9, phone),
        email = COALESCE($10, email),
        document_id = COALESCE($11, document_id),
        summary = COALESCE($12, summary),
        theme_color = COALESCE($13, theme_color),
        template_id = COALESCE($14, template_id),
        updated_at = NOW()
      WHERE id = $15 AND user_id = $16
      RETURNING *`,
      [title, resumeid, user_email, user_name, first_name, last_name,
       address, job_title, phone, email, document_id, summary,
       theme_color, template_id, resumeId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    res.json({ resume: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/resumes/:id — delete resume (cascades to components)
router.delete('/:id', [
  param('id').isInt().withMessage('Invalid resume ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.id, 10);
    const result = await pool.query(
      'DELETE FROM resumes WHERE id = $1 AND user_id = $2 RETURNING id',
      [resumeId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    res.json({ message: 'Resume deleted', id: resumeId });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
