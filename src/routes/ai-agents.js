const { Router } = require('express');
const { body, param, validationResult } = require('express-validator');
const pool = require('../config/db');
const authMiddleware = require('../middleware/auth');
const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');
const { StateGraph, END } = require('@langchain/langgraph');
const { JsonOutputParser } = require('@langchain/core/output_parsers');

const router = Router();
router.use(authMiddleware);

const keepLatest = (_current, next) => next;

const WRITABLE = {
  resume: {
    table: 'resumes',
    fields: new Set(['title', 'first_name', 'last_name', 'address', 'job_title', 'phone', 'email', 'summary', 'theme_color']),
  },
  experience: {
    table: 'experience',
    fields: new Set(['title', 'company_name', 'city', 'state', 'start_date', 'end_date', 'currently_working', 'work_summary']),
  },
  education: {
    table: 'education',
    fields: new Set(['university_name', 'degree', 'major', 'description', 'start_date', 'end_date']),
  },
  skills: {
    table: 'skills',
    fields: new Set(['name', 'rating']),
  },
};

function channel(defaultValue) {
  return { value: keepLatest, default: () => defaultValue };
}

function asModelText(result) {
  const content = result?.content ?? result;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n');
  }
  return '';
}

function asText(value) {
  if (value == null) return null;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function intOrNull(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

function confidenceValue(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  const scaled = number > 1 ? number / 100 : number;
  return Math.max(0, Math.min(1, Number(scaled.toFixed(2))));
}

let model = null;
let parser = null;
let agentGraph = null;

function getModel() {
  if (!model) {
    if (!process.env.GOOGLE_GENAI_API_KEY) {
      throw new Error('GOOGLE_GENAI_API_KEY is not configured. Set it in .env to use AI agents.');
    }
    model = new ChatGoogleGenerativeAI({
      model: process.env.MODEL_NAME || 'gemini-1.5-flash',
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
      resume_id: channel(null),
      user_id: channel(null),
      agent_type: channel(null),
      resume_data: channel(null),
      job_description: channel(null),
      target_role: channel(null),
      focus_areas: channel(null),
      component_type: channel(null),
      component_id: channel(null),
      target_metric: channel(null),
      agent_findings: channel([]),
      suggestions: channel([]),
      current_step: channel(null),
      status: channel('processing'),
      error: channel(null),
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
      const focus = state.focus_areas ? `\nPay particular attention to: ${state.focus_areas}` : '';
      const fieldRules = 'component_type must be resume, experience, education, or skills. field must be a real column: resume uses summary, job_title, first_name, last_name, phone, email, address; experience uses title, company_name, city, state, start_date, end_date, work_summary; education uses university_name, degree, major, description, start_date, end_date; skills uses name or rating. component_id must be the numeric id from the resume, or null for a resume field. Do not invent employers, dates, or metrics.';
      let prompt = '';
      if (state.agent_type === 'review') {
        prompt = `You are a resume reviewer. Point out concrete gaps a recruiter would notice.\n\nResume:\n${resumeText}${focus}\n\nReturn ONLY valid JSON with these keys:\n- score (integer 0-100)\n- findings (array of {category, issue, suggestion})\n- suggestions (array of {component_type, component_id, field, original_value, suggested_value, rationale, confidence})\n\n${fieldRules}\nIf no rewrite is needed, suggestions can be an empty array.`;
      } else if (state.agent_type === 'tailor') {
        prompt = `You tailor a resume to a job posting using only facts already in the resume.\n\nResume:\n${resumeText}\n\nJob Description:\n${state.job_description}\n${state.target_role ? `Target Role: ${state.target_role}\n` : ''}\nReturn ONLY valid JSON with these keys:\n- match_score (integer 0-100)\n- matched_keywords (array of strings)\n- missing_keywords (array of strings)\n- gap_analysis (string)\n- suggestions (array of {component_type, component_id, field, original_value, suggested_value, rationale, confidence})\n\n${fieldRules}\nmissing_keywords are requirements the resume does not show. Do not tell the person to fabricate them.`;
      } else if (state.agent_type === 'enhance') {
        const list = state.component_type === 'experience'
          ? (state.resume_data.experience || [])
          : state.component_type === 'education'
            ? (state.resume_data.education || [])
            : (state.resume_data.skills || []);
        const item = list.find((entry) => Number(entry.id) === Number(state.component_id)) || {};
        prompt = `You tighten one resume section. Keep the person's facts. Do not invent numbers, tools, or employers.\n\nCurrent content:\n${JSON.stringify(item, null, 2)}\n\nNote from the person: ${state.target_metric || 'none'}\n\nReturn ONLY valid JSON with these keys:\n- enhanced_content (string)\n- before_after (string)\n- confidence (number 0-1)\n- suggestion ({component_type, component_id, field, original_value, suggested_value, rationale, confidence})\n\ncomponent_type is ${state.component_type}. component_id is ${state.component_id}. ${fieldRules}`;
      }
      const result = await model.invoke(prompt);
      const parsed = await parser.parse(asModelText(result));
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('The agent did not return a result');
      }
      return { agent_findings: [parsed], current_step: 'analyzed' };
    } catch (err) {
      return { status: 'failed', error: err.message };
    }
  });

  builder.addNode('generate', async (state) => {
    if (state.status === 'failed') return {};
    try {
      const finding = state.agent_findings[0] || {};
      let suggestions = Array.isArray(finding.suggestions) ? finding.suggestions : [];
      if (!suggestions.length && finding.suggestion && typeof finding.suggestion === 'object') {
        suggestions = [finding.suggestion];
      }
      if (!suggestions.length && state.agent_type === 'enhance' && finding.enhanced_content) {
        const field = state.component_type === 'skills'
          ? 'name'
          : state.component_type === 'education'
            ? 'description'
            : 'work_summary';
        suggestions = [{
          component_type: state.component_type,
          component_id: state.component_id,
          field,
          suggested_value: finding.enhanced_content,
          rationale: finding.before_after || 'Tightened the wording.',
          confidence: finding.confidence,
        }];
      }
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
  if (!errors.isEmpty()) {
    const first = errors.array()[0];
    return res.status(400).json({ error: first.msg || 'Check the form and try again', errors: errors.array() });
  }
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
  const inserted = [];
  for (const s of suggestions) {
    const componentType = WRITABLE[s.component_type] ? s.component_type : null;
    const field = componentType && WRITABLE[componentType].fields.has(s.field) ? s.field : null;
    const suggested = asText(s.suggested_value);
    if (!componentType || !field || !suggested) continue;
    const row = await pool.query(
      `INSERT INTO ai_suggestions
       (session_id, resume_id, user_id, agent_type, component_type, component_id, field, original_value, suggested_value, rationale, confidence, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
       RETURNING *`,
      [
        sessionId, resumeId, userId, agentType,
        componentType, intOrNull(s.component_id), field,
        asText(s.original_value), suggested, asText(s.rationale),
        confidenceValue(s.confidence),
      ]
    );
    inserted.push(row.rows[0]);
  }
  return { sessionId, suggestions: inserted };
}

// POST /review — Resume Reviewer agent
router.post(
  '/review',
  [
    body('resume_id').isInt().withMessage('resume_id is required'),
    body('focus_areas').optional().trim(),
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
        job_description: null, target_role: null, focus_areas: focus_areas || null,
        component_type: null, component_id: null, target_metric: null,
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
        job_description, target_role: target_role || null, focus_areas: null,
        component_type: null, component_id: null, target_metric: null,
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
        job_description: null, target_role: null, focus_areas: null, component_type,
        component_id, target_metric: target_metric || null,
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

      const spec = WRITABLE[suggestion.component_type];
      if (!spec || !spec.fields.has(suggestion.field)) {
        return res.status(400).json({ error: 'This suggestion cannot be applied' });
      }

      let updatedResume = null;
      const applied = suggestion.component_type === 'resume'
        ? await pool.query(
          `UPDATE resumes SET ${suggestion.field} = $1, updated_at = NOW() WHERE id = $2 AND user_id = $3`,
          [suggestion.suggested_value, suggestion.resume_id, userId]
        )
        : await pool.query(
          `UPDATE ${spec.table} SET ${suggestion.field} = $1 WHERE id = $2 AND resume_id = $3 AND EXISTS (SELECT 1 FROM resumes WHERE resumes.id = $3 AND resumes.user_id = $4)`,
          [suggestion.suggested_value, suggestion.component_id, suggestion.resume_id, userId]
        );
      if (applied.rowCount === 0) {
        return res.status(404).json({ error: 'Could not apply this suggestion' });
      }
      const rRes = await pool.query('SELECT * FROM resumes WHERE id = $1 AND user_id = $2', [suggestion.resume_id, userId]);
      updatedResume = rRes.rows[0];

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

// POST /completion — generic LLM completion (server-side key only)
router.post(
  '/completion',
  [body('prompt').notEmpty().withMessage('prompt is required')],
  handleValidation,
  async (req, res, next) => {
    try {
      const { prompt } = req.body;
      const { model } = getModel();
      const result = await model.invoke(prompt);
      const text = result?.content || '';
      return res.json({ text });
    } catch (err) {
      next(err);
    }
  }
);

module.exports = router;
