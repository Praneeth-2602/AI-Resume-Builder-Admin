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

// GET /api/education/:resumeId — list education entries for a resume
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
      'SELECT * FROM education WHERE resume_id = $1 ORDER BY id',
      [resumeId]
    );
    res.json({ education: result.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/education/:resumeId — create education entry
router.post('/:resumeId', [
  param('resumeId').isInt().withMessage('Invalid resume ID'),
  body('university_name').optional().trim(),
  body('degree').optional().trim(),
  body('major').optional().trim(),
  body('description').optional().trim(),
  body('start_date').optional().trim(),
  body('end_date').optional().trim(),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.resumeId, 10);
    const { university_name, degree, major, description, start_date, end_date } = req.body;

    const owned = await verifyResumeOwnership(resumeId, req.user.userId);
    if (!owned) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    const result = await pool.query(
      `INSERT INTO education (resume_id, university_name, degree, major, description, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [resumeId, university_name, degree, major, description, start_date, end_date]
    );

    res.status(201).json({ education: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/education/:id — update education entry
router.put('/:id', [
  param('id').isInt().withMessage('Invalid education ID'),
  body('university_name').optional().trim(),
  body('degree').optional().trim(),
  body('major').optional().trim(),
  body('description').optional().trim(),
  body('start_date').optional().trim(),
  body('end_date').optional().trim(),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const eduId = parseInt(req.params.id, 10);
    const { university_name, degree, major, description, start_date, end_date } = req.body;

    const result = await pool.query(
      `UPDATE education
       SET university_name = COALESCE($1, university_name),
           degree = COALESCE($2, degree),
           major = COALESCE($3, major),
           description = COALESCE($4, description),
           start_date = COALESCE($5, start_date),
           end_date = COALESCE($6, end_date)
       FROM resumes
       WHERE education.id = $7
         AND resumes.id = education.resume_id
         AND resumes.user_id = $8
       RETURNING education.*`,
      [university_name, degree, major, description, start_date, end_date, eduId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Education entry not found' });
    }

    res.json({ education: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/education/:id — delete education entry
router.delete('/:id', [
  param('id').isInt().withMessage('Invalid education ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const eduId = parseInt(req.params.id, 10);
    const result = await pool.query(
      `DELETE FROM education
      USING resumes
      WHERE education.id = $1
        AND resumes.id = education.resume_id
        AND resumes.user_id = $2
      RETURNING education.id`,
      [eduId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Education entry not found' });
    }

    res.json({ message: 'Education entry deleted', id: eduId });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
