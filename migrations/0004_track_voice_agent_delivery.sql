ALTER TABLE enquiries
ADD COLUMN voice_agent_status TEXT NOT NULL DEFAULT 'pending'
CHECK (voice_agent_status IN ('pending', 'accepted', 'failed'));

ALTER TABLE enquiries
ADD COLUMN voice_agent_attempts INTEGER NOT NULL DEFAULT 0;

ALTER TABLE enquiries
ADD COLUMN voice_agent_last_attempt_at TEXT;

ALTER TABLE enquiries
ADD COLUMN voice_agent_accepted_at TEXT;

ALTER TABLE enquiries
ADD COLUMN voice_agent_last_error TEXT;

CREATE INDEX idx_enquiries_voice_agent_status
ON enquiries(voice_agent_status, voice_agent_last_attempt_at);
