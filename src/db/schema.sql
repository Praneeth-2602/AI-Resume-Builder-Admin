-- Users table
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) UNIQUE NOT NULL,
  password VARCHAR(255) NOT NULL,
  name VARCHAR(255),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Resumes table
CREATE TABLE IF NOT EXISTS resumes (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(255) NOT NULL,
  resumeid VARCHAR(255),
  user_email VARCHAR(255),
  user_name VARCHAR(255),
  first_name VARCHAR(255),
  last_name VARCHAR(255),
  address TEXT,
  job_title VARCHAR(255),
  phone VARCHAR(255),
  email VARCHAR(255),
  document_id VARCHAR(255),
  summary TEXT,
  theme_color VARCHAR(50),
  template_id INTEGER,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Education table (component of resume)
CREATE TABLE IF NOT EXISTS education (
  id SERIAL PRIMARY KEY,
  resume_id INTEGER REFERENCES resumes(id) ON DELETE CASCADE,
  university_name VARCHAR(255),
  degree VARCHAR(255),
  major VARCHAR(255),
  description TEXT,
  start_date VARCHAR(100),
  end_date VARCHAR(100)
);

-- Experience table (component of resume)
CREATE TABLE IF NOT EXISTS experience (
  id SERIAL PRIMARY KEY,
  resume_id INTEGER REFERENCES resumes(id) ON DELETE CASCADE,
  title VARCHAR(255),
  company_name VARCHAR(255),
  city VARCHAR(255),
  state VARCHAR(255),
  start_date VARCHAR(100),
  end_date VARCHAR(100),
  currently_working VARCHAR(100),
  work_summary TEXT
);

-- Skills table (component of resume)
CREATE TABLE IF NOT EXISTS skills (
  id SERIAL PRIMARY KEY,
  resume_id INTEGER REFERENCES resumes(id) ON DELETE CASCADE,
  name VARCHAR(255),
  rating INTEGER
);

-- AI agent sessions (human-in-the-loop tracking)
CREATE TABLE IF NOT EXISTS ai_sessions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  resume_id INTEGER REFERENCES resumes(id) ON DELETE CASCADE,
  agent_type VARCHAR(50) NOT NULL,
  status VARCHAR(50) NOT NULL DEFAULT 'processing',
  input_payload JSONB,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- AI suggestions (pending/accepted/rejected/applied)
CREATE TABLE IF NOT EXISTS ai_suggestions (
  id SERIAL PRIMARY KEY,
  session_id INTEGER REFERENCES ai_sessions(id) ON DELETE CASCADE,
  resume_id INTEGER REFERENCES resumes(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  agent_type VARCHAR(50) NOT NULL,
  component_type VARCHAR(50),
  component_id INTEGER,
  field VARCHAR(100),
  original_value TEXT,
  suggested_value TEXT,
  rationale TEXT,
  confidence NUMERIC(3,2),
  status VARCHAR(50) NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  applied_at TIMESTAMP WITH TIME ZONE
);
