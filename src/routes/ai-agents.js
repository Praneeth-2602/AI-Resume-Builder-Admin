const { Router } = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/db');
const authMiddleware = require('../middleware/auth');
const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');
const { StateGraph, END } = require('@langchain/langgraph');
const { JsonOutputParser } = require('@langchain/core/output_parsers');

const router = Router();
router.use(authMiddleware);

let model = null;
let parser = null;
let agentGraph = null;

function getModel() {
  if (!model) {
    if (!process.env.GOOGLE_GENAI_API_KEY) {
      throw new Error('GOOGLE_GENAI_API_KEY is not configured. Set it in .env to use AI agents.');
    }
    model = new ChatGoogleGenerativeAI({
      model: 'gemini-1.5-flash',
      apiKey: process.env.GOOGLE_GENAI_API_KEY,
    });
    parser = new JsonOutputParser();
    agentGraph = buildAgentGraph();
  }
  return { model, parser, agentGraph };
}

function buildAgentGraph() {
  const builder = new StateGraph({
    channels: {
      resume_id: { value: (x) => x, default: () => null },
      user_id: { value: (x) => x, default: () => null },
      agent_type: { value: (x) => x, default: () => null },
      resume_data: { value: (x) => x, default: () => null },
      job_description: { value: (x) => x, default: () => null },
      target_role: { value: (x) => x, default: () => null },
      component_type: { value: (x) => x, default: () => null },
      component_id: { value: (x) => x, default: () => null },
      target_metric: { value: (x) => x, default: () => null },
      agent_findings: { value: (x) => x, default: () => [] },
      suggestions: { value: (x) => x, default: () => [] },
      current_step: { value: (x) => x, default: () => null },
      status: { value: (x) => x, default: () => 'processing' },
      error: { value: (x) => x, default: () => null },
    },
  });

  builder.addNode('parse_resume', async (state) => {
    try {
      const { rows } = await pool.query('SELECT * FROM resumes WHERE id = $1', [state.resume_id]);
      if (rows.length === 0) throw new Error('Resume not found');
      const resume = rows[0];
      const [edu, exp, skills] = await Promise.all([
        pool.query('SELECT * FROM education WHERE resume_id = $1 ORDER BY id', [state.resume_id]),
        pool.query('SELECT * FROM experience WHERE resume_id = $1 ORDER BY id', [state.resume_id]),
        pool.query('SELECT * FROM skills WHERE resume_id = $1 ORDER BY id', [state.resume_id]),
      ]);
      return {
        resume_data: { ...resume, education: edu.rows, experience: exp.rows, skills: skills.rows },
        current_step: 'parsed',
      };
    } catch (err) {
      return { status: 'failed', error: err.message };
    }
  });

  builder.addNode('analyze', async (state) => {
    if (state.status === 'failed') return {};
    const { model, parser } = getModel();
    try {
      const resumeText = JSON.stringify(state.resume_data, null, 2);
      let prompt = '';
      if (state.agent_type === 'review') {
        prompt = `You are an expert resume reviewer. Review this resume for ATS compatibility, section completeness, and best practices.\n\nResume:\n${resumeText}\n\nReturn ONLY valid JSON with these keys:\n- score (integer 0-100)\n- findings (array of {category, issue, suggestion})\n- suggestions (array of {component_type, component_id, field, original_value, suggested_value, rationale, confidence})\n\nIf no improvements are needed, suggestions can be an empty array.`;
      } else if (state.agent_type === 'tailor') {
        prompt = `You are an expert resume tailor. Match this resume to the target job description.\n\nResume:\n${resumeText}\n\nJob Description:\n${state.job_description}\n${state.target_role ? `\nTarget Role: ${state.target_role}` : ''}\n\nReturn ONLY valid JSON with these keys:\n- match_score (integer 0-100)\n- matched_keywords (array of strings)\n- missing_keywords (array of strings)\n- gap_analysis (string)\n- suggestions (array of {component_type, component_id, field, original_value, suggested_value, rationale, confidence})\n\nIf no improvements are needed, suggestions can be an empty array.`;
      } else if (state.agent_type === 'enhance') {
        const key = state.component_type === 'experience' ? 'experience' : state.component_type === 'education' ? 'education' : 'skills';
        const arr = state.resume_data[key + 's'] || state.resume_data[key] || [];
        const item = arr.find(c => c.id === state.component_id) || {};
        prompt = `You are an expert resume content enhancer. Rewrite this weak resume content into a strong, metric-driven statement.\n\nCurrent content:\n${JSON.stringify(item, null, 2)}\n\nTarget metric hint: ${state.target_metric || 'none specified'}\n\nReturn ONLY valid JSON with these keys:\n- enhanced_content (string)\n- before_after (string)\n- metric_suggestions (array of strings)\n- confidence (number 0-1)\n- suggestion ({component_type, component_id, field, original_value, suggested_value, rationale, confidence})`;
      }
      const result = await model.invoke(prompt);
      const parsed = parser.parse(result.content);
      return { agent_findings: [parsed], current_step: 'analyzed' };
    } catch (err) {
      return { status: 'failed', error: err.message };
    }
  });

  builder.addNode('generate', async (state) => {
    if (state.status === 'failed') return {};
    try {
      const finding = state.agent_findings[0] || {};
      const suggestions = Array.isArray(finding.suggestions) ? finding.suggestions : [];
      return { suggestions, current_step: 'generated' };
    } catch (err) {
      return { status: 'failed', error: err.message };
    }
  });

  builder.addNode('format', async (state) => {
    if (state.status === 'failed') return {};
    return { current_step: 'formatted', status: 'completed' };
  });

  builder.addEdge('__start__', 'parse_resume');
  builder.addEdge('parse_resume', 'analyze');
  builder.addEdge('analyze', 'generate');
  builder.addEdge('generate', 'format');
  builder.addEdge('format', END);

  return builder.compile();
}

