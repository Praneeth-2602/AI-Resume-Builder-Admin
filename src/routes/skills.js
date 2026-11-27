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

// GET /api/skills/:resumeId — list skills entries for a resume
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
      'SELECT * FROM skills WHERE resume_id = $1 ORDER BY id',
      [resumeId]
    );
    res.json({ skills: result.rows });
  } catch (err) {
    next(err);
  }
});

// POST /api/skills/:resumeId — create skills entry
router.post('/:resumeId', [
  param('resumeId').isInt().withMessage('Invalid resume ID'),
  body('name').optional().trim(),
  body('rating').optional().isInt({ min: 0, max: 5 }),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const resumeId = parseInt(req.params.resumeId, 10);
    const { name, rating } = req.body;

    const owned = await verifyResumeOwnership(resumeId, req.user.userId);
    if (!owned) {
      return res.status(404).json({ error: 'Resume not found' });
    }

    const result = await pool.query(
      'INSERT INTO skills (resume_id, name, rating) VALUES ($1, $2, $3) RETURNING *',
      [resumeId, name, rating]
    );

    res.status(201).json({ skills: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// PUT /api/skills/:id — update skills entry
router.put('/:id', [
  param('id').isInt().withMessage('Invalid skills ID'),
  body('name').optional().trim(),
  body('rating').optional().isInt({ min: 0, max: 5 }),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const skillId = parseInt(req.params.id, 10);
    const { name, rating } = req.body;

    const result = await pool.query(
      `UPDATE skills
       SET name = COALESCE($1, name),
           rating = COALESCE($2, rating)
       FROM resumes
       WHERE skills.id = $3
         AND resumes.id = skills.resume_id
         AND resumes.user_id = $4
       RETURNING skills.*`,
      [name, rating, skillId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Skills entry not found' });
    }

    res.json({ skills: result.rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/skills/:id — delete skills entry
router.delete('/:id', [
  param('id').isInt().withMessage('Invalid skills ID'),
], async (req, res, next) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    const skillId = parseInt(req.params.id, 10);
    const result = await pool.query(
      `DELETE FROM skills
      USING resumes
      WHERE skills.id = $1
        AND resumes.id = skills.resume_id
        AND resumes.user_id = $2
      RETURNING skills.id`,
      [skillId, req.user.userId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Skills entry not found' });
    }

    res.json({ message: 'Skills entry deleted', id: skillId });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
