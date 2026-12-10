CREATE TABLE calls (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    organizer_id uuid NOT NULL REFERENCES users(id),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
    created_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz
);
CREATE INDEX calls_organizer_created ON calls (organizer_id, created_at DESC);

CREATE TABLE call_invites (
    call_id uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id),
    PRIMARY KEY (call_id, user_id)
);
CREATE INDEX call_invites_user ON call_invites (user_id, call_id);

CREATE TABLE call_attendance (
    call_id uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id),
    joined_at timestamptz NOT NULL,
    left_at timestamptz CHECK (left_at >= joined_at),
    PRIMARY KEY (call_id, connection_id)
);