function handleValidation(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
  next();
}

async function verifyResumeOwnership(resumeId, userId) {
  const r = await pool.query('SELECT id FROM resumes WHERE id = $1 AND user_id = $2', [resumeId, userId]);
  return r.rows.length > 0;
}

async function persistSessionAndSuggestions(userId, resumeId, agentType, inputPayload, graphResult) {
  const sessionRes = await pool.query(
    `INSERT INTO ai_sessions (user_id, resume_id, agent_type, status, input_payload)
     VALUES ($1, $2, $3, 'completed', $4)
     RETURNING id`,
    [userId, resumeId, agentType, JSON.stringify(inputPayload)]
  );
  const sessionId = sessionRes.rows[0].id;
  const suggestions = Array.isArray(graphResult.suggestions) ? graphResult.suggestions : [];
  for (const s of suggestions) {
    await pool.query(
      `INSERT INTO ai_suggestions
       (session_id, resume_id, user_id, agent_type, component_type, component_id, field, original_value, suggested_value, rationale, confidence, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')`,
      [
        sessionId, resumeId, userId, agentType,
        s.component_type || null, s.component_id || null, s.field || null,
        s.original_value || null, s.suggested_value || null, s.rationale || null,
        s.confidence != null ? parseFloat(s.confidence) : null,
      ]
    );
  }
  return { sessionId, suggestions };
}

// POST /review — Resume Reviewer agent
router.post(
  '/review',
  [
    body('resume_id').isInt().withMessage('resume_id is required'),
    body('focus_areas').optional().isArray(),
  ],
  handleValidation,
  async (req, res, next) => {
    try {
      const { resume_id, focus_areas } = req.body;
      const userId = req.user.userId;
      if (!(await verifyResumeOwnership(resume_id, userId))) {
        return res.status(404).json({ error: 'Resume not found' });
      }
      const { agentGraph } = getModel();
      const inputPayload = { resume_id, focus_areas };
      const result = await agentGraph.invoke({
        resume_id, user_id: userId, agent_type: 'review', resume_data: null,
        job_description: null, target_role: null, component_type: null,
        component_id: null, target_metric: null,
      });
      if (result.status === 'failed') {
        return res.status(500).json({ error: result.error || 'Review failed' });
      }
      const { sessionId, suggestions } = await persistSessionAndSuggestions(
        userId, resume_id, 'review', inputPayload, result
      );
      const finding = result.agent_findings[0] || {};
      const review = {
        score: finding.score || 0,
        findings: finding.findings || [],
      };
      return res.json({ review, suggestions, session_id: sessionId });
    } catch (err) {
      next(err);
    }
  }
);

