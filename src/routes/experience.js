const { Router } = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/db');
const authMiddleware = require('../middleware/auth');

const router = Router();

router.use(authMiddleware);

async function verifyResumeOwnership(resumeId, userId) {
  const result = await pool.query(
    'SELECT id FROM resumes WHERE id = $1 AND user_id = $2',
    [resumeId, userId]
  );
  return result.rows.length > 0;
}

// GET /api/experience/:resumeId — list experience entries for a resume
router.get('/:resumeId', [
  param('resumeId').isInt().withMessage('Invalid resume ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.resumeId, 10);

    const owned = await verifyResumeOwnership(resumeId, req.user.userId);
    if (!owned) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    const result = await pool.query(
      'SELECT * FROM experience WHERE resume_id = $1 ORDER BY id',
      [resumeId]
    );
    res.json({ experience: result.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/experience/:resumeId — create experience entry
router.post('/:resumeId', [
  param('resumeId').isInt().withMessage('Invalid resume ID'),
  body('title').optional().trim(),
  body('company_name').optional().trim(),
  body('city').optional().trim(),
  body('state').optional().trim(),
  body('start_date').optional().trim(),
  body('end_date').optional().trim(),
  body('currently_working').optional().trim(),
  body('work_summary').optional().trim(),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.resumeId, 10);
    const { title, company_name, city, state, start_date, end_date, currently_working, work_summary } = req.body;

    const owned = await verifyResumeOwnership(resumeId, req.user.userId);
    if (!owned) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    const result = await pool.query(
      `INSERT INTO experience (resume_id, title, company_name, city, state, start_date, end_date, currently_working, work_summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [resumeId, title, company_name, city, state, start_date, end_date, currently_working, work_summary]
    );

    res.status(201).json({ experience: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/experience/:id — update experience entry
router.put('/:id', [
  param('id').isInt().withMessage('Invalid experience ID'),
  body('title').optional().trim(),
  body('company_name').optional().trim(),
  body('city').optional().trim(),
  body('state').optional().trim(),
  body('start_date').optional().trim(),
  body('end_date').optional().trim(),
  body('currently_working').optional().trim(),
  body('work_summary').optional().trim(),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const expId = parseInt(req.params.id, 10);
    const { title, company_name, city, state, start_date, end_date, currently_working, work_summary } = req.body;

    const result = await pool.query(
      `UPDATE experience
       SET title = COALESCE($1, experience.title),
           company_name = COALESCE($2, company_name),
           city = COALESCE($3, city),
           state = COALESCE($4, state),
           start_date = COALESCE($5, start_date),
           end_date = COALESCE($6, end_date),
           currently_working = COALESCE($7, currently_working),
           work_summary = COALESCE($8, work_summary)
       FROM resumes
       WHERE experience.id = $9
         AND resumes.id = experience.resume_id
         AND resumes.user_id = $10
       RETURNING experience.*`,
      [title, company_name, city, state, start_date, end_date, currently_working, work_summary, expId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Experience entry not found' });
    }

    res.json({ experience: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/experience/:id — delete experience entry
router.delete('/:id', [
  param('id').isInt().withMessage('Invalid experience ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const expId = parseInt(req.params.id, 10);
    const result = await pool.query(
      `DELETE FROM experience
      USING resumes
      WHERE experience.id = $1
        AND resumes.id = experience.resume_id
        AND resumes.user_id = $2
      RETURNING experience.id`,
      [expId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Experience entry not found' });
    }

    res.json({ message: 'Experience entry deleted', id: expId });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