// POST /tailor — Job Tailor agent
router.post(
  '/tailor',
  [
    body('resume_id').isInt().withMessage('resume_id is required'),
    body('job_description').notEmpty().withMessage('job_description is required'),
    body('target_role').optional().trim(),
  ],
  handleValidation,
  async (req, res, next) => {
    try {
      const { resume_id, job_description, target_role } = req.body;
      const userId = req.user.userId;
      if (!(await verifyResumeOwnership(resume_id, userId))) {
        return res.status(404).json({ error: 'Resume not found' });
      }
      const { agentGraph } = getModel();
      const inputPayload = { resume_id, job_description, target_role };
      const result = await agentGraph.invoke({
        resume_id, user_id: userId, agent_type: 'tailor', resume_data: null,
        job_description, target_role, component_type: null,
        component_id: null, target_metric: null,
      });
      if (result.status === 'failed') {
        return res.status(500).json({ error: result.error || 'Tailor failed' });
      }
      const { sessionId, suggestions } = await persistSessionAndSuggestions(
        userId, resume_id, 'tailor', inputPayload, result
      );
      const finding = result.agent_findings[0] || {};
      const tailor = {
        match_score: finding.match_score || 0,
        matched_keywords: finding.matched_keywords || [],
        missing_keywords: finding.missing_keywords || [],
        gap_analysis: finding.gap_analysis || '',
      };
      return res.json({ tailor, suggestions, session_id: sessionId });
    } catch (err) {
      next(err);
    }
  }
);

// POST /enhance — Content Enhancer agent
router.post(
  '/enhance',
  [
    body('component_type').isIn(['experience', 'education', 'skills']).withMessage('component_type must be experience, education, or skills'),
    body('component_id').isInt().withMessage('component_id is required'),
    body('target_metric').optional().trim(),
  ],
  handleValidation,
  async (req, res, next) => {
    try {
      const { component_type, component_id, target_metric } = req.body;
      const userId = req.user.userId;
      let resumeId;
      if (component_type === 'experience') {
        const r = await pool.query('SELECT resume_id FROM experience WHERE id = $1', [component_id]);
        if (r.rows.length === 0) return res.status(404).json({ error: 'Component not found' });
        resumeId = r.rows[0].resume_id;
      } else if (component_type === 'education') {
        const r = await pool.query('SELECT resume_id FROM education WHERE id = $1', [component_id]);
        if (r.rows.length === 0) return res.status(404).json({ error: 'Component not found' });
        resumeId = r.rows[0].resume_id;
      } else {
        const r = await pool.query('SELECT resume_id FROM skills WHERE id = $1', [component_id]);
        if (r.rows.length === 0) return res.status(404).json({ error: 'Component not found' });
        resumeId = r.rows[0].resume_id;
      }
      if (!(await verifyResumeOwnership(resumeId, userId))) {
        return res.status(404).json({ error: 'Resume not found' });
      }
      const { agentGraph } = getModel();
      const inputPayload = { component_type, component_id, target_metric };
      const result = await agentGraph.invoke({
        resume_id: resumeId, user_id: userId, agent_type: 'enhance', resume_data: null,
        job_description: null, target_role: null, component_type,
        component_id, target_metric,
      });
      if (result.status === 'failed') {
        return res.status(500).json({ error: result.error || 'Enhance failed' });
      }
      const { sessionId, suggestions } = await persistSessionAndSuggestions(
        userId, resumeId, 'enhance', inputPayload, result
      );
      const finding = result.agent_findings[0] || {};
      const enhance = {
        enhanced_content: finding.enhanced_content || '',
        before_after: finding.before_after || '',
        metric_suggestions: finding.metric_suggestions || [],
        confidence: finding.confidence || 0,
      };
      return res.json({ enhance, suggestions, session_id: sessionId });
    } catch (err) {
      next(err);
    }
  }
);

// POST /suggestions — list pending suggestions for a resume
router.post(
  '/suggestions',
  [body('resume_id').isInt().withMessage('resume_id is required')],
  handleValidation,
  async (req, res, next) => {
    try {
      const { resume_id } = req.body;
      const userId = req.user.userId;
      if (!(await verifyResumeOwnership(resume_id, userId))) {
        return res.status(404).json({ error: 'Resume not found' });
      }
      const { rows } = await pool.query(
        `SELECT * FROM ai_suggestions WHERE resume_id = $1 AND user_id = $2 AND status = 'pending' ORDER BY created_at DESC`,
        [resume_id, userId]
      );
      return res.json({ suggestions: rows });
    } catch (err) {
      next(err);
    }
  }
);

// POST /suggestions/:id/apply — apply a suggestion (update DB)
router.post(
  '/suggestions/:id/apply',
  [param('id').isInt().withMessage('Invalid suggestion ID')],
  handleValidation,
  async (req, res, next) => {
    try {
      const suggestionId = parseInt(req.params.id, 10);
      const userId = req.user.userId;
      const sRes = await pool.query(
        `SELECT * FROM ai_suggestions WHERE id = $1 AND user_id = $2`,
        [suggestionId, userId]
      );
      if (sRes.rows.length === 0) {
        return res.status(404).json({ error: 'Suggestion not found' });
      }
      const suggestion = sRes.rows[0];
      if (suggestion.status !== 'pending') {
        return res.status(409).json({ error: `Suggestion already ${suggestion.status}` });
      }

      let updatedResume = null;
      if (suggestion.component_type === 'resume') {
        await pool.query(
          `UPDATE resumes SET ${suggestion.field} = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [suggestion.suggested_value, suggestion.resume_id, userId]
        );
        const rRes = await pool.query('SELECT * FROM resumes WHERE id = $1', [suggestion.resume_id]);
        updatedResume = rRes.rows[0];
      } else if (suggestion.component_type === 'experience' || suggestion.component_type === 'education' || suggestion.component_type === 'skills') {
        await pool.query(
          `UPDATE ${suggestion.component_type} SET ${suggestion.field} = $1 WHERE id = $2 AND resume_id IN (SELECT id FROM resumes WHERE id = $3 AND user_id = $4)`,
          [suggestion.suggested_value, suggestion.component_id, suggestion.resume_id, userId]
        );
        const rRes = await pool.query('SELECT * FROM resumes WHERE id = $1', [suggestion.resume_id]);
        updatedResume = rRes.rows[0];
      }

      await pool.query(
        `UPDATE ai_suggestions SET status = 'applied', applied_at = NOW() WHERE id = $1 AND status = 'pending'`,
        [suggestionId]
      );

      const updated = { ...suggestion, status: 'applied', applied_at: new Date() };
      return res.json({ suggestion: updated, resume: updatedResume });
    } catch (err) {
      next(err);
    }
  }
);

// POST /suggestions/:id/reject — reject a suggestion
router.post(
  '/suggestions/:id/reject',
  [param('id').isInt().withMessage('Invalid suggestion ID')],
  handleValidation,
  async (req, res, next) => {
    try {
      const suggestionId = parseInt(req.params.id, 10);
      const userId = req.user.userId;
      const r = await pool.query(
        `UPDATE ai_suggestions SET status = 'rejected' WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING *`,
        [suggestionId, userId]
      );
      if (r.rows.length === 0) {
        const exists = await pool.query('SELECT status FROM ai_suggestions WHERE id = $1 AND user_id = $2', [suggestionId, userId]);
        if (exists.rows.length === 0) return res.status(404).json({ error: 'Suggestion not found' });
        return res.status(409).json({ error: `Suggestion already ${exists.rows[0].status}` });
      }
      return res.json({ suggestion: r.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
